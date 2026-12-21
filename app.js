/* SubTrack — hash router + FileLink + localStorage */
const LS_KEY = 'subtrack_v3';
const LEGACY_KEY = 'subtrack_v2';
const VIEW_KEY = 'subtrack_view_mode';
const BASE_CURRENCIES = ['MYR', 'USD', 'EUR', 'GBP', 'SGD', 'JPY', 'INR', 'AUD'];
const CURRENCIES = ['USD', 'EUR', 'GBP', 'MYR', 'SGD', 'JPY', 'INR', 'AUD', 'CAD', 'CHF', 'CNY', 'KRW'];
const COLORS = ['#22d3ee', '#a78bfa', '#fb7185', '#34d399', '#fbbf24', '#60a5fa', '#f472b6', '#94a3b8'];
const PRESETS = [
  ['Netflix', 'Entertainment'],
  ['Spotify', 'Music'],
  ['YouTube Premium', 'Entertainment'],
  ['iCloud+', 'Cloud'],
  ['Internet', 'Utilities'],
  ['Gym', 'Health']
];
const PAGES = [
  ['dashboard', 'home', 'Command'],
  ['subscriptions', 'list', 'Subs'],
  ['calendar', 'cal', 'Calendar'],
  ['insights', 'chart', 'Insights'],
  ['settings', 'gear', 'Settings']
];
const LOCK_AFTER = 120000;
const TRASH_MAX = 25;
const ACTIVITY_MAX = 80;

let state = load();
let unlocked = false;
let lockTimer = 0;
let calMonth = null;
let calDay = null;
let chip = 'all';
let viewMode = (localStorage.getItem(VIEW_KEY) === 'list') ? 'list' : 'grid';
let simulated = new Set();
let formBaseline = '';
let appStarted = false;
let fileWriteFailing = false;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const icon = n => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;

function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function cloneState() {
  return JSON.parse(JSON.stringify(state));
}
function toast(msg, actionLabel, onAction) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  if (actionLabel) {
    const b = Object.assign(document.createElement('button'), { textContent: actionLabel });
    b.onclick = () => { t.classList.remove('show'); onAction?.(); };
    t.append(b);
  }
  ($$('dialog[open]').pop() || document.body).append(t);
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), actionLabel ? 6000 : 2400);
}
function fmt(amount, cur = state.base) {
  if (state.hide) return `${cur} ••••`;
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${cur} ${Number(amount).toFixed(2)}`;
  }
}

/* ---------- Persistence ---------- */
function emptyState() {
  return {
    version: 3, subs: [], trash: [], activity: [],
    rates: {}, ratesBase: '', ratesUpdatedAt: 0,
    base: 'MYR', budget: 0, budgetCur: 'MYR', hide: false,
    deleted: {}, settingsAt: 0
  };
}
function cleanSub(s) {
  if (!s || typeof s.name !== 'string' || !Number.isFinite(+s.amount) || !parseDate(s.startDate)) return null;
  return {
    id: /^[\w-]+$/.test(s.id) ? String(s.id) : uid(),
    name: s.name.slice(0, 120),
    amount: Math.max(0, +s.amount),
    currency: CURRENCIES.includes(s.currency) ? s.currency : 'MYR',
    cycle: ['daily', 'weekly', 'monthly', 'yearly'].includes(s.cycle) ? s.cycle : 'monthly',
    startDate: String(s.startDate).slice(0, 10),
    category: String(s.category || 'Other').slice(0, 80),
    notes: String(s.notes || '').slice(0, 2000),
    paused: s.paused === true,
    autopay: s.autopay === true,
    trackFrom: parseDate(s.trackFrom) ? String(s.trackFrom).slice(0, 10) : isoDate(startOfToday()),
    updatedAt: +s.updatedAt || 0,
    paidThrough: parseDate(s.paidThrough) ? String(s.paidThrough).slice(0, 10) : '',
    history: (Array.isArray(s.history) ? s.history : [])
      .filter(h => h && parseDate(h.due) && parseDate(h.on) && Number.isFinite(+h.amount))
      .map(h => ({
        due: String(h.due).slice(0, 10),
        on: String(h.on).slice(0, 10),
        amount: +h.amount,
        currency: CURRENCIES.includes(h.currency) ? h.currency : 'MYR'
      }))
  };
}
function normalize(s) {
  const out = { ...emptyState(), ...(s || {}) };
  out.version = 3;
  out.subs = (Array.isArray(out.subs) ? out.subs : []).map(cleanSub).filter(Boolean);
  out.trash = (Array.isArray(out.trash) ? out.trash : [])
    .map(t => {
      const sub = cleanSub(t?.sub || t);
      return sub ? { sub, deletedAt: +t?.deletedAt || Date.now() } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.deletedAt - a.deletedAt)
    .slice(0, TRASH_MAX);
  out.activity = (Array.isArray(out.activity) ? out.activity : [])
    .filter(a => a && typeof a.label === 'string' && Number.isFinite(+a.at))
    .map(a => ({
      id: /^[\w-]+$/.test(a.id) ? String(a.id) : uid(),
      type: String(a.type || 'info'),
      label: a.label.slice(0, 180),
      at: +a.at,
      subId: String(a.subId || '')
    }))
    .sort((a, b) => b.at - a.at)
    .slice(0, ACTIVITY_MAX);
  if (!BASE_CURRENCIES.includes(out.base)) out.base = 'MYR';
  if (!out.ratesBase && out.rates?.[out.base] === 1) out.ratesBase = out.base;
  out.rates = out.rates && typeof out.rates === 'object' ? out.rates : {};
  out.budget = Math.max(0, +out.budget || 0);
  if (!CURRENCIES.includes(out.budgetCur)) out.budgetCur = out.base;
  out.hide = out.hide === true;
  out.settingsAt = +out.settingsAt || 0;
  out.deleted = Object.fromEntries(
    Object.entries(out.deleted || {})
      .filter(([k, v]) => /^[\w-]+$/.test(k) && +v > 0)
      .map(([k, v]) => [k, +v])
  );
  return out;
}
function load() {
  try {
    const raw = localStorage.getItem(LS_KEY) || localStorage.getItem(LEGACY_KEY);
    return raw ? normalize(JSON.parse(raw)) : emptyState();
  } catch {
    return emptyState();
  }
}
function persist() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(state)); }
  catch { toast('Could not save — browser storage is full or blocked.'); }
}
function save() {
  persist();
  if (typeof FileLink !== 'undefined' && FileLink.linked) {
    FileLink.writeFile(state).then(() => { fileWriteFailing = false; }).catch(e => {
      console.error('FileLink write failed', e);
      if (!fileWriteFailing) {
        fileWriteFailing = true;
        toast('Could not write to linked JSON file.', 'Re-link', async () => {
          await FileLink.unlink();
          showFileGate();
        });
      }
    });
  }
  if (typeof Sync !== 'undefined') Sync.changed();
}
const touch = s => { s.updatedAt = Date.now(); };
function logActivity(type, label, subId = '') {
  state.activity = [{ id: uid(), type, label, at: Date.now(), subId }, ...state.activity].slice(0, ACTIVITY_MAX);
}
function applyChange(label, fn, { undo = true } = {}) {
  const before = undo ? cloneState() : null;
  fn();
  save();
  render();
  if (label) {
    toast(label, undo ? 'Undo' : null, undo ? () => {
      state = before;
      save();
      render();
    } : null);
  }
}

/* ---------- Currency ---------- */
async function fetchRates(force = false) {
  const usable = state.ratesBase === state.base && Object.keys(state.rates).length;
  if (usable && !force && Date.now() - state.ratesUpdatedAt < 86400000) return;
  const base = state.base;
  try {
    const r = await fetch(`https://open.er-api.com/v6/latest/${base}`, { signal: AbortSignal.timeout(6000) });
    const data = await r.json();
    if (data.result === 'success' && base === state.base) {
      Object.assign(state, { rates: data.rates, ratesBase: base, ratesUpdatedAt: Date.now() });
      save();
    }
  } catch (e) { console.warn('Exchange rate fetch failed; using cached rates.', e); }
}
function toBase(amount, cur) {
  if (cur === state.base) return amount;
  const rate = state.ratesBase === state.base && state.rates[cur];
  return rate ? amount / rate : null;
}
const monthlyEquivalent = (amount, cycle) =>
  ({ daily: amount * 365 / 12, weekly: amount * 52 / 12, monthly: amount, yearly: amount / 12 }[cycle] || 0);
const monthlyCost = s => monthlyEquivalent(toBase(s.amount, s.currency) ?? 0, s.cycle);
const money = s => {
  const v = toBase(s.amount, s.currency);
  return v === null ? 'No rate yet' : fmt(v);
};

