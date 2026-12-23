/* Punch Out Time Panel
 *
 * 1. Reads the access-control "IN REPORT" (.xlsx) in the browser.
 * 2. Finds each employee's first punch-in of the day and adds the work time
 *    (default 8 h 31 min) to get the earliest time they may leave.
 * 3. Draws the panel image (time.jpg) from the employee list, sorted A–Z.
 *
 * The employee list is kept on the server (/api/employees, Cloudflare Pages
 * Function + KV). Adding, deleting and ignoring names needs the admin password,
 * which the server checks. With no server (opened as a local file or on a
 * static host) the app runs in "local test mode" and keeps the list in this
 * browser only.
 */
(() => {
  'use strict';

  const API_URL = '/api/employees';
  const LS_DATA = 'punchPanel.data.v1';
  const SS_PASSWORD = 'punchPanel.pw';
  const TITLES = ['Sh.', 'Sm.', 'Ms.', 'Dr.', ''];

  // The office display accepts at most this size, so the image is always exactly this.
  const PANEL_W = 1456;
  const PANEL_H = 832;

  // The panel font ships with the site (fonts/), so a PC and a phone draw the
  // same image. Carlito has the same letter widths as Calibri.
  const PANEL_FONT_FAMILY = 'PanelFont';
  const PANEL_FONT_URL = 'fonts/Carlito-Bold-latin.woff2';
  const PANEL_FONT = `"${PANEL_FONT_FAMILY}", Calibri, Arial, sans-serif`;

  // Image settings are stored on the server with the employee list, so every
  // device uses the same ones. Only an admin can change them.
  const DEFAULTS = Object.freeze({
    title: "Today's Punch Out Time",
    addHours: 8,
    addMinutes: 31,
    seconds: 'ignore',      // 'ignore' | 'roundup'
    columns: 2,
    nameCase: 'asis',       // 'asis' | 'upper' | 'title'
    bg: '#000000',
    fg: '#ffe066',
    line: '#ff8c1a',
    showDate: true,
    hideAbsent: false,
  });
  const CHOICES = { seconds: ['ignore', 'roundup'], nameCase: ['asis', 'upper', 'title'] };
  const RANGES = { addHours: [0, 23], addMinutes: [0, 59], columns: [1, 4] };

  // Keeps only known, valid settings; anything else falls back to the default.
  function cleanSettings(raw) {
    const s = { ...DEFAULTS };
    if (!raw || typeof raw !== 'object') return s;
    for (const k of Object.keys(DEFAULTS)) {
      const v = raw[k];
      if (typeof v !== typeof DEFAULTS[k]) continue;
      if (k in RANGES && !(Number.isInteger(v) && v >= RANGES[k][0] && v <= RANGES[k][1])) continue;
      if (k in CHOICES && !CHOICES[k].includes(v)) continue;
      if ((k === 'bg' || k === 'fg' || k === 'line') && !/^#[0-9a-f]{6}$/i.test(v)) continue;
      if (k === 'title' && !v.trim()) continue;
      s[k] = k === 'title' ? v.slice(0, 60) : v;
    }
    return s;
  }

  /* ---------- small helpers ---------- */

  const $ = (sel) => document.querySelector(sel);
  const pad2 = (n) => String(n).padStart(2, '0');
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const tidy = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  // Comparison key for names: upper case, letters and digits only.
  const norm = (s) => tidy(s).toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const words = (key) => key.split(' ').filter(Boolean);
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  // A–Z, ignoring upper/lower case, word by word ("A Bcd" before "Abc").
  const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

  function el(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') n[k] = v;
      else n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : String(c));
    return n;
  }

  const fmtHM = (mins) => { const m = ((mins % 1440) + 1440) % 1440; return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60); };
  const fmtHMS = (secs) => pad2(Math.floor(secs / 3600)) + ':' + pad2(Math.floor(secs / 60) % 60) + ':' + pad2(secs % 60);
  const dateKey = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
  const fmtDate = (key) => { const [y, m, d] = key.split('-'); return `${d}-${m}-${y}`; };
  const todayKey = () => { const t = new Date(); return dateKey(t.getFullYear(), t.getMonth() + 1, t.getDate()); };

  function leaveTime(inSecs, s) {
    let mins = Math.floor(inSecs / 60);
    if (s.seconds === 'roundup' && inSecs % 60) mins += 1;
    return fmtHM(mins + Number(s.addHours) * 60 + Number(s.addMinutes));
  }

  function caseName(name, mode) {
    if (mode === 'upper') return name.toUpperCase();
    if (mode === 'title') return name.toLowerCase().replace(/(^|[\s.\-'])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
    return name;
  }

  /* ---------- reading the IN report ---------- */

  // e.g. Admitted 'FIRST  LAST,  [EMPLOYEE PARTITION.]' (Card: 12345) at '...' (IN) ...
  const ADMIT_RE = /Admitted\s+'(.*?)\s*\[([^\]]*)\]\s*'/i;

  // Turns the card-holder field into a plain name:
  // "SP12345 (01/02), First Last" -> "First Last", "FIRST  LAST," -> "FIRST LAST"
  function cleanName(raw) {
    return tidy(String(raw)
      .replace(/\bSP\d+\b/gi, ' ')
      .replace(/\(\s*\d+\s*\/\s*\d+\s*\)/g, ' ')
      .replace(/[,;]+/g, ' '));
  }

  // Excel date serial, Date object or text -> { date: 'YYYY-MM-DD', secs: seconds after midnight }
  function toDateTime(v) {
    if (typeof v === 'number' && v > 20000 && v < 100000) {
      let days = Math.floor(v);
      let secs = Math.floor((v - days) * 86400 + 0.001); // drop milliseconds, never round up
      if (secs >= 86400) { secs -= 86400; days += 1; }
      const d = new Date(Date.UTC(1899, 11, 30) + days * 86400000);
      return { date: dateKey(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()), secs };
    }
    if (v instanceof Date && !isNaN(v)) {
      return { date: dateKey(v.getFullYear(), v.getMonth() + 1, v.getDate()), secs: v.getHours() * 3600 + v.getMinutes() * 60 + v.getSeconds() };
    }
    if (typeof v === 'string') {
      const m = /(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([AaPp][Mm])?/.exec(v);
      if (!m) return null;
      let y, mo, d;
      if (m[1].length === 4) { y = +m[1]; mo = +m[2]; d = +m[3]; }
      else {
        y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
        if (+m[1] > 12) { d = +m[1]; mo = +m[2]; } else { mo = +m[1]; d = +m[2]; } // report uses m/d/yy
      }
      let h = +m[4];
      const ap = (m[7] || '').toUpperCase();
      if (ap === 'PM' && h < 12) h += 12;
      if (ap === 'AM' && h === 12) h = 0;
      return { date: dateKey(y, mo, d), secs: h * 3600 + +m[5] * 60 + +(m[6] || 0) };
    }
    return null;
  }

  function findHeader(row) {
    const cols = { text: -1, msgTime: -1, serverTime: -1, type: -1 };
    row.forEach((v, i) => {
      if (typeof v !== 'string') return;
      const s = v.trim().toLowerCase();
      if (s === 'message text') cols.text = i;
      else if (s.startsWith('message date')) cols.msgTime = i;
      else if (s.startsWith('server date')) cols.serverTime = i;
      else if (s === 'message type') cols.type = i;
    });
    return cols.text >= 0 && (cols.msgTime >= 0 || cols.serverTime >= 0) ? cols : null;
  }

  function parseRow(row, cols) {
    const textIdx = cols ? cols.text : row.findIndex((v) => typeof v === 'string' && ADMIT_RE.test(v));
    const text = row[textIdx];
    if (typeof text !== 'string') return null;
    const m = ADMIT_RE.exec(text);
    if (!m) return null;
    if (/\(OUT\)/i.test(text) && !/\(IN\)/i.test(text)) return null;
    if (cols && cols.type >= 0 && typeof row[cols.type] === 'string' && !/admitted/i.test(row[cols.type])) return null;

    // Prefer "Message Date/Time" (the time at the turnstile), then "Server Date/Time".
    const timeCols = cols ? [cols.msgTime, cols.serverTime] : row.map((_, i) => i);
    let t = null;
    for (const i of timeCols) if (i >= 0 && (t = toDateTime(row[i]))) break;
    if (!t) return null;

    const name = cleanName(m[1]);
    const key = norm(name);
    if (!key) return null;
    return { name, key, partition: tidy(m[2]), employee: /employee/i.test(m[2]), date: t.date, secs: t.secs };
  }

  function parseWorkbook(buffer) {
    const wb = XLSX.read(buffer, { type: 'array' });
    const swipes = [];
    for (const sheetName of wb.SheetNames) {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, raw: true, defval: null, blankrows: false });
      let cols = null;
      for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const header = findHeader(row);
        if (header) { cols = header; continue; }
        const swipe = parseRow(row, cols);
        if (swipe) swipes.push(swipe);
      }
    }
    return swipes;
  }

  // Groups swipes by day and keeps each person's earliest punch-in.
  function buildReport(swipes, fileName) {
    const byDate = new Map();
    for (const s of swipes) {
      if (!byDate.has(s.date)) byDate.set(s.date, new Map());
      const people = byDate.get(s.date);
      const prev = people.get(s.key);
      if (!prev || s.secs < prev.secs) people.set(s.key, s);
    }
    const dates = [...byDate.keys()].sort();
    let date = dates[0];
    for (const d of dates) if (byDate.get(d).size >= byDate.get(date).size) date = d;
    return { fileName, byDate, dates, date, swipeCount: swipes.length };
  }

  /* ---------- matching report names to the employee list ---------- */

  function matchEmployees(employees, people) {
    const found = new Map();      // employee id -> person
    const claimed = new Set();    // person keys already used
    const persons = [...people.values()];
    const take = (e, p) => { found.set(e.id, p); claimed.add(p.key); };
    const free = (p) => !claimed.has(p.key);

    // 1. exact name (or the saved report name)
    for (const e of employees) {
      for (const k of [e.match && norm(e.match), norm(e.name)]) {
        if (k && people.has(k) && free(people.get(k))) { take(e, people.get(k)); break; }
      }
    }
    // 2. same words in another order ("LAST FIRST" = "FIRST LAST")
    const sig = (key) => words(key).sort().join(' ');
    for (const e of employees) {
      if (found.has(e.id)) continue;
      const s = sig(norm(e.name));
      const hits = persons.filter((p) => free(p) && sig(p.key) === s);
      if (hits.length === 1) take(e, hits[0]);
    }
    // 3. every word of a 2+ word name appears in exactly one report name
    //    ("First Last" -> "FIRST MIDDLE LAST")
    for (const e of employees) {
      if (found.has(e.id)) continue;
      const w = words(norm(e.name));
      if (w.length < 2) continue;
      const hits = persons.filter((p) => { if (!free(p)) return false; const pw = words(p.key); return w.every((x) => pw.includes(x)); });
      if (hits.length === 1) take(e, hits[0]);
    }
    return { found, unmatched: persons.filter(free) };
  }

  /* ---------- state ---------- */

  const state = {
    mode: null,            // 'server' | 'local'
    serverError: null,
    employees: [],
    ignored: [],
    updatedAt: null,
    fromSeed: false,
    password: sessionStorage.getItem(SS_PASSWORD) || null,
    report: null,
    settings: { ...DEFAULTS },  // saved settings, shared by all devices
    settingsDraft: null,        // admin's unsaved changes, previewed live
    fontOk: null,               // did the panel font load?
    showOthers: false,
    search: '',
    drafts: new Map(),     // edits in the "New names" table, by person key
    view: null,            // last computed view
  };

  const isAdmin = () => state.mode === 'local' || !!state.password;
  const settingsNow = () => state.settingsDraft || state.settings;

  function seedEmployees() {
    return (window.SEED_EMPLOYEES || []).map((e, i) => ({ id: 'seed-' + (i + 1), title: e.title ?? 'Sh.', name: tidy(e.name), ...(e.match ? { match: tidy(e.match) } : {}) }));
  }

  function applyData(d) {
    d = d || {};
    state.fromSeed = !Array.isArray(d.employees);
    state.employees = state.fromSeed ? seedEmployees() : d.employees;
    state.ignored = Array.isArray(d.ignored) ? d.ignored : [];
    state.settings = cleanSettings(d.settings);
    state.updatedAt = d.updatedAt ?? null;
  }

  async function loadPanelFont() {
    try {
      const face = new FontFace(PANEL_FONT_FAMILY, `url("${PANEL_FONT_URL}") format("woff2")`, { weight: '700' });
      await face.load();
      document.fonts.add(face);
      state.fontOk = true;
    } catch (err) {
      console.warn('Panel font did not load', err);
      state.fontOk = false;
    }
  }

  async function api(method, body) {
    try {
      const r = await fetch(API_URL, {
        method,
        cache: 'no-store',
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const isJson = (r.headers.get('content-type') || '').includes('application/json');
      let data = null;
      if (isJson) { try { data = await r.json(); } catch { /* empty body */ } }
      return { ok: r.ok && isJson, status: r.status, isJson, data };
    } catch (err) {
      return { ok: false, status: 0, isJson: false, data: null, err };
    }
  }

  async function loadData() {
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      const res = await api('GET');
      if (res.isJson) {
        state.mode = 'server';
        if (res.ok) applyData(res.data);
        else { state.serverError = res.data?.error || `HTTP ${res.status}`; applyData(null); }
        return;
      }
    }
    // No API here: local test mode.
    state.mode = 'local';
    let d = null;
    try { d = JSON.parse(localStorage.getItem(LS_DATA) || 'null'); } catch { /* ignore */ }
    applyData(d);
  }

  /* ---------- admin actions ---------- */

  function askPassword() {
    return new Promise((resolve) => {
      const dlg = $('#pwDialog'), form = $('#pwForm'), input = $('#pwInput'), err = $('#pwError'), cancel = $('#pwCancel');
      input.value = '';
      err.textContent = '';
      const finish = (value) => {
        form.removeEventListener('submit', onSubmit);
        cancel.removeEventListener('click', onCancel);
        dlg.removeEventListener('cancel', onCancel);
        if (dlg.open) dlg.close();
        resolve(value);
      };
      const onCancel = (ev) => { ev.preventDefault(); finish(null); };
      const onSubmit = async (ev) => {
        ev.preventDefault();
        const pw = input.value;
        if (!pw) return;
        err.textContent = 'Checking…';
        const res = await api('POST', { password: pw });
        if (res.ok) return finish(pw);
        err.textContent = res.status === 401 ? 'Wrong password.' : (res.data?.error || 'Could not reach the server.');
        input.select();
      };
      form.addEventListener('submit', onSubmit);
      cancel.addEventListener('click', onCancel);
      dlg.addEventListener('cancel', onCancel);
      dlg.showModal();
      input.focus();
    });
  }

  async function unlock() {
    if (isAdmin()) return true;
    const pw = await askPassword();
    if (!pw) return false;
    state.password = pw;
    sessionStorage.setItem(SS_PASSWORD, pw);
    render();
    return true;
  }

  function lock() {
    state.password = null;
    sessionStorage.removeItem(SS_PASSWORD);
    render();
  }

  // Saves the whole document; `patch` replaces employees, ignored and/or settings.
  async function save(patch, message) {
    const doc = {
      employees: patch.employees || state.employees,
      ignored: patch.ignored || state.ignored,
      settings: patch.settings || state.settings,
    };
    if (state.mode === 'local') {
      const d = { ...doc, updatedAt: Date.now() };
      localStorage.setItem(LS_DATA, JSON.stringify(d));
      applyData(d);
      render();
      toast(message);
      return true;
    }
    if (!(await unlock())) return false;
    document.body.classList.add('busy');
    const res = await api('PUT', { password: state.password, base: state.updatedAt, ...doc });
    document.body.classList.remove('busy');
    if (res.ok) { applyData(res.data); render(); toast(message); return true; }
    if (res.status === 401) { lock(); toast('The admin password was not accepted. Please unlock again.', 'error'); return false; }
    if (res.status === 409 && res.data?.current) {
      applyData(res.data.current); render();
      toast('The list was changed from another computer and has been reloaded. Please try again.', 'error');
      return false;
    }
    toast('Could not save: ' + (res.data?.error || (res.status ? `HTTP ${res.status}` : 'no connection')), 'error');
    return false;
  }

  async function addEmployees(items) {
    const taken = new Set(state.employees.map((e) => norm(e.name)));
    const added = [], skipped = [];
    for (const it of items) {
      const name = tidy(it.name);
      const key = norm(name);
      if (!key) continue;
      if (taken.has(key)) { skipped.push(name); continue; }
      taken.add(key);
      const e = { id: newId(), title: TITLES.includes(it.title) ? it.title : 'Sh.', name };
      if (it.match && norm(it.match) !== key) e.match = tidy(it.match);
      added.push(e);
    }
    if (!added.length) {
      toast(skipped.length ? `Already in the list: ${skipped.join(', ')}` : 'Nothing to add.', 'error');
      return false;
    }
    let msg = added.length === 1 ? `Added ${added[0].name}` : `Added ${added.length} employees`;
    if (skipped.length) msg += ` (already in the list: ${skipped.join(', ')})`;
    return save({ employees: [...state.employees, ...added] }, msg);
  }

  async function deleteEmployee(emp) {
    if (!confirm(`Delete ${tidy(emp.title + ' ' + emp.name)} from the employee list?`)) return;
    await save({ employees: state.employees.filter((e) => e.id !== emp.id) }, `Deleted ${emp.name}`);
  }

  async function ignoreName(name) {
    if (state.ignored.some((n) => norm(n) === norm(name))) return;
    await save({ ignored: [...state.ignored, name] }, `"${name}" will not be shown as a new name again`);
  }

  async function restoreName(name) {
    await save({ ignored: state.ignored.filter((n) => norm(n) !== norm(name)) }, `Restored "${name}"`);
  }

  async function saveSettingsForEveryone() {
    if (!state.settingsDraft) return;
    if (await save({ settings: cleanSettings(state.settingsDraft) }, 'Image settings saved. Every device now uses them.')) {
      state.settingsDraft = null;
      render();
    }
  }

  /* ---------- rendering ---------- */

  function computeView() {
    const employees = [...state.employees].sort(byName);
    const people = state.report ? state.report.byDate.get(state.report.date) : new Map();
    const { found, unmatched } = matchEmployees(employees, people);
    const ignoredKeys = new Set(state.ignored.map(norm));
    const fresh = unmatched.filter((p) => !ignoredKeys.has(p.key)).sort(byName);
    return {
      employees,
      found,
      people,
      newEmployees: fresh.filter((p) => p.employee),
      newOthers: fresh.filter((p) => !p.employee),
    };
  }

  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => { renderQueued = false; render(); });
  }

  function render() {
    state.view = computeView();
    document.body.classList.toggle('is-admin', isAdmin());
    renderHeader();
    renderReportInfo();
    renderNewNames();
    renderEmployees();
    renderIgnored();
    if (!state.settingsDraft) fillSettings();
    renderSettingsState();
    drawPanel();
  }

  function renderHeader() {
    const badge = $('#modeBadge');
    const btn = $('#adminBtn');
    const banner = $('#banner');
    if (state.mode === 'server') {
      badge.className = 'badge ' + (state.serverError ? 'error' : 'server');
      badge.textContent = state.serverError ? 'Server problem' : 'Saved on server';
      btn.hidden = false;
      btn.textContent = state.password ? 'Lock admin' : 'Admin';
      btn.classList.toggle('unlocked', !!state.password);
    } else {
      badge.className = 'badge local';
      badge.textContent = 'Local test mode';
      btn.hidden = true;
    }

    banner.hidden = false;
    if (state.serverError) {
      banner.className = 'banner error';
      banner.textContent = `The server reported a problem: ${state.serverError}. The starting list is shown and changes cannot be saved until this is fixed.`;
    } else if (state.mode === 'local') {
      banner.className = 'banner';
      banner.textContent = 'Local test mode: no server was found, so the employee list is saved only in this browser and add/delete is not password protected. Once the site is deployed to Cloudflare, the list is shared and protected by the admin password.';
    } else if (state.fromSeed) {
      banner.className = 'banner info';
      banner.textContent = 'Showing the starting employee list. It is saved to the server the first time an admin adds, deletes or ignores a name, or saves the image settings.';
    } else {
      banner.hidden = true;
    }
  }

  function renderReportInfo() {
    const box = $('#reportInfo');
    const r = state.report;
    box.replaceChildren();
    if (!r) { box.hidden = true; return; }
    box.hidden = false;
    const people = r.byDate.get(r.date);
    const matched = state.view.found.size;

    let dateNode;
    if (r.dates.length > 1) {
      dateNode = el('select', { 'aria-label': 'Report date', onchange: (ev) => { state.report.date = ev.target.value; state.drafts.clear(); render(); } },
        r.dates.map((d) => el('option', { value: d, selected: d === r.date, text: `${fmtDate(d)} (${r.byDate.get(d).size})` })));
    } else {
      dateNode = el('strong', { text: fmtDate(r.date) });
    }
    box.append(
      el('span', { class: 'file', text: r.fileName }),
      el('span', {}, 'Date: ', dateNode, ' ',
        r.date === todayKey() ? el('span', { class: 'chip ok', text: 'today' }) : el('span', { class: 'chip warn', text: 'not today' })),
      el('span', { text: `${people.size} people punched in` }),
      el('span', {}, el('strong', { text: `${matched} of ${state.view.employees.length}` }), ' employees found'),
    );
  }

  function draftFor(p) {
    if (!state.drafts.has(p.key)) state.drafts.set(p.key, { checked: p.employee, title: 'Sh.', name: p.name });
    return state.drafts.get(p.key);
  }

  function titleSelect(value, onChange, label) {
    return el('select', { 'aria-label': label || 'Title', onchange: (ev) => onChange(ev.target.value) },
      TITLES.map((t) => el('option', { value: t, selected: t === value, text: t || '(none)' })));
  }

  function renderNewNames() {
    const { newEmployees, newOthers } = state.view;
    const card = $('#newCard');
    const total = newEmployees.length + newOthers.length;
    card.hidden = !state.report || total === 0;
    if (card.hidden) return;

    const list = state.showOthers ? [...newEmployees, ...newOthers] : newEmployees;
    // Contractors swipe in every day: only highlight the card for new employees.
    card.classList.toggle('attention', newEmployees.length > 0);
    $('#newCount').textContent = `(${newEmployees.length}${newOthers.length ? ` + ${newOthers.length} other` : ''})`;
    $('#newIntro').textContent = list.length
      ? 'These people punched in but are not in the employee list. Tick the ones to add, check the title and name, then add them.'
      : 'No new employees in this report. Card holders from other partitions (contractors, security, visitors) are hidden.';
    $('#newTable').closest('.table-wrap').hidden = !list.length;
    $('#addSelected').hidden = !list.length;
    const tbody = $('#newTable tbody');
    tbody.replaceChildren();
    for (const p of list) {
      const d = draftFor(p);
      tbody.append(el('tr', { class: p.employee ? '' : 'other' },
        el('td', {}, el('input', { type: 'checkbox', checked: d.checked, 'aria-label': `Add ${p.name}`, onchange: (ev) => { d.checked = ev.target.checked; } })),
        el('td', {}, titleSelect(d.title, (v) => { d.title = v; })),
        el('td', {},
          el('input', { type: 'text', value: d.name, maxlength: 80, 'aria-label': 'Name on panel', oninput: (ev) => { d.name = ev.target.value; } }),
          el('span', { class: 'src', text: `${p.employee ? 'Employee' : p.partition}: ${p.name}` })),
        el('td', { class: 'num', text: fmtHMS(p.secs).slice(0, 5) }),
        el('td', {}, el('button', { class: 'btn small', type: 'button', title: 'Never show this name as new again', onclick: () => ignoreName(p.name), text: 'Ignore' })),
      ));
    }

    const toggle = $('#toggleOthers');
    toggle.hidden = newOthers.length === 0;
    toggle.textContent = state.showOthers
      ? 'Hide other card holders'
      : `Show ${newOthers.length} other card holder${newOthers.length === 1 ? '' : 's'}`;
  }

  function renderEmployees() {
    const { employees, found } = state.view;
    const s = settingsNow();
    const q = norm(state.search);
    const tbody = $('#empTable tbody');
    tbody.replaceChildren();
    $('#empCount').textContent = `(${employees.length})`;

    const summary = $('#summary');
    summary.hidden = !state.report;
    if (state.report) {
      summary.replaceChildren(el('strong', { text: String(found.size) }), ` punched in, ${employees.length - found.size} not yet.`);
    }

    const shown = q ? employees.filter((e) => norm(e.name).includes(q)) : employees;
    if (!shown.length) {
      tbody.append(el('tr', {}, el('td', { colspan: 4, class: 'empty', text: q ? 'No employee matches the search.' : 'The employee list is empty.' })));
    }
    for (const e of shown) {
      const p = found.get(e.id);
      const alias = p && norm(p.name) !== norm(e.name) ? el('span', { class: 'alias', text: `in report as ${p.name}` }) : null;
      tbody.append(el('tr', { class: p ? 'present' : '' },
        el('td', {}, el('span', { class: 'ttl', text: e.title }), ' ', caseName(e.name, s.nameCase), alias),
        el('td', { class: 'num' + (p ? '' : ' absent'), text: p ? fmtHMS(p.secs) : '—' }),
        el('td', { class: 'num' + (p ? ' out' : ' absent'), text: p ? leaveTime(p.secs, s) : '—' }),
        el('td', { class: 'admin-col' },
          el('button', { class: 'icon-btn', type: 'button', title: `Delete ${e.name}`, 'aria-label': `Delete ${e.name}`, onclick: () => deleteEmployee(e), text: '✕' })),
      ));
    }
  }

  function renderIgnored() {
    const box = $('#ignoredBox');
    box.hidden = state.ignored.length === 0;
    $('#ignoredCount').textContent = `(${state.ignored.length})`;
    $('#ignoredList').replaceChildren(...[...state.ignored].sort((a, b) => a.localeCompare(b)).map((n) =>
      el('li', {}, el('span', { text: n }), el('button', { class: 'btn small', type: 'button', onclick: () => restoreName(n), text: 'Restore' }))));
  }

  /* ---------- panel image ---------- */

  function panelRows() {
    const { employees, found } = state.view;
    const s = settingsNow();
    const rows = [];
    for (const e of employees) {
      const p = found.get(e.id);
      if (s.hideAbsent && !p) continue;
      rows.push({ title: e.title, name: caseName(e.name, s.nameCase), time: p ? leaveTime(p.secs, s) : '' });
    }
    return rows;
  }

  function drawPanel() {
    const s = settingsNow();
    const dateText = s.showDate ? fmtDate(state.report ? state.report.date : todayKey()) : '';
    paintPanel($('#panel'), panelRows(), s, dateText);
  }

  function paintPanel(canvas, rows, s, dateText) {
    const W = PANEL_W, H = PANEL_H;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    const font = (px) => `bold ${Math.max(6, Math.floor(px))}px ${PANEL_FONT}`;
    const textW = (t) => ctx.measureText(t).width;

    ctx.fillStyle = s.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'middle';

    const padX = Math.round(W * 0.015);
    const padY = Math.round(H * 0.012);
    const lw = Math.max(2, Math.round(Math.min(W / 1920, H / 1080) * 4));

    // Heading, with the date on the right
    const headH = Math.round(H * 0.11);
    const headMid = padY + headH / 2;
    const df = headH * 0.36;
    ctx.font = font(df);
    const dw = dateText ? textW(dateText) : 0;
    let tf = headH * 0.58;
    ctx.font = font(tf);
    const maxTitleW = Math.max(W * 0.3, W - 2 * (padX * 2 + (dw ? dw + padX : 0)));
    const tw = textW(s.title);
    if (tw > maxTitleW) tf *= maxTitleW / tw;
    ctx.fillStyle = s.fg;
    ctx.textAlign = 'center';
    ctx.font = font(tf);
    ctx.fillText(s.title, W / 2, headMid);
    if (dateText) {
      ctx.textAlign = 'right';
      ctx.font = font(df);
      ctx.fillText(dateText, W - padX * 2, headMid);
    }

    const lineY = padY + headH;
    ctx.fillStyle = s.line;
    ctx.fillRect(padX, lineY, W - 2 * padX, lw);

    // Columns
    const cols = clamp(Number(s.columns) || 2, 1, 4);
    const perCol = Math.max(1, Math.ceil(rows.length / cols));
    const colW = (W - 2 * padX) / cols;
    const top = lineY + lw + Math.round(H * 0.008);
    const bottom = H - padY;
    for (let c = 1; c < cols; c++) ctx.fillRect(Math.round(padX + c * colW - lw / 2), lineY, lw, bottom - lineY);

    const HEAD_ROWS = 1.1;
    const rowH = Math.min((bottom - top) / (perCol + HEAD_ROWS), H * 0.085);
    const inner = colW * 0.035;
    const avail = colW - 2 * inner;

    let f = rowH * 0.74;
    const measure = () => {
      ctx.font = font(f);
      const titleW = rows.reduce((m, r) => Math.max(m, textW(r.title)), 0);
      const nameW = rows.reduce((m, r) => Math.max(m, textW(r.name)), textW('Name'));
      const timeW = Math.max(textW('00:00'), textW('Time'));
      const gap = f * 0.45;
      return { titleW, nameW, timeW, gap, need: titleW + (titleW ? gap : 0) + nameW + gap * 1.5 + timeW };
    };
    let m = measure();
    for (let i = 0; i < 6 && m.need > avail; i++) { f *= (avail / m.need) * 0.99; m = measure(); }

    ctx.fillStyle = s.fg;
    ctx.font = font(f);
    const headY = top + (rowH * HEAD_ROWS) / 2;
    for (let c = 0; c < cols; c++) {
      const slice = rows.slice(c * perCol, (c + 1) * perCol);
      if (!slice.length && c > 0) continue;
      const x0 = padX + c * colW;
      const titleX = x0 + inner;
      const nameX = titleX + m.titleW + (m.titleW ? m.gap : 0);
      const timeRight = x0 + colW - inner;
      const timeMid = timeRight - m.timeW / 2;
      const nameMid = (titleX + timeRight - m.timeW - m.gap) / 2;

      ctx.textAlign = 'center';
      ctx.fillText('Name', nameMid, headY);
      ctx.fillText('Time', timeMid, headY);
      slice.forEach((r, i) => {
        const y = top + rowH * HEAD_ROWS + rowH * (i + 0.5);
        ctx.textAlign = 'left';
        if (r.title) ctx.fillText(r.title, titleX, y);
        ctx.fillText(r.name, nameX, y);
        if (r.time) { ctx.textAlign = 'right'; ctx.fillText(r.time, timeRight, y); }
      });
    }
    if (!rows.length) {
      ctx.textAlign = 'center';
      ctx.font = font(H * 0.05);
      ctx.fillText(state.employees.length ? 'Nobody has punched in yet' : 'No employees in the list', W / 2, (top + bottom) / 2);
    }
  }

  function download(type) {
    if (!state.report && !confirm('No report has been loaded, so the image has no times. Download it anyway?')) return;
    if (!state.fontOk && !confirm('The panel font did not load, so this image may look different from one made on another device. Download it anyway?')) return;
    drawPanel();
    const canvas = $('#panel');
    const mime = type === 'png' ? 'image/png' : 'image/jpeg';
    canvas.toBlob((blob) => {
      if (!blob) { toast('Could not create the image.', 'error'); return; }
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: type === 'png' ? 'time.png' : 'time.jpg' });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }, mime, 0.95);
  }

  /* ---------- toast ---------- */

  let toastTimer = 0;
  function toast(msg, kind) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (kind === 'error' ? ' error' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, kind === 'error' ? 6000 : 3000);
  }

  /* ---------- wiring ---------- */

  async function handleFile(file) {
    if (!file) return;
    try {
      const swipes = parseWorkbook(await file.arrayBuffer());
      if (!swipes.length) throw new Error('no "Card Admitted" rows were found in it');
      state.report = buildReport(swipes, file.name);
      state.drafts.clear();
      render();
      toast(`Read ${swipes.length} punch-ins from ${file.name}`);
    } catch (err) {
      console.error(err);
      toast(`Could not read ${file.name}: ${err.message}`, 'error');
    }
  }

  // Puts the current settings into the form (skipped while the admin is editing).
  function fillSettings() {
    const s = settingsNow();
    for (const inp of document.querySelectorAll('#settings [data-key]')) {
      const v = s[inp.dataset.key];
      if (inp.type === 'checkbox') inp.checked = !!v; else inp.value = String(v);
    }
  }

  function renderSettingsState() {
    const dirty = !!state.settingsDraft;
    $('#settingsStatus').textContent = dirty
      ? 'Unsaved changes. The preview shows them, but other devices still use the saved settings.'
      : 'These settings are shared: every PC and phone makes the same image.';
    $('#settingsStatus').classList.toggle('dirty', dirty);
    $('#saveSettings').disabled = !dirty;
    $('#discardSettings').disabled = !dirty;
  }

  function bindSettings() {
    for (const inp of document.querySelectorAll('#settings [data-key]')) {
      const key = inp.dataset.key;
      const update = () => {
        let v;
        if (inp.type === 'checkbox') v = inp.checked;
        else if (typeof DEFAULTS[key] === 'number') {
          v = Number(inp.value);
          if (inp.value === '' || !Number.isInteger(v)) return;
          if (inp.min !== '' && v < Number(inp.min)) return;
          if (inp.max !== '' && v > Number(inp.max)) return;
        } else v = inp.value;
        state.settingsDraft = { ...settingsNow(), [key]: v };
        scheduleRender();
      };
      inp.addEventListener('input', update);
      inp.addEventListener('change', update);
    }
    $('#saveSettings').addEventListener('click', saveSettingsForEveryone);
    $('#discardSettings').addEventListener('click', () => { state.settingsDraft = null; render(); });
    $('#resetSettings').addEventListener('click', () => {
      state.settingsDraft = { ...DEFAULTS };
      fillSettings();
      render();
    });
  }

  function bindEvents() {
    const drop = $('#drop');
    const fileInput = $('#fileInput');
    fileInput.addEventListener('change', () => { handleFile(fileInput.files[0]); fileInput.value = ''; });
    // Accept a dropped file anywhere on the page.
    window.addEventListener('dragover', (ev) => { ev.preventDefault(); drop.classList.add('over'); });
    window.addEventListener('dragleave', (ev) => { if (!ev.relatedTarget) drop.classList.remove('over'); });
    window.addEventListener('drop', (ev) => {
      ev.preventDefault();
      drop.classList.remove('over');
      handleFile(ev.dataTransfer && ev.dataTransfer.files[0]);
    });

    $('#preview').addEventListener('click', (ev) => ev.currentTarget.classList.toggle('zoomed'));
    $('#dlJpg').addEventListener('click', () => download('jpg'));
    $('#dlPng').addEventListener('click', () => download('png'));
    $('#adminBtn').addEventListener('click', () => (state.password ? lock() : unlock()));
    $('#unlockLink').addEventListener('click', () => unlock());
    $('#search').addEventListener('input', (ev) => { state.search = ev.target.value; renderEmployees(); });
    $('#toggleOthers').addEventListener('click', () => { state.showOthers = !state.showOthers; renderNewNames(); });

    $('#addSelected').addEventListener('click', async () => {
      const list = state.showOthers ? [...state.view.newEmployees, ...state.view.newOthers] : state.view.newEmployees;
      const items = list.map((p) => ({ p, d: draftFor(p) })).filter(({ d }) => d.checked)
        .map(({ p, d }) => ({ title: d.title, name: d.name, match: p.name }));
      if (!items.length) { toast('Tick at least one name to add.', 'error'); return; }
      await addEmployees(items);
    });

    const addTitle = $('#addTitle');
    addTitle.replaceChildren(...TITLES.map((t) => el('option', { value: t, text: t || '(none)' })));
    $('#addForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const nameInput = $('#addName');
      if (await addEmployees([{ title: addTitle.value, name: nameInput.value }])) {
        nameInput.value = '';
        addTitle.value = 'Sh.';
      }
    });
  }

  async function start() {
    localStorage.removeItem('punchPanel.settings.v1'); // settings used to be per browser
    bindSettings();
    bindEvents();
    await Promise.all([loadData(), loadPanelFont()]);
    render();
    if (!state.fontOk) toast('The panel font did not load, so this image may look different from other devices. Reload the page to try again.', 'error');
  }

  start();
})();
