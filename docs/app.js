/* Punch Out Time Panel
 *
 * Upload the access-control "IN REPORT" (.xlsx). For every person in it, the
 * page takes their first punch-in of the day, adds 8 h 31 min and rounds UP
 * to the next whole minute, so leaving at the shown time always gives a stay
 * of at least 8 h 31 min. The result is drawn on a 1456 x 832 image
 * (time.jpg) for the office display.
 *
 * Everything happens in the browser: the file is not uploaded and nothing is
 * stored. The font ships with the site, so a PC and a phone make the same image.
 */
(() => {
  'use strict';

  const PANEL_W = 1456;                       // the office display's maximum size
  const PANEL_H = 832;
  const STAY_SECONDS = (8 * 60 + 31) * 60;    // 8 h 31 min
  const TITLE = "Today's Punch Out Time";
  const COLORS = { bg: '#000000', text: '#ffe066', line: '#ff8c1a' };
  const FONT_FAMILY = 'PanelFont';
  const FONT_URL = 'fonts/Carlito-Bold-latin.woff2'; // same letter widths as Calibri
  const FONT = `"${FONT_FAMILY}", Calibri, Arial, sans-serif`;

  /* ---------- helpers ---------- */

  const $ = (sel) => document.querySelector(sel);
  const pad2 = (n) => String(n).padStart(2, '0');
  const tidy = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const norm = (s) => tidy(s).toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const fmtHM = (mins) => { const m = ((mins % 1440) + 1440) % 1440; return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60); };
  const fmtHMS = (secs) => pad2(Math.floor(secs / 3600)) + ':' + pad2(Math.floor(secs / 60) % 60) + ':' + pad2(secs % 60);
  const dateKey = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
  const fmtDate = (key) => { const [y, m, d] = key.split('-'); return `${d}-${m}-${y}`; };
  const todayKey = () => { const t = new Date(); return dateKey(t.getFullYear(), t.getMonth() + 1, t.getDate()); };
  const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

  function el(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'selected') n[k] = v;
      else n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : String(c));
    return n;
  }

  // Earliest whole minute at which the stay is at least 8 h 31 min.
  // In 09:21:59 -> 17:53 (17:52 would be 59 s short). In 09:22:00 -> 17:53.
  const leaveTime = (inSecs) => fmtHM(Math.ceil((inSecs + STAY_SECONDS) / 60));

  /* ---------- reading the IN report ---------- */

  // e.g.  Admitted 'FIRST LAST,  [EMPLOYEE PARTITION.]' (Card: 123) at '...' (IN) ...
  const ADMIT_RE = /Admitted\s+'(.*?)\s*\[([^\]]*)\]\s*'/i;

  // Card-holder field -> plain name.
  // "SP12345 (01/02), First Last" -> "First Last";  "FIRST  LAST," -> "FIRST LAST"
  function cleanName(raw) {
    return tidy(String(raw)
      .replace(/\bSP\d+\b/gi, ' ')
      .replace(/\(\s*\d+\s*\/\s*\d+\s*\)/g, ' ')
      .replace(/[,;]+/g, ' '));
  }

  // Excel date serial, Date or text -> { date: 'YYYY-MM-DD', secs: whole seconds after midnight }
  function toDateTime(v) {
    if (typeof v === 'number' && v > 20000 && v < 100000) {
      let days = Math.floor(v);
      let secs = Math.floor((v - days) * 86400 + 0.001); // drop milliseconds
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

    // The report has two times: at the turnstile ("Message Date/Time") and at
    // the server. They differ by a second or two; use the later one so the stay
    // is long enough whichever time the attendance system counts.
    let t = null;
    if (cols) {
      for (const i of [cols.msgTime, cols.serverTime]) {
        const x = i >= 0 ? toDateTime(row[i]) : null;
        if (x && (!t || (x.date === t.date && x.secs > t.secs))) t = t && x.date !== t.date ? t : x;
      }
    } else {
      for (const v of row) if ((t = toDateTime(v))) break;
    }
    if (!t) return null;

    const name = cleanName(m[1]);
    const key = norm(name);
    if (!key) return null;
    return { name, key, date: t.date, secs: t.secs };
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

  // Groups punch-ins by day, keeping each person's first one.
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
    return { fileName, byDate, dates, date };
  }

  /* ---------- page ---------- */

  const state = { report: null, fontOk: false };

  const people = () => (state.report ? [...state.report.byDate.get(state.report.date).values()].sort(byName) : []);

  function render() {
    const list = people();
    renderReportInfo(list);
    renderList(list);
    $('#dlJpg').disabled = !state.report;
    paintPanel($('#panel'), list.map((p) => ({ name: p.name, time: leaveTime(p.secs) })),
      state.report ? fmtDate(state.report.date) : '');
  }

  function renderReportInfo(list) {
    const box = $('#reportInfo');
    const r = state.report;
    box.replaceChildren();
    box.hidden = !r;
    if (!r) return;
    const dateNode = r.dates.length > 1
      ? el('select', { 'aria-label': 'Report date', onchange: (ev) => { r.date = ev.target.value; render(); } },
        r.dates.map((d) => el('option', { value: d, selected: d === r.date, text: `${fmtDate(d)} (${r.byDate.get(d).size})` })))
      : el('strong', { text: fmtDate(r.date) });
    box.append(
      el('span', { class: 'file', text: r.fileName }),
      el('span', {}, 'Date: ', dateNode, ' ',
        r.date === todayKey() ? el('span', { class: 'chip ok', text: 'today' }) : el('span', { class: 'chip warn', text: 'not today' })),
      el('span', {}, el('strong', { text: String(list.length) }), ' people punched in'),
    );
  }

  function renderList(list) {
    $('#listCard').hidden = !state.report;
    $('#listCount').textContent = `(${list.length})`;
    $('#listTable tbody').replaceChildren(...list.map((p) => el('tr', {},
      el('td', { text: p.name }),
      el('td', { class: 'num muted-cell', text: fmtHMS(p.secs) }),
      el('td', { class: 'num out', text: leaveTime(p.secs) }))));
  }

  /* ---------- the panel image ---------- */

  function paintPanel(canvas, rows, dateText) {
    const W = PANEL_W, H = PANEL_H;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    const font = (px) => `bold ${Math.max(6, Math.floor(px))}px ${FONT}`;
    const textW = (t) => ctx.measureText(t).width;

    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'middle';

    const padX = Math.round(W * 0.015);
    const padY = Math.round(H * 0.012);
    const lw = 3;

    // Heading, date on the right
    const headH = Math.round(H * 0.11);
    const headMid = padY + headH / 2;
    const df = headH * 0.36;
    ctx.font = font(df);
    const dw = dateText ? textW(dateText) : 0;
    let tf = headH * 0.58;
    ctx.font = font(tf);
    const maxTitleW = W - 2 * (padX * 2 + (dw ? dw + padX : 0));
    if (textW(TITLE) > maxTitleW) tf *= maxTitleW / textW(TITLE);
    ctx.fillStyle = COLORS.text;
    ctx.textAlign = 'center';
    ctx.font = font(tf);
    ctx.fillText(TITLE, W / 2, headMid);
    if (dateText) {
      ctx.textAlign = 'right';
      ctx.font = font(df);
      ctx.fillText(dateText, W - padX * 2, headMid);
    }

    const lineY = padY + headH;
    ctx.fillStyle = COLORS.line;
    ctx.fillRect(padX, lineY, W - 2 * padX, lw);
    const top = lineY + lw + Math.round(H * 0.008);
    const bottom = H - padY;

    if (!rows.length) {
      ctx.fillStyle = COLORS.text;
      ctx.textAlign = 'center';
      ctx.font = font(H * 0.05);
      ctx.fillText('Upload the IN report to fill in the names', W / 2, (top + bottom) / 2);
      return;
    }

    // More columns only when the list gets long
    const cols = rows.length <= 40 ? 2 : rows.length <= 66 ? 3 : 4;
    const perCol = Math.ceil(rows.length / cols);
    const colW = (W - 2 * padX) / cols;
    for (let c = 1; c < cols; c++) ctx.fillRect(Math.round(padX + c * colW - lw / 2), lineY, lw, bottom - lineY);

    const HEAD_ROWS = 1.1;
    const rowH = Math.min((bottom - top) / (perCol + HEAD_ROWS), H * 0.085);
    const inner = colW * 0.035;
    const avail = colW - 2 * inner;

    // Shrink the text until the longest name fits its column
    let f = rowH * 0.74;
    const measure = () => {
      ctx.font = font(f);
      const nameW = rows.reduce((m, r) => Math.max(m, textW(r.name)), textW('Name'));
      const timeW = Math.max(textW('00:00'), textW('Time'));
      const gap = f * 0.7;
      return { timeW, gap, need: nameW + gap + timeW };
    };
    let m = measure();
    for (let i = 0; i < 6 && m.need > avail; i++) { f *= (avail / m.need) * 0.99; m = measure(); }

    ctx.fillStyle = COLORS.text;
    ctx.font = font(f);
    const headY = top + (rowH * HEAD_ROWS) / 2;
    for (let c = 0; c < cols; c++) {
      const slice = rows.slice(c * perCol, (c + 1) * perCol);
      if (!slice.length) continue;
      const x0 = padX + c * colW;
      const nameX = x0 + inner;
      const timeRight = x0 + colW - inner;
      ctx.textAlign = 'center';
      ctx.fillText('Name', (nameX + timeRight - m.timeW - m.gap) / 2, headY);
      ctx.fillText('Time', timeRight - m.timeW / 2, headY);
      slice.forEach((r, i) => {
        const y = top + rowH * HEAD_ROWS + rowH * (i + 0.5);
        ctx.textAlign = 'left';
        ctx.fillText(r.name, nameX, y);
        ctx.textAlign = 'right';
        ctx.fillText(r.time, timeRight, y);
      });
    }
  }

  function downloadJpg() {
    if (!state.report) return;
    if (!state.fontOk && !confirm('The panel font did not load, so this image may look different from one made on another device. Download it anyway?')) return;
    $('#panel').toBlob((blob) => {
      if (!blob) { toast('Could not create the image.', 'error'); return; }
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: 'time.jpg' });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }, 'image/jpeg', 0.95);
  }

  /* ---------- wiring ---------- */

  let toastTimer = 0;
  function toast(msg, kind) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (kind === 'error' ? ' error' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, kind === 'error' ? 6000 : 3000);
  }

  async function handleFile(file) {
    if (!file) return;
    try {
      const swipes = parseWorkbook(await file.arrayBuffer());
      if (!swipes.length) throw new Error('no "Card Admitted" rows were found in it');
      state.report = buildReport(swipes, file.name);
      render();
    } catch (err) {
      console.error(err);
      toast(`Could not read ${file.name}: ${err.message}`, 'error');
    }
  }

  async function loadFont() {
    try {
      const face = new FontFace(FONT_FAMILY, `url("${FONT_URL}") format("woff2")`, { weight: '700' });
      await face.load();
      document.fonts.add(face);
      state.fontOk = true;
    } catch (err) {
      console.warn('Panel font did not load', err);
    }
  }

  async function start() {
    const drop = $('#drop');
    const fileInput = $('#fileInput');
    fileInput.addEventListener('change', () => { handleFile(fileInput.files[0]); fileInput.value = ''; });
    window.addEventListener('dragover', (ev) => { ev.preventDefault(); drop.classList.add('over'); });
    window.addEventListener('dragleave', (ev) => { if (!ev.relatedTarget) drop.classList.remove('over'); });
    window.addEventListener('drop', (ev) => {
      ev.preventDefault();
      drop.classList.remove('over');
      handleFile(ev.dataTransfer && ev.dataTransfer.files[0]);
    });
    $('#preview').addEventListener('click', (ev) => ev.currentTarget.classList.toggle('zoomed'));
    $('#dlJpg').addEventListener('click', downloadJpg);

    await loadFont();
    render();
    if (!state.fontOk) toast('The panel font did not load, so this image may look different from other devices. Reload the page to try again.', 'error');
  }

  start();
})();