/* ---------- Date Math ---------- */
function parseDate(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str || '');
  return m ? new Date(+m[1], m[2] - 1, +m[3]) : null;
}
function isoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
function occurrence(start, cycle, n) {
  const d = new Date(start);
  if (cycle === 'daily') d.setDate(d.getDate() + n);
  if (cycle === 'weekly') d.setDate(d.getDate() + 7 * n);
  if (cycle === 'monthly' || cycle === 'yearly') {
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + n * (cycle === 'yearly' ? 12 : 1));
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  }
  return d;
}
function daysUntil(date) { return Math.round((date - startOfToday()) / 86400000); }
const dueLabel = d => d < 0 ? `${-d} day${d === -1 ? '' : 's'} overdue` : d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : `in ${d} days`;
const shortDate = d => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const avatar = name => {
  const hue = [...name].reduce((h, c) => h + c.charCodeAt(0) * 7, 0) % 360;
  return `<span class="avatar" style="--h:${hue}" aria-hidden="true">${escapeHtml([...name][0]?.toUpperCase() || '?')}</span>`;
};

/* ---------- Model ---------- */
const active = () => state.subs.filter(s => !s.paused);
const byId = id => state.subs.find(s => s.id === id);

function nextDue(s) {
  const start = parseDate(s.startDate), paid = parseDate(s.paidThrough);
  const from = s.autopay || s.paused ? startOfToday() : parseDate(s.trackFrom);
  let n = 0, d = start;
  while (d < from || (paid && d <= paid)) d = occurrence(start, s.cycle, ++n);
  return d;
}
function occurrencesBetween(s, from, to) {
  const start = parseDate(s.startDate), out = [];
  for (let n = 0, d = start; d <= to; d = occurrence(start, s.cycle, ++n)) {
    if (d >= from) out.push(d);
  }
  return out;
}
const monthlyTotal = () => active().reduce((t, s) => t + monthlyCost(s), 0);
const budgetInBase = () => state.budget ? toBase(state.budget, state.budgetCur) : 0;
function categoryTotals() {
  const by = {};
  active().forEach(s => { by[s.category] = (by[s.category] || 0) + monthlyCost(s); });
  return Object.entries(by).sort((a, b) => b[1] - a[1]);
}
const paidToday = s => s.history.some(h => h.on === isoDate(new Date()));
const overdue = () => active().filter(s => daysUntil(nextDue(s)) < 0);

function payOne(s) {
  const due = isoDate(nextDue(s));
  s.paidThrough = due;
  s.history = [...s.history, { due, on: isoDate(new Date()), amount: s.amount, currency: s.currency }];
  touch(s);
}
function markPaid(id) {
  const s = byId(id);
  if (!s || s.paused) return;
  const next = nextDue(s);
  if (paidToday(s) && daysUntil(next) > 0 &&
      !confirm(`${s.name} was already marked paid today. Also mark ${shortDate(next)} as paid?`)) return;
  applyChange(`${s.name} marked paid`, () => {
    payOne(s);
    logActivity('payment', `${s.name} marked paid`, s.id);
  });
}
function payAllDue() {
  const list = active().filter(s => daysUntil(nextDue(s)) <= 0);
  if (!list.length) return toast('Nothing is due right now.');
  if (!confirm(`Mark all payments due up to today as paid (${list.length} subscription${list.length === 1 ? '' : 's'})?`)) return;
  applyChange('All due payments marked paid', () => {
    list.forEach(s => { while (daysUntil(nextDue(s)) <= 0) payOne(s); });
    logActivity('payment', `${list.length} payment${list.length === 1 ? '' : 's'} marked paid`);
  });
}
function unpay(id) {
  const s = byId(id);
  if (!s?.history.length) return;
  applyChange('Last payment unmarked', () => {
    s.history = s.history.slice(0, -1);
    s.paidThrough = s.history.at(-1)?.due || '';
    touch(s);
    logActivity('payment', `${s.name} payment unmarked`, s.id);
  });
}
function deleteSub(id) {
  const i = state.subs.findIndex(s => s.id === id);
  if (i < 0) return;
  const removed = state.subs[i];
  if ($('#sheet').open) $('#sheet').close();
  applyChange(`${removed.name} moved to trash`, () => {
    const removedCopy = JSON.parse(JSON.stringify(removed));
    state.subs.splice(i, 1);
    state.deleted[id] = Date.now();
    state.trash = [{ sub: removedCopy, deletedAt: Date.now() }, ...state.trash].slice(0, TRASH_MAX);
    logActivity('delete', `${removed.name} moved to trash`, id);
  });
}
function restoreTrash(id) {
  const entry = state.trash.find(t => t.sub.id === id);
  if (!entry) return;
  if (byId(id)) return toast('A subscription with this ID already exists.');
  applyChange(`${entry.sub.name} restored`, () => {
    state.trash = state.trash.filter(t => t !== entry);
    delete state.deleted[id];
    const sub = cleanSub({ ...entry.sub, updatedAt: Date.now() + 1 });
    if (sub) state.subs.push(sub);
    logActivity('restore', `${entry.sub.name} restored`, id);
  });
}

/* ---------- Safe Edit Mode ---------- */
function isFormDirty() {
  const dlg = $('#subDialog');
  if (!dlg?.open) return false;
  return serializeForm($('#subForm')) !== formBaseline;
}
function setLock(open) {
  if (!open && isFormDirty()) {
    toast('Unsaved changes — save or cancel the form first.');
    if (unlocked) lockTimer = setTimeout(() => setLock(false), LOCK_AFTER);
    return false;
  }
  unlocked = open;
  clearTimeout(lockTimer);
  if (open) {
    lockTimer = setTimeout(() => {
      if (setLock(false)) toast('Editing auto-locked.');
    }, LOCK_AFTER);
  }
  if (!open && $('#subDialog').open) closeSubDialog(true);
  paintLock();
  render();
  return true;
}
function paintLock() {
  const b = $('#lockBtn');
  if (b) {
    b.innerHTML = `${icon(unlocked ? 'unlock' : 'lock')}<span>${unlocked ? 'Editing on' : 'Unlock edit'}</span>`;
    b.setAttribute('aria-pressed', unlocked);
  }
  document.body.classList.toggle('unlocked', unlocked);
  const pill = $('#lockPill');
  if (pill) {
    pill.textContent = unlocked ? 'Editing enabled' : 'Read-only';
    pill.className = 'pill ' + (unlocked ? 'unlocked' : 'locked');
  }
  const st = $('#sideEditTitle');
  if (st) st.textContent = unlocked ? 'Editing enabled' : 'Read-only';
  const se = $('#sideEditText');
  if (se) se.textContent = unlocked ? 'Auto-locks after 2 min' : 'Unlock to make changes';
  const sb = $('#settingsLockBtn');
  if (sb) sb.textContent = unlocked ? 'Lock editing now' : 'Unlock editing';
}
function requireUnlock(label = 'make changes') {
  if (unlocked) return true;
  toast(`Read-only mode. Unlock to ${label}.`, 'Unlock', () => setLock(true));
  return false;
}
function withUnlock(label, fn) {
  if (unlocked) return fn();
  toast(`Read-only mode. Unlock to ${label}.`, 'Unlock', () => {
    if (setLock(true)) fn();
  });
}

['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, e => {
  if (unlocked && !e.target.closest('#lockBtn')) {
    clearTimeout(lockTimer);
    lockTimer = setTimeout(() => {
      if (setLock(false)) toast('Editing auto-locked.');
    }, LOCK_AFTER);
  }
}, true));
document.addEventListener('visibilitychange', () => {
  if (document.hidden && unlocked) setLock(false);
});
window.addEventListener('beforeunload', e => {
  if (isFormDirty()) { e.preventDefault(); e.returnValue = ''; }
});

/* ---------- SVG Charts ---------- */
function renderDonutSVG(entries, total) {
  const size = 170, r = 60, cx = 85, cy = 85, circ = 2 * Math.PI * r;
  let offset = 0;
  const segments = entries.map(([k, v], i) => {
    const frac = total > 0 ? v / total : 0;
    const len = frac * circ;
    const seg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${COLORS[i % COLORS.length]}" stroke-width="20" stroke-dasharray="${len} ${circ}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})"><title>${escapeHtml(k)}: ${fmt(v)}</title></circle>`;
    offset += len;
    return seg;
  }).join('');
  return `
    <div class="donut-wrap">
      <svg class="donut-svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="Category spend breakdown">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--soft)" stroke-width="20"/>
        ${segments}
        <text x="${cx}" y="${cy - 4}" text-anchor="middle" fill="var(--muted)" font-size="11">Monthly</text>
        <text x="${cx}" y="${cy + 14}" text-anchor="middle" fill="var(--text)" font-size="13" font-weight="800">${escapeHtml(state.hide ? '••••' : fmt(total))}</text>
      </svg>
      <ul class="donut-legend">
        ${entries.map(([k, v], i) => `<li>
          <span class="donut-swatch" style="background:${COLORS[i % COLORS.length]}"></span>
          <span>${escapeHtml(k)}</span>
          <span class="val">${fmt(v)} <small class="muted">${total ? Math.round(v / total * 100) : 0}%</small></span>
        </li>`).join('')}
      </ul>
    </div>`;
}

