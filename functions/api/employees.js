// Cloudflare Pages Function: /api/employees
//
// Stores the employee list in Workers KV (binding name: ROSTER).
// The admin password is the secret ADMIN_PASSWORD; it is checked here on the
// server, never in the browser.
//
//   GET  -> { employees, ignored, settings, updatedAt }  public, read-only
//           (employees is null until the first save)
//   POST -> { password }                                 checks the password
//   PUT  -> { password, base, employees, ignored, settings }  replaces it all
//           base must equal the current updatedAt, so two people editing at
//           once cannot silently overwrite each other (409 + current list).

const KEY = 'roster';
const PREV_KEY = 'roster:previous';
const MAX_BODY = 256 * 1024;
const MAX_EMPLOYEES = 1000;
const TITLES = new Set(['Sh.', 'Sm.', 'Ms.', 'Dr.', '']);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

async function handle(fn) {
  try { return await fn(); }
  catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error(err);
    return json({ error: 'Server error' }, 500);
  }
}

function kv(env) {
  if (!env.ROSTER) throw new HttpError(500, 'KV namespace binding "ROSTER" is missing');
  return env.ROSTER;
}

async function readState(env) {
  const data = await kv(env).get(KEY, 'json');
  return data || { employees: null, ignored: [], settings: {}, updatedAt: null };
}

async function readBody(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BODY) throw new HttpError(413, 'Request too large');
  const text = await request.text();
  if (text.length > MAX_BODY) throw new HttpError(413, 'Request too large');
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'Invalid JSON'); }
}

async function sha256(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function requireAdmin(env, body) {
  if (!env.ADMIN_PASSWORD) throw new HttpError(500, 'ADMIN_PASSWORD is not set on the server');
  const given = body && typeof body.password === 'string' ? body.password : '';
  // Compare hashes so the comparison time does not depend on the password.
  const [a, b] = await Promise.all([sha256(given), sha256(env.ADMIN_PASSWORD)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  if (!given || diff !== 0) {
    await new Promise((r) => setTimeout(r, 1000)); // slow down guessing
    throw new HttpError(401, 'Wrong password');
  }
}

const cleanText = (v, max) => (typeof v === 'string'
  ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
  : '');

function validate(body) {
  if (!Array.isArray(body.employees)) throw new HttpError(400, 'employees must be a list');
  if (body.employees.length > MAX_EMPLOYEES) throw new HttpError(400, 'Too many employees');
  const ids = new Set();
  const employees = body.employees.map((e) => {
    const name = cleanText(e && e.name, 80);
    if (!name) throw new HttpError(400, 'Every employee needs a name');
    let id = cleanText(e.id, 40);
    if (!id || ids.has(id)) id = crypto.randomUUID();
    ids.add(id);
    const out = { id, title: TITLES.has(e.title) ? e.title : 'Sh.', name };
    const match = cleanText(e.match, 120);
    if (match) out.match = match;
    return out;
  });
  const ignored = Array.isArray(body.ignored)
    ? [...new Set(body.ignored.map((s) => cleanText(s, 120)).filter(Boolean))].slice(0, MAX_EMPLOYEES)
    : [];
  return { employees, ignored };
}

// Image settings shared by every device. Unknown keys and bad values are
// dropped; the page uses its defaults for anything missing.
const SETTING_RULES = {
  title: (v) => typeof v === 'string' && v.trim() !== '' && v.length <= 60,
  addHours: (v) => Number.isInteger(v) && v >= 0 && v <= 23,
  addMinutes: (v) => Number.isInteger(v) && v >= 0 && v <= 59,
  seconds: (v) => v === 'ignore' || v === 'roundup',
  columns: (v) => Number.isInteger(v) && v >= 1 && v <= 4,
  nameCase: (v) => v === 'asis' || v === 'upper' || v === 'title',
  bg: (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v),
  fg: (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v),
  line: (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v),
  showDate: (v) => typeof v === 'boolean',
  hideAbsent: (v) => typeof v === 'boolean',
};

function cleanSettings(raw) {
  const out = {};
  if (raw && typeof raw === 'object') {
    for (const [k, ok] of Object.entries(SETTING_RULES)) if (ok(raw[k])) out[k] = raw[k];
  }
  return out;
}

export const onRequestGet = ({ env }) => handle(async () => json(await readState(env)));

export const onRequestPost = ({ request, env }) => handle(async () => {
  const body = await readBody(request);
  await requireAdmin(env, body);
  return json({ ok: true });
});

export const onRequestPut = ({ request, env }) => handle(async () => {
  const store = kv(env);
  const body = await readBody(request);
  await requireAdmin(env, body);
  const { employees, ignored } = validate(body);
  const current = await readState(env);
  if ((body.base ?? null) !== (current.updatedAt ?? null)) return json({ error: 'conflict', current }, 409);
  const settings = cleanSettings('settings' in body ? body.settings : current.settings);
  const next = { employees, ignored, settings, updatedAt: Math.max(Date.now(), (current.updatedAt || 0) + 1) };
  if (current.employees) await store.put(PREV_KEY, JSON.stringify(current)); // one-step undo, via the dashboard
  await store.put(KEY, JSON.stringify(next));
  return json(next);
});