function renderTrendSVG(trend) {
  const max = Math.max(1, ...trend.map(t => t.value));
  const w = 420, h = 175, padB = 28, padT = 18, barW = 36;
  const step = (w - 40) / trend.length;
  const bars = trend.map((t, i) => {
    const x = 20 + i * step + (step - barW) / 2;
    const bh = Math.max(4, ((h - padB - padT) * t.value) / max);
    const y = h - padB - bh;
    return `
      <rect x="${x}" y="${y}" width="${barW}" height="${bh}" rx="8" fill="${COLORS[i % COLORS.length]}" opacity="0.9">
        <title>${t.label}: ${fmt(t.value)}</title>
      </rect>
      <text x="${x + barW / 2}" y="${h - 8}" text-anchor="middle" fill="var(--muted)" font-size="11">${t.label}</text>`;
  }).join('');
  return `<svg class="trend-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="6-month payment trend">${bars}</svg>`;
}

/* ---------- Router ---------- */
function currentRoute() {
  const h = location.hash.replace('#/', '');
  return PAGES.some(p => p[0] === h) ? h : 'dashboard';
}
function render() {
  const route = currentRoute();
  const titles = {
    dashboard: 'Command centre',
    subscriptions: 'Subscriptions',
    calendar: 'Calendar',
    insights: 'Insights',
    settings: 'Settings'
  };
  document.title = `${titles[route]} — SubTrack`;
  $('#pageTitle').textContent = titles[route];
  const missing = active().filter(s => toBase(s.amount, s.currency) === null).length;
  const baseText = missing
    ? `${missing} subscription${missing === 1 ? '' : 's'} excluded from totals: exchange rate unavailable`
    : new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  $('#pageSub').textContent = unlocked ? `${baseText} · Editing enabled` : baseText;
  PAGES.forEach(([r]) => { const page = $(`#page-${r}`); if (page) page.hidden = r !== route; });
  $$('[data-nav] a').forEach(a => {
    const on = a.dataset.route === route;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  document.body.dataset.route = route;
  const privacy = $('#privacyBtn');
  if (privacy) privacy.classList.toggle('on', state.hide);
  const late = overdue().length;
  $$('[data-nav] a[data-route="subscriptions"]').forEach(a => { a.dataset.badge = late || ''; });
  paintSync();
  ({
    dashboard: renderDashboard,
    subscriptions: renderSubscriptions,
    calendar: renderCalendar,
    insights: renderInsights,
    settings: renderSettings
  })[route]();
  if ($('#sheet').open) refreshSheet($('#sheet').dataset.id);
}

/* ---------- Command Centre ---------- */
const payButton = (s, cls = 'btn mini pay') =>
  `<button class="${cls}" data-action="pay" data-id="${s.id}" aria-label="Mark ${escapeHtml(s.name)} paid">✓ Paid</button>`;

function dueRow(s, date) {
  const d = daysUntil(date);
  return `<li class="due-row" data-swipe="${s.id}">
    <button class="row-btn" data-action="view" data-id="${s.id}">
      ${avatar(s.name)}
      <span class="grow">
        <strong>${escapeHtml(s.name)}</strong>
        <span class="muted">${shortDate(date)} · <span class="${d <= 3 ? 'due' : ''}">${dueLabel(d)}</span></span>
      </span>
      <strong class="end">${money(s)}</strong>
    </button>
    ${payButton(s)}
  </li>`;
}

function renderDashboard() {
  const page = $('#page-dashboard');
  const monthly = monthlyTotal(), budget = budgetInBase();
  const today = startOfToday(), limit = addDays(today, 30);
  let due = 0;
  const upcoming = [];
  active().forEach(s => {
    const next = nextDue(s);
    if (next > limit) return;
    upcoming.push([s, next]);
    due += occurrencesBetween(s, next, limit).length * (toBase(s.amount, s.currency) ?? 0);
  });
  upcoming.sort((a, b) => a[1] - b[1]);
  const month = isoDate(today).slice(0, 7);
  const paid = state.subs.flatMap(s => s.history).filter(h => h.on.startsWith(month))
    .reduce((t, h) => t + (toBase(h.amount, h.currency) ?? 0), 0);
  const pct = budget ? (monthly / budget) * 100 : 0;
  const dueNow = upcoming.filter(([, d]) => daysUntil(d) <= 0).length;
  const late = upcoming.filter(([, d]) => daysUntil(d) < 0).length;
  const cats = categoryTotals().slice(0, 4);
  const maxCat = cats[0]?.[1] || 1;
  const acts = state.activity.slice(0, 6);
  const tile = (action, ic, label) =>
    `<button class="tile" data-action="${action}">${icon(ic)}<span>${label}</span></button>`;

  page.innerHTML = `
    ${dueNow ? `<div class="card alert">
      <span><strong>${dueNow} payment${dueNow === 1 ? '' : 's'} due ${late ? `(${late} overdue)` : 'today'}</strong><br>
      <span class="muted">Tap ✓ Paid or swipe a row right on touch devices. Payments can be undone.</span></span>
      <button class="btn primary" data-action="payall">Pay all due</button>
    </div>` : ''}

    <div class="hero-grid">
      <div class="card hero">
        <div>
          <span class="muted">Monthly spend</span>
          <div class="big-num">${fmt(monthly)}</div>
          <span class="muted">${fmt(monthly * 12)}/year · ${fmt(monthly / 30.4375)}/day · ${active().length} active</span>
        </div>
        <a class="gauge ${pct > 100 ? 'over' : ''}" href="#/settings" style="--p:${Math.min(pct, 100)}" aria-label="Budget health">
          <span><strong>${budget ? Math.round(pct) + '%' : 'Set'}</strong><small>${budget ? 'of budget' : 'budget'}</small></span>
        </a>
      </div>

      <div class="card kpi-card">
        <div class="kpi"><span class="muted">Due · next 30 days</span><strong>${fmt(due)}</strong></div>
        <div class="kpi"><span class="muted">Paid this month</span><strong class="ok-txt">${fmt(paid)}</strong></div>
        <div class="kpi"><span class="muted">Active plans</span><strong>${active().length}</strong></div>
        <div class="kpi"><span class="muted">Overdue</span><strong class="${late ? 'due' : ''}">${late}</strong></div>
      </div>
    </div>

    <div class="tiles">
      ${tile('add', 'plus', 'Add')}
      ${tile('search', 'search', 'Search')}
      ${tile('ics', 'bell', 'Reminders')}
      ${tile('privacy', 'eye', state.hide ? 'Show' : 'Hide')}
      ${tile('csv', 'down', 'CSV')}
      ${tile('backup', 'shield', 'Backup')}
    </div>

    <div class="dash-grid">
      <div class="card">
        <div class="card-head"><h2>Next up</h2><a class="link" href="#/calendar">Open calendar</a></div>
        ${upcoming.length
          ? `<ul class="rows">${upcoming.slice(0, 8).map(([s, d]) => dueRow(s, d)).join('')}</ul>`
          : `<div class="empty">${state.subs.length
              ? 'No payments due in the next 30 days.'
              : 'No subscriptions yet.<br><button class="btn primary" data-action="add">Add your first subscription</button>'}</div>`}
      </div>

      <div class="card">
        <div class="card-head"><h2>Budget health</h2><a class="link" href="#/settings">Edit budget</a></div>
        ${budget
          ? `<div class="big-num small">${Math.round(pct)}%</div>
             <div class="progress ${pct > 100 ? 'over' : ''}"><span style="width:${Math.min(pct, 100)}%"></span></div>
             <p class="muted">${pct > 100
               ? `${fmt(monthly - budget)} over your monthly budget.`
               : `${fmt(Math.max(0, budget - monthly))} remaining in your monthly budget.`}</p>`
          : `<p class="muted">Set a monthly budget to track spend health and overspend alerts.</p>
             <div class="row"><a class="btn ghost" href="#/settings">Set a budget</a></div>`}
      </div>
    </div>

    <div class="dash-grid">
      <div class="card">
        <div class="card-head"><h2>Top categories</h2><a class="link" href="#/insights">View insights</a></div>
        ${cats.length ? `<ul class="bars">${cats.map(([k, v], i) => `<li>
          <div class="bar-head"><span>${escapeHtml(k)}</span>
          <span>${fmt(v)} <span class="muted">${monthly ? Math.round(v / monthly * 100) : 0}%</span></span></div>
          <div class="track"><div style="width:${v / maxCat * 100}%;--c:${COLORS[i % COLORS.length]}"></div></div>
        </li>`).join('')}</ul>` : '<p class="muted">Add a subscription to see category spend.</p>'}
      </div>

      <div class="card">
        <h2>Recent activity</h2>
        ${acts.length ? `<ul class="feed">${acts.map(a => `<li>
          <span class="feed-dot ${escapeHtml(a.type)}"></span>
          <div><strong>${escapeHtml(a.label)}</strong><small>${new Date(a.at).toLocaleString()}</small></div>
        </li>`).join('')}</ul>` : '<p class="muted">Edits and payment updates will appear here.</p>'}
      </div>
    </div>`;
}

/* ---------- Subscriptions ---------- */
function renderSubscriptions() {
  const cats = [...new Set(state.subs.map(s => s.category))].sort();
  const filter = $('#filterCat');
  const cat = cats.includes(filter.value) ? filter.value : '';
  filter.innerHTML = `<option value="">All categories</option>` +
    cats.map(c => `<option ${c === cat ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('');

  $('#viewGridBtn')?.setAttribute('aria-pressed', viewMode === 'grid');
  $('#viewListBtn')?.setAttribute('aria-pressed', viewMode === 'list');

  const q = $('#search').value.trim().toLowerCase();
  const sort = $('#sortBy').value;
  const list = state.subs.filter(s => {
    const matchText = !q ||
      s.name.toLowerCase().includes(q) ||
      s.category.toLowerCase().includes(q) ||
      s.notes.toLowerCase().includes(q);
    return matchText && (!cat || s.category === cat);
  });

  if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === 'amount') list.sort((a, b) => monthlyCost(b) - monthlyCost(a));
  if (sort === 'amount_asc') list.sort((a, b) => monthlyCost(a) - monthlyCost(b));
  if (sort === 'updated') list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (sort === 'next') list.sort((a, b) => a.paused - b.paused || nextDue(a) - nextDue(b));

  const chips = [
    ['all', 'All'],
    ['overdue', 'Overdue'],
    ['week', 'Next 7 days'],
    ['autopay', 'Auto-debit'],
    ['paused', 'Paused']
  ];
  const match = {
    all: () => true,
    overdue: s => !s.paused && daysUntil(nextDue(s)) < 0,
    week: s => !s.paused && daysUntil(nextDue(s)) <= 7,
    autopay: s => !s.paused && s.autopay,
    paused: s => s.paused
  };
  const shown = list.filter(match[chip] || match.all);
  $('#chips').innerHTML = chips.map(([k, label]) =>
    `<button data-action="chip" data-id="${k}" aria-pressed="${chip === k}">${label} <span>${state.subs.filter(match[k]).length}</span></button>`).join('');

  const toolbar = $('#subsToolbar');
  if (toolbar) toolbar.hidden = $('#chips').hidden = !state.subs.length;

  const container = $('#subsList');
  if (!shown.length) {
    container.className = 'subs-grid';
    container.innerHTML = `<div class="card empty full">${state.subs.length
      ? 'No subscriptions match your filters.<br><button class="btn ghost" data-action="reset">Reset filters</button>'
      : 'No subscriptions yet.<br><button class="btn primary" data-action="add">Add your first subscription</button>'}</div>`;
    return;
  }

  if (viewMode === 'list') {
    container.className = 'card table-wrap';
    container.innerHTML = `<table class="subs-table">
      <thead>
        <tr>
          <th>Subscription</th><th>Category</th><th>Cycle</th>
          <th class="num">Monthly eq.</th><th>Next payment</th><th></th>
        </tr>
      </thead>
      <tbody>
        ${shown.map(s => {
          const next = nextDue(s), d = daysUntil(next);
          return `<tr>
            <td>
              <button class="row-btn" style="padding:0" data-action="view" data-id="${s.id}">
                <span class="name-cell">${avatar(s.name)}<strong>${escapeHtml(s.name)}</strong></span>
              </button>
            </td>
            <td><span class="pill cat">${escapeHtml(s.category)}</span></td>
            <td>${escapeHtml(s.cycle)}</td>
            <td class="num"><strong>${fmt(monthlyCost(s))}</strong></td>
            <td>${s.paused ? '<span class="muted">Paused</span>' : `<span class="${d <= 3 ? 'due' : ''}">${shortDate(next)} · ${dueLabel(d)}</span>`}</td>
            <td class="num">${s.paused ? '' : payButton(s)}</td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>`;
    return;
  }

  container.className = 'subs-grid';
  container.innerHTML = shown.map(s => {
    const next = nextDue(s), d = daysUntil(next);
    return `
      <article class="sub-card ${s.paused ? 'paused' : ''} ${!s.paused && d < 0 ? 'late' : ''}" ${s.paused ? '' : `data-swipe="${s.id}"`}>
        <button class="row-btn" data-action="view" data-id="${s.id}">
          ${avatar(s.name)}
          <span class="grow">
            <strong>${escapeHtml(s.name)}</strong>
            <span class="muted">${escapeHtml(s.category)}${s.autopay ? ' · Auto-debit' : ''}</span>
          </span>
          ${paidToday(s) ? '<span class="paid-tag">Paid ✓</span>' : ''}
        </button>

        <div class="stat">${money(s)} <span class="muted">/ ${{ daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[s.cycle]}</span></div>

        <div class="sub-meta">
          ${s.paused ? '<span>Paused</span>'
            : `<span>Next: ${shortDate(next)}</span><span class="${d <= 3 ? 'due' : ''}">${dueLabel(d)}</span>`}
        </div>

        ${s.paused ? '' : payButton(s, 'btn pay')}

        ${unlocked ? `
          <div class="quick-row">
            <label>Amount (${s.currency})
              <input type="number" min="0" step="0.01" inputmode="decimal" value="${state.hide ? '' : s.amount}" data-amount="${s.id}">
            </label>
          </div>
          <div class="actions wrap">
            <button class="btn ghost" data-action="edit" data-id="${s.id}">Edit</button>
            <button class="btn ghost" data-action="duplicate" data-id="${s.id}">Copy</button>
            <button class="btn ghost" data-action="pause" data-id="${s.id}">${s.paused ? 'Resume' : 'Pause'}</button>
            <button class="btn danger" data-action="delete" data-id="${s.id}">Delete</button>
          </div>` : `<div class="locked-note">Read-only · unlock editing to modify</div>`}
      </article>`;
  }).join('');
}

/* ---------- Calendar ---------- */
function renderCalendar() {
  const today = startOfToday();
  calMonth ||= new Date(today.getFullYear(), today.getMonth(), 1);
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  const last = new Date(y, m + 1, 0);
  const days = {};
  active().forEach(s => occurrencesBetween(s, calMonth, last).forEach(d => (days[d.getDate()] ||= []).push(s)));
  const isThisMonth = y === today.getFullYear() && m === today.getMonth();
  if (!calDay || calDay > last.getDate()) calDay = isThisMonth ? today.getDate() : 1;
  const total = Object.values(days).flat().reduce((t, s) => t + (toBase(s.amount, s.currency) ?? 0), 0);
  const blanks = (calMonth.getDay() + 6) % 7;

  let cells = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<span class="dow">${d}</span>`).join('') + '<span></span>'.repeat(blanks);
  for (let i = 1; i <= last.getDate(); i++) {
    const list = days[i] || [];
    cells += `<button class="day ${i === calDay ? 'sel' : ''} ${isThisMonth && i === today.getDate() ? 'today' : ''}"
      data-action="day" data-day="${i}" aria-label="${i}, ${list.length} payment${list.length === 1 ? '' : 's'}" aria-pressed="${i === calDay}">
      ${i}<span class="dots">${list.slice(0, 3).map(() => '<i></i>').join('')}</span></button>`;
  }

  const chosen = days[calDay] || [];
  const chosenSum = chosen.reduce((t, s) => t + (toBase(s.amount, s.currency) ?? 0), 0);
  $('#page-calendar').innerHTML = `
    <div class="card">
      <div class="cal-head">
        <button class="icon-btn" data-action="month" data-step="-1" aria-label="Previous month">‹</button>
        <div class="cal-head-mid">
          <h2>${calMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
          <span class="muted">${fmt(total)} scheduled this month</span>
        </div>
        <button class="btn ghost mini" data-action="caltoday">Today</button>
        <button class="icon-btn" data-action="month" data-step="1" aria-label="Next month">›</button>
      </div>
      <div class="cal">${cells}</div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>${shortDate(new Date(y, m, calDay))}</h2>
        ${chosen.length ? `<span class="muted">${fmt(chosenSum)} total</span>` : ''}
      </div>
      ${chosen.length ? `<ul class="rows">${chosen.map(s => `<li class="due-row">
        <button class="row-btn" data-action="view" data-id="${s.id}">
          ${avatar(s.name)}<strong class="grow">${escapeHtml(s.name)}</strong><strong class="end">${money(s)}</strong>
        </button>${payButton(s)}
      </li>`).join('')}</ul>` : '<p class="muted">No payments scheduled on this day.</p>'}
    </div>

    <button class="btn ghost" data-action="ics">${icon('bell')}Export calendar reminders (.ics)</button>`;
}

/* ---------- Insights & Savings Simulator ---------- */
function spendHistory() {
  const map = {};
  state.subs.forEach(s => s.history.forEach(h => {
    const k = h.on.slice(0, 7);
    map[k] = (map[k] || 0) + (toBase(h.amount, h.currency) ?? 0);
  }));
  const now = new Date();
  const keys = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    keys.push(isoDate(d).slice(0, 7));
  }
  return keys.map(k => {
    const d = parseDate(k + '-01');
    return { key: k, label: d ? d.toLocaleDateString(undefined, { month: 'short' }) : k, value: map[k] || 0 };
  });
}

function renderInsights() {
  const entries = categoryTotals();
  const total = monthlyTotal();
  const list = active().sort((a, b) => monthlyCost(b) - monthlyCost(a));
  const saved = list.filter(s => simulated.has(s.id)).reduce((t, s) => t + monthlyCost(s), 0);
  const trend = spendHistory();

  $('#page-insights').innerHTML = !list.length
    ? '<div class="card empty">No data yet.<br><button class="btn primary" data-action="add">Add a subscription</button></div>'
    : `
    <div class="dash-grid">
      <div class="card">
        <h2>Spend by category</h2>
        ${renderDonutSVG(entries, total)}
      </div>

      <div class="card">
        <h2>6-month payment trend</h2>
        ${renderTrendSVG(trend)}
        <p class="muted">Based on payments you have marked as paid.</p>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div>
          <h2>Savings simulator</h2>
          <p class="muted">Check plans you are considering cancelling. No actual data is changed.</p>
        </div>
        ${simulated.size ? `<button class="btn ghost mini" data-action="clearsim">Clear selection</button>` : ''}
      </div>
      <ul class="rows">${list.map(s => `<li><label class="check">
        <input type="checkbox" data-sim="${s.id}" ${simulated.has(s.id) ? 'checked' : ''}>
        <span class="grow">${escapeHtml(s.name)}</span>
        <span>${fmt(monthlyCost(s))}/mo</span>
      </label></li>`).join('')}</ul>
      <div class="result">
        <span>Monthly savings: <strong>${fmt(saved)}</strong></span>
        <span>Yearly savings: <strong>${fmt(saved * 12)}</strong></span>
      </div>
    </div>

    <div class="card">
      <h2>Highest monthly costs</h2>
      <ul class="rows">${list.slice(0, 8).map(s => `<li class="due-row">
        <button class="row-btn" data-action="view" data-id="${s.id}">
          ${avatar(s.name)}<span class="grow"><strong>${escapeHtml(s.name)}</strong>
          <span class="muted">${escapeHtml(s.category)}</span></span>
          <strong class="end">${fmt(monthlyCost(s))}<span class="muted">/mo</span></strong>
        </button>
      </li>`).join('')}</ul>
    </div>`;
}

/* ---------- Settings ---------- */
function renderSettings() {
  $('#baseCurrency').innerHTML = BASE_CURRENCIES.map(c => `<option ${c === state.base ? 'selected' : ''}>${c}</option>`).join('');
  $('#rateInfo').textContent = state.ratesBase === state.base && state.ratesUpdatedAt
    ? `Exchange rates updated ${new Date(state.ratesUpdatedAt).toLocaleString()}`
    : 'Exchange rates not loaded yet.';
  const input = $('#budgetInput'), b = budgetInBase();
  input.value = state.hide || !b ? '' : +b.toFixed(2);
  input.disabled = !unlocked;
  input.placeholder = unlocked ? `Amount in ${state.base}` : 'Unlock editing to change';
  $('#themeSelect').value = document.documentElement.dataset.theme || 'dark';
  renderDrive();
  renderTrash();
  renderFileInfo();
  $$('[data-locked]').forEach(el => el.classList.toggle('is-locked', !unlocked));
  paintLock();
}
function renderTrash() {
  const list = $('#trashList');
  if (!list) return;
  list.innerHTML = state.trash.length
    ? state.trash.map(t => `<li class="trash-row">
        ${avatar(t.sub.name)}
        <div class="grow"><strong>${escapeHtml(t.sub.name)}</strong>
        <span class="muted">${fmt(t.sub.amount, t.sub.currency)} · deleted ${new Date(t.deletedAt).toLocaleString()}</span></div>
        <button class="btn mini" data-action="restore" data-id="${t.sub.id}">Restore</button>
      </li>`).join('')
    : '<li class="empty">Trash is empty.</li>';
  const actions = $('#trashActions');
  if (actions) actions.hidden = !state.trash.length;
}
function renderFileInfo() {
  const el = $('#fileInfo');
  if (!el) return;
  if (typeof FileLink === 'undefined') {
    el.textContent = 'FileLink module is unavailable.';
  } else if (!FileLink.supported) {
    el.textContent = 'Your browser does not support linking local files. Data is saved in browser storage only.';
  } else if (FileLink.linked) {
    el.textContent = `Linked file: ${FileLink.name}` + (fileWriteFailing ? ' (WARNING: last write failed)' : '');
  } else {
    el.textContent = 'No local JSON file linked.';
  }
}

/* ---------- Detail Sheet ---------- */
function openSheet(id) {
  const dlg = $('#sheet');
  dlg.dataset.id = id;
  refreshSheet(id, true);
  if (!dlg.open && byId(id)) dlg.showModal();
}
function refreshSheet(id, force = false) {
  const dlg = $('#sheet'), s = byId(id);
  if (!force && (!dlg.open || dlg.dataset.id !== id)) return;
  if (!s) return dlg.close();

  $('#sheetBody').innerHTML = `
    <div class="sheet-top">
      ${avatar(s.name)}
      <div class="grow"><h2>${escapeHtml(s.name)}</h2>
      <span class="muted">${escapeHtml(s.category)}${s.paused ? ' · Paused' : ''}${s.autopay ? ' · Auto-debit' : ''}</span></div>
      <button class="icon-btn" data-action="close" aria-label="Close">${icon('x')}</button>
    </div>

    <div class="big-num small">${money(s)}</div>

    <dl>
      <dt>Billed</dt><dd>${fmt(s.amount, s.currency)} · ${s.cycle}</dd>
      <dt>Monthly equivalent</dt><dd>${fmt(monthlyCost(s))}</dd>
      <dt>Annual equivalent</dt><dd>${fmt(monthlyCost(s) * 12)}</dd>
      ${s.paused ? '' : `<dt>Next payment</dt>
        <dd class="${daysUntil(nextDue(s)) < 0 ? 'due' : ''}">${shortDate(nextDue(s))} (${dueLabel(daysUntil(nextDue(s)))})</dd>`}
      ${s.notes ? `<dt>Notes</dt><dd>${escapeHtml(s.notes)}</dd>` : ''}
    </dl>

    ${s.history.length ? `<div>
      <h3>Recent payment history</h3>
      <ul class="rows">${s.history.slice(-5).reverse().map(h =>
        `<li class="hist"><span>Due ${shortDate(parseDate(h.due))} · paid ${shortDate(parseDate(h.on))}</span>
        <span>${fmt(h.amount, h.currency)}</span></li>`).join('')}</ul>
      <button class="btn mini" data-action="unpay" data-id="${s.id}">Unmark last payment</button>
    </div>` : ''}

    <div class="actions">
      ${s.paused ? '' : `<button class="btn primary" data-action="pay" data-id="${s.id}">Mark paid</button>`}
      <button class="btn ghost" data-action="quickedit" data-id="${s.id}">Edit</button>
    </div>`;
}

/* ---------- Command Palette ---------- */
const COMMANDS = [
  ['Add subscription', 'add'],
  ['Pay all due now', 'payall'],
  ['Open command centre', 'dashboard'],
  ['Open subscriptions', 'subscriptions'],
  ['Open calendar', 'calendar'],
  ['Open insights', 'insights'],
  ['Open settings', 'settings'],
  ['Sync with Google Drive', 'sync'],
  ['Toggle edit mode lock', 'lock'],
  ['Toggle privacy mask', 'privacy'],
  ['Export calendar reminders (.ics)', 'ics'],
  ['Export CSV', 'csv'],
  ['Export JSON backup', 'backup']
];
function renderPalette() {
  const q = $('#paletteInput').value.trim().toLowerCase();
  const subs = state.subs.filter(s => s.name.toLowerCase().includes(q)).slice(0, 6).map(s =>
    `<li><button class="row-btn" data-action="view" data-id="${s.id}">
      ${avatar(s.name)}<span class="grow">${escapeHtml(s.name)}</span><span class="end">${money(s)}</span>
    </button></li>`);
  const cmds = COMMANDS.filter(c => c[0].toLowerCase().includes(q)).map(([label, a]) =>
    `<li><button class="row-btn" data-action="${a}">${icon('bolt')}<span class="grow">${label}</span></button></li>`);
  $('#paletteList').innerHTML = [...subs, ...cmds].join('') || '<li class="empty">No matching commands or subscriptions.</li>';
}
function openPalette() {
  if ($('dialog[open]')) return;
  $('#paletteInput').value = '';
  renderPalette();
  $('#palette').showModal();
  $('#paletteInput').focus();
}
$('#paletteInput').addEventListener('input', renderPalette);
$('#paletteInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); $('#paletteList button')?.click(); }
});
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openPalette();
  }
});

/* ---------- Exports ---------- */
function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportICS() {
  if (!active().length) return toast('Add a subscription first.');
  const esc = t => String(t).replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
  const ymd = d => isoDate(d).replace(/-/g, '');
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const events = active().map(s => {
    const start = parseDate(s.startDate), day = start.getDate();
    let rule = `FREQ=${s.cycle.toUpperCase()}`;
    if (day > 28 && (s.cycle === 'monthly' || (s.cycle === 'yearly' && start.getMonth() === 1))) {
      if (s.cycle === 'yearly') rule += ';BYMONTH=2';
      rule += `;BYMONTHDAY=${Array.from({ length: day - 27 }, (_, i) => 28 + i).join(',')};BYSETPOS=-1`;
    }
    return [
      'BEGIN:VEVENT', `UID:${s.id}@subtrack`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ymd(nextDue(s))}`, `RRULE:${rule}`,
      `SUMMARY:${esc(s.name + ' payment (' + s.currency + ' ' + s.amount.toFixed(2) + ')')}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY',
      `DESCRIPTION:${esc(s.name)} due tomorrow`, 'TRIGGER:-P1D',
      'END:VALARM', 'END:VEVENT'
    ].join('\r\n');
  });
  download('subtrack-reminders.ics', 'text/calendar',
    ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SubTrack//EN', ...events, 'END:VCALENDAR', ''].join('\r\n'));
  toast('Calendar file downloaded. Open it to import reminders.');
}
function exportCSV() {
  const cell = v => `"${String(v).replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
  const rows = [
    ['Name', 'Amount', 'Currency', 'Cycle', 'Category', 'Next payment', 'Status', 'Auto-debit', 'Notes'],
    ...state.subs.map(s => [
      s.name, s.amount, s.currency, s.cycle, s.category,
      isoDate(nextDue(s)), s.paused ? 'Paused' : 'Active', s.autopay ? 'Yes' : 'No', s.notes
    ])
  ];
  download(`subtrack-${isoDate(new Date())}.csv`, 'text/csv',
    '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n'));
  toast('CSV exported.');
}
function exportBackup() {
  download(`subtrack-backup-${isoDate(new Date())}.json`, 'application/json', JSON.stringify(state, null, 2));
  toast('JSON backup exported.');
}
$('#importFile').addEventListener('change', e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!requireUnlock('import a backup')) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!Array.isArray(data.subs)) throw new Error('Invalid file');
      if (state.subs.length && !confirm(`Replace your ${state.subs.length} current subscriptions with this backup?`)) return;
      const next = normalize({ ...state, ...data }), now = Date.now();
      next.deleted = { ...state.deleted, ...next.deleted };
      state.subs.forEach(s => { next.deleted[s.id] = now; });
      next.subs.forEach(s => { delete next.deleted[s.id]; s.updatedAt = now; });
      next.settingsAt = now;
      applyChange('Backup imported', () => { state = next; });
      fetchRates().then(render);
    } catch {
      toast('Import failed — invalid backup file.');
    }
  };
  reader.readAsText(file);
});

/* ---------- Add / Edit Dialog ---------- */
function serializeForm(form) {
  const f = form.elements;
  return JSON.stringify({
    id: f.id.value, name: f.name.value, amount: f.amount.value,
    currency: f.currency.value, cycle: f.cycle.value, startDate: f.startDate.value,
    category: f.category.value, notes: f.notes.value, autopay: f.autopay.checked
  });
}
function updateFormPreview() {
  const box = $('#formPreview');
  const f = $('#subForm').elements;
  const amt = parseFloat(f.amount.value);
  if (!box || !Number.isFinite(amt) || amt <= 0) {
    if (box) box.hidden = true;
    return;
  }
  const eq = monthlyEquivalent(amt, f.cycle.value);
  box.hidden = false;
  box.innerHTML = `<span>Monthly eq.: <strong>${fmt(eq, f.currency.value)}</strong></span><span>Yearly eq.: <strong>${fmt(eq * 12, f.currency.value)}</strong></span>`;
}
function onFormChange() {
  const form = $('#subForm');
  if (!$('#subDialog').open) return;
  const f = form.elements;
  const dirty = serializeForm(form) !== formBaseline;
  const ok = !!f.name.value.trim() && f.amount.value !== '' && !!f.startDate.value;
  $('#dirtyBadge').hidden = !dirty;
  $('#dialogSave').disabled = !dirty || !ok;
  updateFormPreview();
}
function openDialog(sub = null) {
  if (!unlocked) { requireUnlock('edit subscriptions'); return; }
  $$('#sheet, #palette').forEach(d => d.open && d.close());
  const form = $('#subForm'), f = form.elements;

  $('#dialogTitle').textContent = sub ? 'Edit subscription' : 'Add subscription';
  $('#dialogHint').textContent = sub
    ? 'Review your changes before saving.'
    : 'Add a new recurring subscription.';

  $('#dialogCurrency').innerHTML = CURRENCIES.map(c => `<option>${c}</option>`).join('');
  f.id.value = sub?.id || '';
  f.name.value = sub?.name || '';
  f.amount.value = sub?.amount ?? '';
  f.currency.value = sub?.currency || state.base;
  f.cycle.value = sub?.cycle || 'monthly';
  f.startDate.value = isoDate(sub ? nextDue(sub) : new Date());
  f.startDate.dataset.shown = f.startDate.value;
  f.category.value = sub?.category || '';
  f.notes.value = sub?.notes || '';
  f.autopay.checked = !!sub?.autopay;

  $('#dialogDelete').hidden = !sub;
  $('#catList').innerHTML = [...new Set(['Entertainment', 'Music', 'Tools', 'Cloud', 'Utilities', 'Health', ...state.subs.map(s => s.category)])]
    .map(c => `<option value="${escapeHtml(c)}"></option>`).join('');
  $('#presets').hidden = !!sub;
  $('#presets').innerHTML = PRESETS.map(([n], i) => `<button type="button" data-preset="${i}">${n}</button>`).join('');

  $('#dirtyBadge').hidden = true;
  $('#dialogSave').disabled = true;
  updateFormPreview();
  formBaseline = serializeForm(form);
  $('#subDialog').showModal();
  if (matchMedia('(pointer: fine)').matches) f.name.focus();
}
function closeSubDialog(force = false) {
  const dlg = $('#subDialog');
  if (!dlg?.open) return true;
  if (!force && isFormDirty() && !confirm('Discard unsaved changes?')) return false;
  dlg.close();
  return true;
}
$('#presets').addEventListener('click', e => {
  const b = e.target.closest('[data-preset]');
  if (!b) return;
  const f = $('#subForm').elements;
  [f.name.value, f.category.value] = PRESETS[b.dataset.preset];
  f.amount.focus();
  onFormChange();
});
$('#subForm').addEventListener('input', onFormChange);
$('#subForm').addEventListener('change', onFormChange);
$('#subDialog').addEventListener('cancel', e => { e.preventDefault(); closeSubDialog(); });
$('#subDialog').addEventListener('close', () => {
  formBaseline = '';
  $('#dirtyBadge').hidden = true;
  $('#dialogSave').disabled = true;
});
$('#subForm').addEventListener('submit', e => {
  e.preventDefault();
  if (!unlocked) { toast('Unlock editing to save.', 'Unlock', () => setLock(true)); return; }
  const form = e.target, f = form.elements;
  const old = byId(f.id.value);
  if (f.id.value && !old) return;

  const name = f.name.value.trim();
  const amount = parseFloat(f.amount.value);
  if (!name) { f.name.focus(); f.name.reportValidity(); return; }
  if (!Number.isFinite(amount) || amount < 0) { f.amount.focus(); f.amount.reportValidity(); return; }
  if (!parseDate(f.startDate.value)) { f.startDate.focus(); f.startDate.reportValidity(); return; }
  if (old && !isFormDirty()) { toast('No changes to save.'); return; }

  const moved = !old || f.startDate.value !== f.startDate.dataset.shown || f.cycle.value !== old.cycle;
  const data = cleanSub({
    ...(old || {}),
    id: old?.id || uid(),
    name, amount,
    currency: f.currency.value,
    cycle: f.cycle.value,
    startDate: moved ? f.startDate.value : old.startDate,
    paidThrough: moved ? '' : old.paidThrough,
    category: f.category.value.trim() || 'Other',
    notes: f.notes.value.trim(),
    autopay: f.autopay.checked,
    updatedAt: Date.now(),
    trackFrom: moved || (old?.autopay && !f.autopay.checked) ? isoDate(startOfToday()) : old?.trackFrom
  });
  if (!data) return;

  formBaseline = serializeForm(form);
  $('#subDialog').close();
  applyChange(old ? `Updated ${name}` : `Added ${name}`, () => {
    if (old) {
      const i = state.subs.indexOf(old);
      if (i >= 0) state.subs[i] = data; else state.subs.push(data);
    } else {
      state.subs.push(data);
    }
    logActivity(old ? 'edit' : 'add', old ? `${name} updated` : `${name} added`, data.id);
  });
});

/* ---------- FileLink Gate ---------- */
function showFileGate() {
  const dlg = $('#fileGate');
  if (!dlg) return;
  const hint = $('#fileGateHint');
  const actions = $('#fileGateActions');
  const resumeBtn = $('#fileResumeBtn');
  const fallbackBtn = $('#fileFallbackBtn');
  const closeBtn = $('#fileGateClose');

  if (!FileLink.supported) {
    hint.textContent = 'This browser does not support the File System Access API. Use Chrome or Edge to link a local JSON file.';
    actions.hidden = true;
    resumeBtn.hidden = true;
    fallbackBtn.hidden = false;
  } else {
    actions.hidden = false;
    fallbackBtn.hidden = true;
    if (FileLink.linked && fileWriteFailing) {
      hint.textContent = 'Writing to the linked file failed. Re-link it or create a new file.';
      resumeBtn.hidden = true;
    } else if (FileLink.hasPendingResume) {
      hint.textContent = `Previously linked file: ${FileLink.pendingName}`;
      resumeBtn.hidden = false;
      resumeBtn.textContent = `Resume ${FileLink.pendingName}`;
    } else {
      hint.textContent = 'Choose a JSON file on your device. Every change will be saved directly to it.';
      resumeBtn.hidden = true;
    }
  }
  if (closeBtn) closeBtn.hidden = !FileLink.linked;
  if (!dlg.open) dlg.showModal();
}

async function loadFromFile() {
  try {
    const data = await FileLink.readFile();
    if (data && Array.isArray(data.subs)) { state = normalize(data); return; }
    if (data && !confirm('This file is not a valid SubTrack data file. Overwrite it with your current data?')) {
      await FileLink.unlink();
      showFileGate();
      return;
    }
  } catch (e) { console.warn('Could not read linked file:', e); }
  try { await FileLink.writeFile(state); } catch (e) { console.warn(e); }
}

async function handleFilePicked(mode = 'existing') {
  if (mode === 'new') {
    try { await FileLink.writeFile(state); fileWriteFailing = false; }
    catch (e) { toast(e.message); }
    $('#fileGate').close();
    if (!appStarted) await startApp();
    else { persist(); render(); if (typeof Sync !== 'undefined') Sync.changed(); }
    return;
  }
  let loaded = false;
  try {
    const data = await FileLink.readFile();
    if (data && Array.isArray(data.subs)) {
      if (data.subs.length > 0 && state.subs.length > 0 &&
          !confirm(`This file contains ${data.subs.length} subscriptions. Load it into SubTrack?`)) {
        await FileLink.unlink();
        return;
      }
      state = normalize(data);
      loaded = true;
    } else if (data && !confirm('This file is not a valid SubTrack data file. Overwrite it with your current data?')) {
      await FileLink.unlink();
      return;
    }
  } catch (e) { console.warn(e); }
  try { await FileLink.writeFile(state); fileWriteFailing = false; }
  catch (e) { toast(e.message); }
  $('#fileGate').close();
  if (!appStarted) await startApp();
  else {
    persist();
    if (loaded) logActivity('settings', 'Data loaded from local JSON file');
    render();
    if (typeof Sync !== 'undefined') Sync.changed();
  }
}

async function fileActionNew() {
  try { await FileLink.pickNew(); await handleFilePicked('new'); }
  catch (e) { if (e.name !== 'AbortError') toast(e.message); }
}
async function fileActionExisting() {
  try { await FileLink.pickExisting(); await handleFilePicked('existing'); }
  catch (e) { if (e.name !== 'AbortError') toast(e.message); }
}
async function fileActionResume() {
  const ok = await FileLink.resumeWithGesture();
  if (!ok) { toast('Could not resume file access. Please select the file again.'); showFileGate(); return; }
  await loadFromFile();
  if (!FileLink.linked) return;
  $('#fileGate').close();
  await startApp();
}
async function fileActionFallback() {
  state = load();
  $('#fileGate').close();
  await startApp();
  toast('Running in browser storage mode. Export backups regularly.');
}

/* ---------- Actions ---------- */
const actions = {
  add: () => withUnlock('add a subscription', () => openDialog()),
  view: id => { if ($('#palette').open) $('#palette').close(); openSheet(id); },
  close: () => $('#sheet').close(),
  pay: id => markPaid(id),
  payall: () => { if ($('#palette').open) $('#palette').close(); payAllDue(); },
  unpay: id => unpay(id),
  lock: () => {
    if ($('#palette').open) $('#palette').close();
    const ok = setLock(!unlocked);
    if (ok) toast(unlocked ? 'Editing unlocked (auto-locks after 2 minutes).' : 'Editing locked.');
  },
  edit: id => withUnlock('edit a subscription', () => { const s = byId(id); if (s) openDialog(s); }),
  quickedit: id => withUnlock('edit a subscription', () => { const s = byId(id); if (s) openDialog(s); }),
  chip: id => { chip = id; render(); },
  viewmode: id => {
    viewMode = id === 'list' ? 'list' : 'grid';
    try { localStorage.setItem(VIEW_KEY, viewMode); } catch {}
    renderSubscriptions();
  },
  clearsim: () => { simulated.clear(); renderInsights(); },
  caltoday: () => {
    const t = startOfToday();
    calMonth = new Date(t.getFullYear(), t.getMonth(), 1);
    calDay = t.getDate();
    renderCalendar();
  },
  duplicate: id => withUnlock('copy a subscription', () => {
    const s = byId(id);
    if (!s) return;
    openDialog();
    const f = $('#subForm').elements;
    f.name.value = `${s.name} (copy)`;
    f.amount.value = s.amount;
    f.currency.value = s.currency;
    f.cycle.value = s.cycle;
    f.category.value = s.category;
    f.startDate.value = isoDate(nextDue(s));
    f.notes.value = s.notes;
    f.autopay.checked = s.autopay;
    onFormChange();
    f.amount.focus();
  }),
  remove: () => {
    const id = $('#subForm').elements.id.value;
    const s = byId(id);
    if (!s || !confirm(`Move "${s.name}" to trash?`)) return;
    closeSubDialog(true);
    deleteSub(id);
  },
  pause: id => withUnlock('pause or resume a subscription', () => {
    const s = byId(id);
    if (!s) return;
    applyChange(s.paused ? `${s.name} resumed` : `${s.name} paused`, () => {
      s.paused = !s.paused;
      if (!s.paused) s.trackFrom = isoDate(startOfToday());
      touch(s);
      logActivity('edit', `${s.name} ${s.paused ? 'paused' : 'resumed'}`, s.id);
    });
  }),
  delete: id => withUnlock('delete a subscription', () => {
    const s = byId(id);
    if (!s || !confirm(`Move "${s.name}" to trash? You can restore it later from Settings.`)) return;
    deleteSub(id);
  }),
  restore: id => withUnlock('restore a subscription', () => restoreTrash(id)),
  emptytrash: () => withUnlock('empty trash', () => {
    if (!state.trash.length || !confirm('Permanently delete everything in Trash?')) return;
    applyChange('Trash emptied', () => {
      state.trash = [];
      logActivity('trash', 'Trash emptied');
    });
  }),
  sync: () => {
    if ($('#palette').open) $('#palette').close();
    if (!Sync.connected()) location.hash = '#/settings';
    else if (Sync.status === 'signin') Sync.signIn();
    else Sync.run();
  },
  drivesave: () => withUnlock('save Google client ID', () => {
    const id = $('#clientId').value.trim();
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) return toast('Please enter a valid Google OAuth client ID.');
    Sync.configure(id);
    render();
  }),
  disconnect: () => withUnlock('disconnect Drive', () => {
    Sync.disconnect();
    render();
    toast('Disconnected from Drive. Your cloud copy is kept.');
  }),
  privacy: () => {
    if ($('#palette').open) $('#palette').close();
    state.hide = !state.hide;
    save();
    render();
  },
  search: () => openPalette(),
  settings: () => { if ($('#palette').open) $('#palette').close(); location.hash = '#/settings'; },
  dashboard: () => { if ($('#palette').open) $('#palette').close(); location.hash = '#/dashboard'; },
  subscriptions: () => { if ($('#palette').open) $('#palette').close(); location.hash = '#/subscriptions'; },
  calendar: () => { if ($('#palette').open) $('#palette').close(); location.hash = '#/calendar'; },
  insights: () => { if ($('#palette').open) $('#palette').close(); location.hash = '#/insights'; },
  reset: () => { chip = 'all'; $('#search').value = ''; $('#filterCat').value = ''; render(); },
  day: (_, b) => { calDay = +b.dataset.day; render(); },
  month: (_, b) => {
    calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + +b.dataset.step, 1);
    calDay = null;
    render();
  },
  ics: () => exportICS(),
  csv: () => exportCSV(),
  backup: () => exportBackup(),
  import: () => withUnlock('import a backup', () => $('#importFile').click()),
  clear: () => withUnlock('clear all data', () => {
    if (!confirm('Delete ALL subscriptions on this device? Google Drive sync will disconnect and keep its cloud copy.')) return;
    Sync.disconnect();
    applyChange('All data cleared', () => { state = emptyState(); });
  }),
  filepicknew: () => fileActionNew(),
  filepickexisting: () => fileActionExisting(),
  fileresume: () => fileActionResume(),
  filefallback: () => fileActionFallback(),
  fileclose: () => { if (FileLink.linked) $('#fileGate').close(); else toast('Link a file first.'); },
  fileChange: () => { $('#fileGate').close(); showFileGate(); },
  fileUnlink: () => withUnlock('unlink data file', async () => {
    if (!confirm('Unlink the local JSON file? The file remains on disk, but SubTrack will stop writing to it.')) return;
    await FileLink.unlink();
    showFileGate();
  })
};

document.addEventListener('click', e => {
  const btn = e.target.closest('[data-action]');
  if (btn) { actions[btn.dataset.action]?.(btn.dataset.id, btn); return; }
  const closer = e.target.closest('[data-close]');
  if (closer) {
    const dlg = closer.closest('dialog');
    if (dlg?.id === 'subDialog') closeSubDialog();
    else dlg?.close();
  }
});

document.addEventListener('change', e => {
  const simId = e.target.dataset?.sim;
  if (simId) {
    e.target.checked ? simulated.add(simId) : simulated.delete(simId);
    render();
    $(`[data-sim="${simId}"]`)?.focus();
    return;
  }
  const amountId = e.target.dataset?.amount;
  const s = byId(amountId);
  if (!s) return;
  if (!unlocked) {
    e.target.value = state.hide ? '' : s.amount;
    toast('Unlock editing to change amounts.', 'Unlock', () => setLock(true));
    return;
  }
  const value = parseFloat(e.target.value), old = s.amount;
  if (!(value >= 0)) { e.target.value = state.hide ? '' : old; return; }
  if (value === old) return;
  applyChange(`${s.name} amount updated`, () => {
    s.amount = value;
    touch(s);
    logActivity('edit', `${s.name} amount changed`, s.id);
  });
});

$$('dialog').forEach(d => d.addEventListener('click', e => {
  if (e.target !== d) return;
  if (d.id === 'subDialog') closeSubDialog();
  else if (d.id === 'fileGate') { if (FileLink.linked) d.close(); }
  else d.close();
}));

['search', 'sortBy', 'filterCat'].forEach(id => {
  const el = $(`#${id}`);
  if (el) el.addEventListener('input', renderSubscriptions);
});

$('#baseCurrency').addEventListener('change', async e => {
  if (!unlocked) {
    e.target.value = state.base;
    toast('Unlock editing to change the base currency.', 'Unlock', () => setLock(true));
    return;
  }
  state.base = e.target.value;
  state.settingsAt = Date.now();
  save();
  await fetchRates(true);
  render();
  toast(`Base currency set to ${state.base}.`);
});
$('#themeSelect').addEventListener('change', e => {
  document.documentElement.dataset.theme = e.target.value;
  try { localStorage.setItem('subtrack_theme', e.target.value); } catch {}
});
$('#budgetForm').addEventListener('submit', e => {
  e.preventDefault();
  if (!requireUnlock('save the budget')) return;
  const value = Math.max(0, +$('#budgetInput').value || 0);
  applyChange('Budget saved', () => {
    state.budget = value;
    state.budgetCur = state.base;
    state.settingsAt = Date.now();
    logActivity('settings', 'Monthly budget updated');
  });
});

/* ---------- Touch Swipe to Pay ---------- */
let swipe = null;
const endSwipe = () => {
  if (swipe) { swipe.el.style.transform = ''; swipe.el.classList.remove('ready'); swipe = null; }
};
document.addEventListener('pointerdown', e => {
  const el = e.target.closest('[data-swipe]');
  if (el && e.pointerType === 'touch' && !e.target.closest('input, .btn')) {
    swipe = { el, x: e.clientX, y: e.clientY, dx: 0 };
  }
});
document.addEventListener('pointermove', e => {
  if (!swipe) return;
  swipe.dx = e.clientX - swipe.x;
  if (Math.abs(e.clientY - swipe.y) > Math.abs(swipe.dx)) return;
  swipe.el.style.transform = `translateX(${Math.max(0, Math.min(swipe.dx, 120))}px)`;
  swipe.el.classList.toggle('ready', swipe.dx > 90);
});
document.addEventListener('pointerup', () => {
  if (!swipe) return;
  const { el, dx } = swipe;
  const ready = el.classList.contains('ready');
  endSwipe();
  if (dx > 10) {
    const stop = e => { e.stopPropagation(); e.preventDefault(); };
    document.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', stop, true), 50);
  }
  if (ready) markPaid(el.dataset.swipe);
});
document.addEventListener('pointercancel', endSwipe);

/* ---------- Google Drive UI ---------- */
function syncText() {
  const last = Sync.lastSync() ? `Last synced ${new Date(Sync.lastSync()).toLocaleString()}` : 'Not synced yet';
  return {
    ok: last, idle: last, syncing: 'Syncing…',
    signin: `Sign in to sync. ${last}`, error: Sync.error
  }[Sync.status] || last;
}
function paintSync() {
  const b = $('#syncBtn');
  if (!b) return;
  b.hidden = !Sync.connected();
  b.dataset.state = Sync.status;
  b.title = syncText();
  b.setAttribute('aria-label', `Google Drive sync: ${syncText()}`);
}
function renderDrive() {
  const on = Sync.connected();
  $('#driveSetup').hidden = on;
  $('#driveOn').hidden = !on;
  $('#driveStatus').textContent = on ? syncText() : 'Not connected.';
  $('#syncNow').textContent = Sync.status === 'signin' ? 'Sign in with Google' : 'Sync now';
}
window.onSyncStatus = () => {
  paintSync();
  if (currentRoute() === 'settings') renderDrive();
};
window.onSyncData = () => {
  if (isFormDirty()) { toast('Drive updated — finish or cancel your edit to reload.'); return; }
  fetchRates().then(render);
  render();
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (Sync.connected() && Sync.status !== 'signin') Sync.run();
  else render();
});
window.addEventListener('storage', e => {
  if (e.key === LS_KEY && !isFormDirty()) {
    state = load();
    render();
    if (typeof Sync !== 'undefined') Sync.changed();
  }
});

/* ---------- PWA Install ---------- */
let installEvent = null;
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function paintInstall() {
  const card = $('#installCard'), btn = $('#installBtn'), hint = $('#installHint');
  if (!card) return;
  card.hidden = installed();
  if (btn) btn.hidden = !installEvent;
  if (hint) hint.hidden = !!installEvent;
}
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; paintInstall(); });
window.addEventListener('appinstalled', () => {
  installEvent = null;
  if ($('#installCard')) $('#installCard').hidden = true;
  toast('SubTrack installed.');
});
$('#installBtn').addEventListener('click', async () => {
  await installEvent?.prompt();
  installEvent = null;
  paintInstall();
});

/* ---------- Boot ---------- */
async function startApp() {
  if (appStarted) { render(); return; }
  appStarted = true;
  persist();
  paintLock();
  paintInstall();
  render();
  fetchRates().then(render);
  Sync.start();
}

async function boot() {
  $$('[data-nav]').forEach(nav => {
    nav.innerHTML = PAGES.map(([r, i, label]) =>
      `<a href="#/${r}" data-route="${r}">${icon(i)}<span>${label}</span></a>`).join('');
  });
  window.addEventListener('hashchange', () => {
    window.scrollTo(0, 0);
    if (FileLink.supported && !FileLink.linked) return;
    render();
  });
  $('#fileGate').addEventListener('cancel', e => {
    if (!FileLink.linked) e.preventDefault();
  });
  paintLock();
  paintInstall();
  paintSync();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  await FileLink.tryResume();
  if (!FileLink.linked) {
    showFileGate();
    return;
  }
  await loadFromFile();
  if (FileLink.linked) await startApp();
}

boot();
