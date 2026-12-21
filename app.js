/* SubTrack — hash router + localStorage, no dependencies */
const LS_KEY = 'subtrack_v2';
const BASE_CURRENCIES = ['MYR','USD','EUR','GBP','SGD','JPY','INR','AUD'];
const CURRENCIES = ['USD','EUR','GBP','MYR','SGD','JPY','INR','AUD','CAD','CHF','CNY','KRW'];
const COLORS = ['#22d3ee','#a78bfa','#f472b6','#34d399','#fbbf24','#60a5fa','#fb7185','#94a3b8'];
const PRESETS = [['Netflix','Entertainment'],['Spotify','Music'],['YouTube Premium','Entertainment'],['iCloud+','Cloud'],['Internet','Utilities'],['Gym','Health']];
const PAGES = [
  ['dashboard', 'home', 'Home'], ['subscriptions', 'list', 'Subs'], ['calendar', 'cal', 'Calendar'],
  ['insights', 'chart', 'Insights'], ['settings', 'gear', 'Settings']
];
const LOCK_AFTER = 120000;

let state = load();
let unlocked = false;     // never saved: the app always opens locked
let lockTimer = 0;
let calMonth = null, calDay = null;
let chip = 'all';
let editOnce = '';        // one subscription opened through its own Edit button
const simulated = new Set();

const $  = (sel, root=document) => root.querySelector(sel);
const $$ = (sel, root=document) => [...root.querySelectorAll(sel)];
const icon = n => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}
function toast(msg, actionLabel, onAction) {
  const t = $('#toast');
  t.textContent = msg;
  if (actionLabel) {
    const b = Object.assign(document.createElement('button'), { textContent: actionLabel });
    b.onclick = () => { t.classList.remove('show'); onAction(); };
    t.append(b);
  }
  /* open dialogs sit above the page, so the toast has to live inside them */
  ($$('dialog[open]').pop() || document.body).append(t);
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), actionLabel ? 6000 : 2200);
}
function fmt(amount, cur = state.base) {
  if (state.hide) return `${cur} ••••`;
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(amount);
}

/* ---------- Persistence ---------- */
function emptyState() { return { subs: [], rates: {}, ratesBase: '', ratesUpdatedAt: 0, base: 'MYR', budget: 0, budgetCur: 'MYR', hide: false, deleted: {}, settingsAt: 0 }; }
/* Stored and imported data is untrusted: coerce every field. */
function cleanSub(s) {
  if (!s || typeof s.name !== 'string' || !Number.isFinite(+s.amount) || !parseDate(s.startDate)) return null;
  return {
    id: /^[\w-]+$/.test(s.id) ? String(s.id) : crypto.randomUUID(),
    name: s.name,
    amount: Math.max(0, +s.amount),
    currency: CURRENCIES.includes(s.currency) ? s.currency : 'MYR',
    cycle: ['daily','weekly','monthly','yearly'].includes(s.cycle) ? s.cycle : 'monthly',
    startDate: String(s.startDate).slice(0, 10),
    category: String(s.category || 'Other'),
    notes: String(s.notes || ''),
    paused: s.paused === true,
    autopay: s.autopay === true,
    trackFrom: parseDate(s.trackFrom) ? String(s.trackFrom).slice(0, 10) : isoDate(startOfToday()),
    updatedAt: +s.updatedAt || 0,
    paidThrough: parseDate(s.paidThrough) ? String(s.paidThrough).slice(0, 10) : '',
    history: (Array.isArray(s.history) ? s.history : [])
      .filter(h => h && parseDate(h.due) && parseDate(h.on) && Number.isFinite(+h.amount))
      .map(h => ({ due: String(h.due).slice(0, 10), on: String(h.on).slice(0, 10), amount: +h.amount,
                   currency: CURRENCIES.includes(h.currency) ? h.currency : 'MYR' }))
  };
}
function normalize(s) {
  const out = { ...emptyState(), ...(s || {}) };
  out.subs = (Array.isArray(out.subs) ? out.subs : []).map(cleanSub).filter(Boolean);
  if (!BASE_CURRENCIES.includes(out.base)) out.base = 'MYR';
  if (!out.ratesBase && out.rates?.[out.base] === 1) out.ratesBase = out.base;
  out.budget = Math.max(0, +out.budget || 0);
  if (!CURRENCIES.includes(out.budgetCur)) out.budgetCur = out.base;
  out.hide = out.hide === true;
  out.settingsAt = +out.settingsAt || 0;
  out.deleted = Object.fromEntries(Object.entries(out.deleted || {}).filter(([k, v]) => /^[\w-]+$/.test(k) && +v > 0).map(([k, v]) => [k, +v]));
  return out;
}
function load() {
  try { return normalize(JSON.parse(localStorage.getItem(LS_KEY))); }
  catch { return emptyState(); }
}
function persist() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(state)); }
  catch { toast('Could not save — storage is full or blocked'); }
}
function save() { persist(); Sync.changed(); }
const touch = s => s.updatedAt = Date.now();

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
  } catch (e) { console.warn('Rates fetch failed; using cache.', e); }
}
/* null = no usable rate, so it is left out of totals instead of counted 1:1 */
function toBase(amount, cur) {
  if (cur === state.base) return amount;
  const rate = state.ratesBase === state.base && state.rates[cur];
  return rate ? amount / rate : null;
}
const monthlyCost = s => monthlyEquivalent(toBase(s.amount, s.currency) ?? 0, s.cycle);
const money = s => { const v = toBase(s.amount, s.currency); return v === null ? 'No rate yet' : fmt(v); };

/* ---------- Date math (all in local time) ---------- */
function parseDate(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str || '');
  return m ? new Date(+m[1], m[2] - 1, +m[3]) : null;
}
function isoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function startOfToday() { const d = new Date(); d.setHours(0,0,0,0); return d; }
/* n-th payment counted from the first date, so 31 Jan -> 28 Feb -> 31 Mar */
function occurrence(start, cycle, n) {
  const d = new Date(start);
  if (cycle === 'daily')  d.setDate(d.getDate() + n);
  if (cycle === 'weekly') d.setDate(d.getDate() + 7 * n);
  if (cycle === 'monthly' || cycle === 'yearly') {
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + n * (cycle === 'yearly' ? 12 : 1));
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  }
  return d;
}
function nextPayment(startDate, cycle) {
  const start = parseDate(startDate), today = startOfToday();
  let n = 0, d = start;
  while (d < today) d = occurrence(start, cycle, ++n);
  return d;
}
function monthlyEquivalent(amount, cycle) {
  return { daily: amount * 365 / 12, weekly: amount * 52 / 12, monthly: amount, yearly: amount / 12 }[cycle] || 0;
}
function daysUntil(date) { return Math.round((date - startOfToday()) / 86400000); }
const dueLabel = d => d < 0 ? `${-d} day${d === -1 ? '' : 's'} overdue` : d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : `in ${d} days`;
const shortDate = d => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const avatar = name => {
  const hue = [...name].reduce((h, c) => h + c.charCodeAt(0) * 7, 0) % 360;
  return `<span class="avatar" style="--h:${hue}" aria-hidden="true">${escapeHtml([...name][0]?.toUpperCase() || '?')}</span>`;
};

/* ---------- Model ---------- */
const active = () => state.subs.filter(s => !s.paused);
const byId = id => state.subs.find(s => s.id === id);
/* First unpaid payment. Unpaid ones since trackFrom stay visible as overdue,
   unless the subscription is on auto-debit. */
function nextDue(s) {
  const start = parseDate(s.startDate), paid = parseDate(s.paidThrough);
  const from = s.autopay || s.paused ? startOfToday() : parseDate(s.trackFrom);
  let n = 0, d = start;
  while (d < from || (paid && d <= paid)) d = occurrence(start, s.cycle, ++n);
  return d;
}
function occurrencesBetween(s, from, to) {
  const start = parseDate(s.startDate), out = [];
  for (let n = 0, d = start; d <= to; d = occurrence(start, s.cycle, ++n)) if (d >= from) out.push(d);
  return out;
}
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monthlyTotal = () => active().reduce((t, s) => t + monthlyCost(s), 0);
const budgetInBase = () => state.budget ? toBase(state.budget, state.budgetCur) : 0;
function categoryTotals() {
  const by = {};
  active().forEach(s => by[s.category] = (by[s.category] || 0) + monthlyCost(s));
  return Object.entries(by).sort((a, b) => b[1] - a[1]);
}
function commit() { save(); render(); }

const paidToday = s => s.history.some(h => h.on === isoDate(new Date()));
const overdue = () => active().filter(s => daysUntil(nextDue(s)) < 0);

function payOne(s) {
  const due = isoDate(nextDue(s));
  s.paidThrough = due;
  s.history = [...s.history, { due, on: isoDate(new Date()), amount: s.amount, currency: s.currency }];
  touch(s);
}
function snapshot(s) { return { paidThrough: s.paidThrough, history: s.history }; }
function restore(list) {
  list.forEach(([id, before]) => { const s = byId(id); if (s) { Object.assign(s, before); touch(s); } });
  commit();
}
function markPaid(id) {
  const s = byId(id);
  if (!s || s.paused) return;
  if (paidToday(s) && daysUntil(nextDue(s)) > 0 &&
      !confirm(`${s.name} was already marked paid today. Also mark ${shortDate(nextDue(s))} as paid?`)) return;
  const before = [[id, snapshot(s)]];
  payOne(s);
  commit();
  toast(`${s.name} paid ✓`, 'Undo', () => restore(before));
}
function payAllDue() {
  const list = active().filter(s => daysUntil(nextDue(s)) <= 0);
  if (!list.length || !confirm(`Mark every payment due up to today as paid (${list.length} subscription${list.length === 1 ? '' : 's'})?`)) return;
  const before = list.map(s => [s.id, snapshot(s)]);
  list.forEach(s => { while (daysUntil(nextDue(s)) <= 0) payOne(s); });
  commit();
  toast('All due payments marked paid', 'Undo', () => restore(before));
}
function unpay(id) {
  const s = byId(id);
  if (!s?.history.length) return;
  const before = [[id, snapshot(s)]];
  s.history = s.history.slice(0, -1);
  s.paidThrough = s.history.at(-1)?.due || '';
  touch(s);
  commit();
  toast('Last payment unmarked', 'Undo', () => restore(before));
}

/* ---------- Edit lock ---------- */
function setLock(open) {
  unlocked = open;
  clearTimeout(lockTimer);
  if (open) lockTimer = setTimeout(() => { setLock(false); toast('Editing locked again'); }, LOCK_AFTER);
  if (!open && $('#subDialog').open && $('#subForm').elements.id.value && !editOnce) $('#subDialog').close();
  paintLock();
  render();
}
function paintLock() {
  const b = $('#lockBtn');
  b.innerHTML = `${icon(unlocked ? 'unlock' : 'lock')}<span>${unlocked ? 'Editing on' : 'Unlock edit'}</span>`;
  b.setAttribute('aria-pressed', unlocked);
  document.body.classList.toggle('unlocked', unlocked);
}
function requireUnlock() {
  if (unlocked) return true;
  toast('Locked. Unlock to make changes.', 'Unlock', () => setLock(true));
  return false;
}
['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, e => {
  if (unlocked && !e.target.closest('#lockBtn')) {
    clearTimeout(lockTimer);
    lockTimer = setTimeout(() => { setLock(false); toast('Editing locked again'); }, LOCK_AFTER);
  }
}, true));
document.addEventListener('visibilitychange', () => { if (document.hidden && unlocked) setLock(false); });

/* ---------- Router ---------- */
function currentRoute() {
  const h = location.hash.replace('#/', '');
  return PAGES.some(p => p[0] === h) ? h : 'dashboard';
}
function render() {
  const route = currentRoute();
  const titles = { dashboard: 'Command centre', subscriptions: 'Subscriptions', calendar: 'Calendar', insights: 'Insights', settings: 'Settings' };
  document.title = `${titles[route]} — SubTrack`;
  $('#pageTitle').textContent = titles[route];
  const missing = active().filter(s => toBase(s.amount, s.currency) === null).length;
  $('#pageSub').textContent = missing
    ? `${missing} left out of totals: no exchange rate yet`
    : new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  PAGES.forEach(([r]) => $(`#page-${r}`).hidden = r !== route);
  $$('[data-nav] a').forEach(a => {
    const on = a.dataset.route === route;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  document.body.dataset.route = route;
  $('#privacyBtn').classList.toggle('on', state.hide);
  const late = overdue().length;
  $$('[data-nav] a[data-route="subscriptions"]').forEach(a => a.dataset.badge = late || '');
  paintSync();
  ({ dashboard: renderDashboard, subscriptions: renderSubscriptions, calendar: renderCalendar,
     insights: renderInsights, settings: renderSettings })[route]();
  if ($('#sheet').open) refreshSheet($('#sheet').dataset.id);
}

/* ---------- Home ---------- */
const payButton = (s, cls = 'btn mini') => `<button class="${cls}" data-action="pay" data-id="${s.id}" aria-label="Mark ${escapeHtml(s.name)} paid">✓ Paid</button>`;
function dueRow(s, date) {
  const d = daysUntil(date);
  return `<li class="due-row" data-swipe="${s.id}">
    <button class="row-btn" data-action="view" data-id="${s.id}">
      ${avatar(s.name)}
      <span class="grow"><strong>${escapeHtml(s.name)}</strong><span class="muted">${shortDate(date)} · <span class="${d <= 3 ? 'due' : ''}">${dueLabel(d)}</span></span></span>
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
  const pct = budget ? monthly / budget * 100 : 0;
  const tile = (action, ic, label) => `<button class="tile" data-action="${action}">${icon(ic)}<span>${label}</span></button>`;

  const dueNow = upcoming.filter(([, d]) => daysUntil(d) <= 0).length;
  const late = upcoming.filter(([, d]) => daysUntil(d) < 0).length;

  page.innerHTML = `
    ${dueNow ? `<div class="card alert"><span><strong>${dueNow} to pay ${late ? `· ${late} overdue` : 'today'}</strong><br><span class="muted">Tap ✓ Paid, or swipe a row right.</span></span>
      <button class="btn primary" data-action="payall">Pay all</button></div>` : ''}
    <div class="card hero">
      <div>
        <span class="muted">Monthly spend</span>
        <div class="big-num">${fmt(monthly)}</div>
        <span class="muted">${fmt(monthly * 12)} a year · ${active().length} active</span>
      </div>
      <a class="gauge ${pct > 100 ? 'over' : ''}" href="#/settings" style="--p:${Math.min(pct, 100)}" aria-label="Budget">
        <span><strong>${budget ? Math.round(pct) + '%' : 'Set'}</strong><small>${budget ? 'of budget' : 'budget'}</small></span>
      </a>
    </div>
    <div class="tiles">
      ${tile('add', 'plus', 'Add')}${tile('search', 'search', 'Search')}${tile('ics', 'bell', 'Reminders')}
      ${tile('privacy', 'eye', state.hide ? 'Show' : 'Hide')}${tile('csv', 'down', 'CSV')}
    </div>
    <div class="stats">
      <div class="card"><span class="muted">To pay, next 30 days</span><div class="stat">${fmt(due)}</div></div>
      <div class="card"><span class="muted">Paid this month</span><div class="stat">${fmt(paid)}</div></div>
    </div>
    <div class="card">
      <h2>Next up</h2>
      ${upcoming.length ? `<ul class="rows">${upcoming.map(([s, d]) => dueRow(s, d)).join('')}</ul>`
        : `<div class="empty">${state.subs.length ? 'Nothing due in the next 30 days.' : 'No subscriptions yet.<br><button class="btn primary" data-action="add">Add your first one</button>'}</div>`}
    </div>`;
}

/* ---------- Subscriptions ---------- */
function renderSubscriptions() {
  const cats = [...new Set(state.subs.map(s => s.category))].sort();
  const filter = $('#filterCat');
  const cat = cats.includes(filter.value) ? filter.value : '';
  filter.innerHTML = `<option value="">All categories</option>` +
    cats.map(c => `<option ${c === cat ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('');
  const q = $('#search').value.trim().toLowerCase();
  const sort = $('#sortBy').value;
  const list = state.subs.filter(s => (!q || s.name.toLowerCase().includes(q)) && (!cat || s.category === cat));
  if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === 'amount') list.sort((a, b) => monthlyCost(b) - monthlyCost(a));
  if (sort === 'next') list.sort((a, b) => a.paused - b.paused || nextDue(a) - nextDue(b));

  const chips = [['all', 'All'], ['overdue', 'Overdue'], ['week', 'Next 7 days'], ['paused', 'Paused']];
  const match = { all: () => true, overdue: s => !s.paused && daysUntil(nextDue(s)) < 0,
    week: s => !s.paused && daysUntil(nextDue(s)) <= 7, paused: s => s.paused };
  const shown = list.filter(match[chip]);
  $('#chips').innerHTML = chips.map(([k, label]) =>
    `<button data-action="chip" data-id="${k}" aria-pressed="${chip === k}">${label} <span>${state.subs.filter(match[k]).length}</span></button>`).join('');
  $('.toolbar').hidden = $('#chips').hidden = !state.subs.length;

  $('#subsList').innerHTML = shown.length ? shown.map(s => {
    const next = nextDue(s), d = daysUntil(next);
    return `
      <article class="sub-card ${s.paused ? 'paused' : ''} ${!s.paused && d < 0 ? 'late' : ''}" ${s.paused ? '' : `data-swipe="${s.id}"`}>
        <button class="row-btn" data-action="view" data-id="${s.id}">
          ${avatar(s.name)}
          <span class="grow"><strong>${escapeHtml(s.name)}</strong><span class="muted">${escapeHtml(s.category)}${s.autopay ? ' · Auto-debit' : ''}</span></span>
          ${paidToday(s) ? '<span class="paid-tag">Paid ✓</span>' : ''}
        </button>
        <div class="stat">${money(s)} <span class="muted">/ ${{daily:'day',weekly:'week',monthly:'month',yearly:'year'}[s.cycle]}</span></div>
        <div class="sub-meta">${s.paused ? '<span>Paused</span>' : `<span>Next: ${shortDate(next)}</span><span class="${d <= 3 ? 'due' : ''}">${dueLabel(d)}</span>`}</div>
        ${s.paused ? '' : payButton(s, 'btn pay')}
        ${unlocked ? `
          <label class="quick">Amount (${s.currency})<input type="number" min="0" step="0.01" inputmode="decimal" value="${state.hide ? '' : s.amount}" data-amount="${s.id}"></label>
          <div class="actions wrap">
            <button class="btn ghost" data-action="edit" data-id="${s.id}">Edit</button>
            <button class="btn ghost" data-action="duplicate" data-id="${s.id}">Copy</button>
            <button class="btn ghost" data-action="pause" data-id="${s.id}">${s.paused ? 'Resume' : 'Pause'}</button>
            <button class="btn danger" data-action="delete" data-id="${s.id}">Delete</button>
          </div>` : ''}
      </article>`;
  }).join('') : `<div class="card empty full">${state.subs.length
    ? 'Nothing matches.<br><button class="btn ghost" data-action="reset">Show all</button>'
    : 'No subscriptions yet.<br><button class="btn primary" data-action="add">Add your first one</button>'}</div>`;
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

  let cells = ['Mo','Tu','We','Th','Fr','Sa','Su'].map(d => `<span class="dow">${d}</span>`).join('') + '<span></span>'.repeat(blanks);
  for (let i = 1; i <= last.getDate(); i++) {
    const list = days[i] || [];
    cells += `<button class="day ${i === calDay ? 'sel' : ''} ${isThisMonth && i === today.getDate() ? 'today' : ''}" data-action="day" data-day="${i}"
      aria-label="${i}, ${list.length} payments" aria-pressed="${i === calDay}">${i}<span class="dots">${list.slice(0, 3).map(() => '<i></i>').join('')}</span></button>`;
  }
  const chosen = days[calDay] || [];
  $('#page-calendar').innerHTML = `
    <div class="card">
      <div class="cal-head">
        <button class="icon-btn" data-action="month" data-step="-1" aria-label="Previous month">‹</button>
        <div><h2>${calMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2><span class="muted">${fmt(total)} scheduled</span></div>
        <button class="icon-btn" data-action="month" data-step="1" aria-label="Next month">›</button>
      </div>
      <div class="cal">${cells}</div>
    </div>
    <div class="card">
      <h2>${shortDate(new Date(y, m, calDay))}</h2>
      ${chosen.length ? `<ul class="rows">${chosen.map(s => `<li><button class="row-btn" data-action="view" data-id="${s.id}">
        ${avatar(s.name)}<strong class="grow">${escapeHtml(s.name)}</strong><strong class="end">${money(s)}</strong></button></li>`).join('')}</ul>`
        : '<p class="muted">No payments on this day.</p>'}
    </div>
    <button class="btn ghost" data-action="ics">${icon('bell')}Add reminders to my calendar app</button>`;
}

/* ---------- Insights + savings simulator ---------- */
function renderInsights() {
  const entries = categoryTotals();
  const total = monthlyTotal(), max = entries[0]?.[1] || 1;
  const list = active().sort((a, b) => monthlyCost(b) - monthlyCost(a));
  const saved = list.filter(s => simulated.has(s.id)).reduce((t, s) => t + monthlyCost(s), 0);
  $('#page-insights').innerHTML = !list.length
    ? '<div class="card empty">No data yet.<br><button class="btn primary" data-action="add">Add subscription</button></div>'
    : `
    <div class="card">
      <h2>Monthly cost by category</h2>
      <ul class="bars">${entries.map(([k, v], i) => `<li>
        <div class="bar-head"><span>${escapeHtml(k)}</span><span>${fmt(v)} <span class="muted">${total ? Math.round(v / total * 100) : 0}%</span></span></div>
        <div class="track"><div style="width:${v / max * 100}%;--c:${COLORS[i % COLORS.length]}"></div></div></li>`).join('')}
      </ul>
    </div>
    <div class="card">
      <h2>Savings simulator</h2>
      <p class="muted">Tick what you might cancel. Nothing is changed.</p>
      <ul class="rows">${list.map(s => `<li><label class="check">
        <input type="checkbox" data-sim="${s.id}" ${simulated.has(s.id) ? 'checked' : ''}>
        <span class="grow">${escapeHtml(s.name)}</span><span>${fmt(monthlyCost(s))}/mo</span></label></li>`).join('')}
      </ul>
      <div class="result">You would save <strong>${fmt(saved * 12)}</strong> a year</div>
    </div>`;
}

/* ---------- Settings ---------- */
function renderSettings() {
  $('#baseCurrency').innerHTML = BASE_CURRENCIES.map(c => `<option ${c === state.base ? 'selected' : ''}>${c}</option>`).join('');
  $('#rateInfo').textContent = state.ratesBase === state.base && state.ratesUpdatedAt
    ? `Exchange rates updated ${new Date(state.ratesUpdatedAt).toLocaleString()}` : 'Exchange rates not loaded yet.';
  const input = $('#budgetInput'), b = budgetInBase();
  input.value = state.hide || !b ? '' : +b.toFixed(2);
  input.disabled = !unlocked;
  input.placeholder = unlocked ? `Amount in ${state.base}` : 'Unlock to change';
  $('#themeSelect').value = document.documentElement.dataset.theme;
  renderDrive();
  $$('[data-locked]').forEach(el => el.classList.toggle('is-locked', !unlocked));
}
$('#baseCurrency').addEventListener('change', async e => {
  state.base = e.target.value;
  state.settingsAt = Date.now();
  save();
  await fetchRates(true);
  render();
  toast(`Base currency set to ${state.base}`);
});
$('#themeSelect').addEventListener('change', e => {
  document.documentElement.dataset.theme = e.target.value;
  try { localStorage.setItem('subtrack_theme', e.target.value); } catch {}
});
$('#budgetForm').addEventListener('submit', e => {
  e.preventDefault();
  if (!requireUnlock()) return;
  state.budget = Math.max(0, +$('#budgetInput').value || 0);
  state.budgetCur = state.base;
  state.settingsAt = Date.now();
  commit();
  toast('Budget saved');
});

/* ---------- Detail sheet (read only) ---------- */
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
    <div class="sheet-top">${avatar(s.name)}<div class="grow"><h2>${escapeHtml(s.name)}</h2><span class="muted">${escapeHtml(s.category)}${s.paused ? ' · Paused' : ''}</span></div>
      <button class="icon-btn" data-action="close" aria-label="Close">✕</button></div>
    <div class="big-num">${money(s)}</div>
    <dl>
      <dt>Billed</dt><dd>${fmt(s.amount, s.currency)} · ${s.cycle}</dd>
      <dt>Per year</dt><dd>${fmt(monthlyCost(s) * 12)}</dd>
      ${s.paused ? '' : `<dt>Next payment</dt><dd class="${daysUntil(nextDue(s)) < 0 ? 'due' : ''}">${shortDate(nextDue(s))} (${dueLabel(daysUntil(nextDue(s)))})</dd>`}
      ${s.notes ? `<dt>Notes</dt><dd>${escapeHtml(s.notes)}</dd>` : ''}
    </dl>
    ${s.history.length ? `<div><h3>Payment history</h3><ul class="rows">${s.history.slice(-5).reverse().map(h =>
      `<li class="hist"><span>Due ${shortDate(parseDate(h.due))} · paid ${shortDate(parseDate(h.on))}</span><span>${fmt(h.amount, h.currency)}</span></li>`).join('')}</ul>
      <button class="btn mini" data-action="unpay" data-id="${s.id}">Unmark last payment</button></div>` : ''}
    <div class="actions">
      ${s.paused ? '' : `<button class="btn primary" data-action="pay" data-id="${s.id}">Mark paid</button>`}
      <button class="btn ghost" data-action="quickedit" data-id="${s.id}">Edit</button>
    </div>`;
}

/* ---------- Command palette ---------- */
const COMMANDS = [
  ['Add subscription', 'add'], ['Pay everything due', 'payall'], ['Sync with Google Drive', 'sync'], ['Unlock or lock editing', 'lock'], ['Hide or show amounts', 'privacy'],
  ['Add reminders to calendar', 'ics'], ['Export CSV', 'csv'], ['Export backup', 'backup']
];
function renderPalette() {
  const q = $('#paletteInput').value.trim().toLowerCase();
  const subs = state.subs.filter(s => s.name.toLowerCase().includes(q)).slice(0, 6).map(s =>
    `<li><button class="row-btn" data-action="view" data-id="${s.id}">${avatar(s.name)}<span class="grow">${escapeHtml(s.name)}</span><span class="end">${money(s)}</span></button></li>`);
  const cmds = COMMANDS.filter(c => c[0].toLowerCase().includes(q)).map(([label, a]) =>
    `<li><button class="row-btn" data-action="${a}">${icon('bolt')}<span class="grow">${label}</span></button></li>`);
  $('#paletteList').innerHTML = [...subs, ...cmds].join('') || '<li class="empty">Nothing found.</li>';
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
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
});

/* ---------- Exports ---------- */
function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportICS() {
  if (!active().length) return toast('Add a subscription first');
  const esc = t => String(t).replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
  const ymd = d => isoDate(d).replace(/-/g, '');
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const events = active().map(s => {
    const start = parseDate(s.startDate), day = start.getDate();
    let rule = `FREQ=${s.cycle.toUpperCase()}`;
    /* day 29-31: use the last valid day of shorter months, like the app does */
    if (day > 28 && (s.cycle === 'monthly' || (s.cycle === 'yearly' && start.getMonth() === 1))) {
      if (s.cycle === 'yearly') rule += ';BYMONTH=2';
      rule += `;BYMONTHDAY=${Array.from({ length: day - 27 }, (_, i) => 28 + i).join(',')};BYSETPOS=-1`;
    }
    return ['BEGIN:VEVENT', `UID:${s.id}@subtrack`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${ymd(nextDue(s))}`,
      `RRULE:${rule}`, `SUMMARY:${esc(s.name + ' payment (' + s.currency + ' ' + s.amount.toFixed(2) + ')')}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(s.name)} due tomorrow`, 'TRIGGER:-P1D', 'END:VALARM', 'END:VEVENT'].join('\r\n');
  });
  download('subtrack-reminders.ics', 'text/calendar',
    ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SubTrack//EN', ...events, 'END:VCALENDAR', ''].join('\r\n'));
  toast('Open the file to add it to your calendar');
}
function exportCSV() {
  /* leading = + - @ would run as a formula in spreadsheets */
  const cell = v => `"${String(v).replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
  const rows = [['Name','Amount','Currency','Cycle','Category','Next payment','Status','Notes'],
    ...state.subs.map(s => [s.name, s.amount, s.currency, s.cycle, s.category, isoDate(nextDue(s)), s.paused ? 'Paused' : 'Active', s.notes])];
  download(`subtrack-${isoDate(new Date())}.csv`, 'text/csv', '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n'));
  toast('CSV exported');
}
$('#importFile').addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!Array.isArray(data.subs)) throw new Error('Invalid file');
      if (state.subs.length && !confirm(`Replace your ${state.subs.length} current subscriptions with this backup?`)) return;
      const next = normalize({ ...state, ...data }), now = Date.now();
      next.deleted = { ...state.deleted, ...next.deleted };
      state.subs.forEach(s => next.deleted[s.id] = now);
      next.subs.forEach(s => { delete next.deleted[s.id]; s.updatedAt = now; });
      next.settingsAt = now;
      state = next;
      commit();
      fetchRates().then(render);
      toast('Backup imported');
    } catch { toast('Import failed — invalid backup file'); }
  };
  reader.readAsText(file);
  e.target.value = '';
});

/* ---------- Add / edit dialog ---------- */
function openDialog(sub = null, once = false) {
  if (sub && !once && !requireUnlock()) return;
  editOnce = once && sub ? sub.id : '';
  $$('#sheet, #palette').forEach(d => d.open && d.close());
  const form = $('#subForm'), f = form.elements;
  $('#dialogTitle').textContent = sub ? 'Edit subscription' : 'Add subscription';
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
  $('#catList').innerHTML = [...new Set(['Entertainment','Music','Tools','Cloud','Utilities','Health', ...state.subs.map(s => s.category)])]
    .map(c => `<option value="${escapeHtml(c)}"></option>`).join('');
  $('#presets').hidden = !!sub;
  $('#presets').innerHTML = PRESETS.map(([n], i) => `<button type="button" data-preset="${i}">${n}</button>`).join('');
  $('#subDialog').showModal();
  if (matchMedia('(pointer: fine)').matches) f.name.focus();
}
$('#presets').addEventListener('click', e => {
  const b = e.target.closest('[data-preset]');
  if (!b) return;
  const f = $('#subForm').elements;
  [f.name.value, f.category.value] = PRESETS[b.dataset.preset];
  f.amount.focus();
});
$('#subForm').addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target.elements;
  const old = byId(f.id.value);
  if (f.id.value && (!old || (editOnce !== old.id && !requireUnlock()))) return;
  const name = f.name.value.trim();
  if (!name) { f.name.value = ''; f.name.reportValidity(); return; }
  /* keep the original anchor date unless the user changes the field */
  const moved = !old || f.startDate.value !== f.startDate.dataset.shown || f.cycle.value !== old.cycle;
  const data = cleanSub({
    ...old, id: old?.id, name, amount: parseFloat(f.amount.value), currency: f.currency.value, cycle: f.cycle.value,
    startDate: moved ? f.startDate.value : old.startDate, paidThrough: moved ? '' : old.paidThrough,
    category: f.category.value.trim() || 'Other', notes: f.notes.value.trim(),
    autopay: f.autopay.checked, updatedAt: Date.now(),
    /* a new date or leaving auto-debit starts overdue tracking afresh */
    trackFrom: moved || (old.autopay && !f.autopay.checked) ? isoDate(startOfToday()) : old.trackFrom
  });
  if (!data) return;
  if (old) state.subs[state.subs.indexOf(old)] = data; else state.subs.push(data);
  $('#subDialog').close();
  commit();
  toast(old ? 'Subscription updated' : 'Subscription added');
});

/* ---------- Actions ---------- */
const actions = {
  add: () => openDialog(),
  view: id => { if ($('#palette').open) $('#palette').close(); openSheet(id); },
  close: () => $('#sheet').close(),
  pay: id => markPaid(id),
  lock: () => { if ($('#palette').open) $('#palette').close(); setLock(!unlocked); toast(unlocked ? 'Editing unlocked for 2 minutes of inactivity' : 'Editing locked'); },
  edit: id => byId(id) && openDialog(byId(id)),
  quickedit: id => byId(id) && openDialog(byId(id), true),
  payall: () => { if ($('#palette').open) $('#palette').close(); payAllDue(); },
  unpay: id => unpay(id),
  chip: id => { chip = id; render(); },
  duplicate: id => {
    if (!requireUnlock()) return;
    const s = byId(id);
    openDialog();
    const f = $('#subForm').elements;
    f.name.value = `${s.name} (copy)`; f.amount.value = s.amount; f.currency.value = s.currency;
    f.cycle.value = s.cycle; f.category.value = s.category; f.startDate.value = isoDate(nextDue(s));
    f.notes.value = s.notes; f.autopay.checked = s.autopay;
  },
  remove: () => { const id = $('#subForm').elements.id.value; $('#subDialog').close(); deleteSub(id); },
  pause: id => {
    if (!requireUnlock()) return;
    const s = byId(id);
    s.paused = !s.paused;
    if (!s.paused) s.trackFrom = isoDate(startOfToday());
    touch(s);
    commit();
  },
  delete: id => { if (requireUnlock()) deleteSub(id); },
  sync: () => { if ($('#palette').open) $('#palette').close(); Sync.connected() ? (Sync.status === 'signin' ? Sync.signIn() : Sync.run()) : (location.hash = '#/settings'); },
  drivesave: () => {
    const id = $('#clientId').value.trim();
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) return toast('That does not look like a Google client ID');
    Sync.configure(id);
    render();
  },
  disconnect: () => { Sync.disconnect(); render(); toast('Disconnected. The copy in Drive is kept.'); },
  privacy: () => { if ($('#palette').open) $('#palette').close(); state.hide = !state.hide; commit(); },
  search: () => openPalette(),
  reset: () => { chip = 'all'; $('#search').value = ''; $('#filterCat').value = ''; render(); },
  day: (_, b) => { calDay = +b.dataset.day; render(); },
  month: (_, b) => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + +b.dataset.step, 1); calDay = null; render(); },
  ics: () => exportICS(),
  csv: () => exportCSV(),
  backup: () => { download(`subtrack-backup-${isoDate(new Date())}.json`, 'application/json', JSON.stringify(state, null, 2)); toast('Backup exported'); },
  import: () => requireUnlock() && $('#importFile').click(),
  clear: () => {
    if (!requireUnlock() || !confirm('Delete ALL subscriptions on this device? Drive sync is disconnected and the Drive copy is kept.')) return;
    Sync.disconnect();
    state = emptyState();
    commit();
    toast('All data cleared');
  }
};
document.addEventListener('click', e => {
  const btn = e.target.closest('[data-action]');
  if (btn) actions[btn.dataset.action]?.(btn.dataset.id, btn);
});
document.addEventListener('change', e => {
  const id = e.target.dataset?.sim;
  if (!id) return;
  e.target.checked ? simulated.add(id) : simulated.delete(id);
  render();
  $(`[data-sim="${id}"]`)?.focus();
});
$$('dialog').forEach(d => d.addEventListener('click', e => {
  if (e.target === d || e.target.closest('[data-close]')) d.close();
}));
['search', 'sortBy', 'filterCat'].forEach(id => $(`#${id}`).addEventListener('input', renderSubscriptions));

function deleteSub(id) {
  const i = state.subs.findIndex(s => s.id === id);
  if (i < 0) return;
  if ($('#sheet').open) $('#sheet').close();
  const [removed] = state.subs.splice(i, 1);
  state.deleted[id] = Date.now();
  commit();
  toast(`${removed.name} deleted`, 'Undo', () => {
    delete state.deleted[id];
    removed.updatedAt = Date.now() + 1;
    state.subs.splice(i, 0, removed);
    commit();
  });
}

/* Quick amount edit on a card (unlocked mode only) */
document.addEventListener('change', e => {
  const s = byId(e.target.dataset?.amount);
  if (!s || !requireUnlock()) return;
  const value = parseFloat(e.target.value), old = s.amount;
  if (!(value >= 0)) return render();
  if (value === old) return;
  s.amount = value;
  touch(s);
  commit();
  toast(`${s.name} amount updated`, 'Undo', () => { s.amount = old; touch(s); commit(); });
});

/* Swipe right to mark paid (touch) */
let swipe = null;
const endSwipe = () => { if (swipe) { swipe.el.style.transform = ''; swipe.el.classList.remove('ready'); swipe = null; } };
document.addEventListener('pointerdown', e => {
  const el = e.target.closest('[data-swipe]');
  if (el && e.pointerType === 'touch' && !e.target.closest('input, .btn')) swipe = { el, x: e.clientX, y: e.clientY, dx: 0 };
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
  if (dx > 10) {   // a drag must not also open the details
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
  return { ok: last, idle: last, syncing: 'Syncing…', signin: `Sign in to sync. ${last}`, error: Sync.error }[Sync.status];
}
function paintSync() {
  const b = $('#syncBtn');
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
window.onSyncStatus = () => { paintSync(); if (currentRoute() === 'settings') renderDrive(); };
window.onSyncData = () => { fetchRates().then(render); render(); };
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  Sync.run && Sync.connected() && Sync.status !== 'signin' ? Sync.run() : render();
});
window.addEventListener('storage', e => { if (e.key === LS_KEY) { state = load(); render(); Sync.changed(); } });

/* ---------- Install ---------- */
let installEvent = null;
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function paintInstall() {
  $('#installCard').hidden = installed();
  $('#installBtn').hidden = !installEvent;
  $('#installHint').hidden = !!installEvent;
}
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; paintInstall(); });
window.addEventListener('appinstalled', () => { installEvent = null; $('#installCard').hidden = true; toast('SubTrack installed'); });
$('#installBtn').addEventListener('click', async () => {
  await installEvent?.prompt();
  installEvent = null;     // the browser allows one prompt per event
  paintInstall();
});
paintInstall();

/* ---------- Boot ---------- */
$$('[data-nav]').forEach(nav => nav.innerHTML = PAGES.map(([r, i, label]) =>
  `<a href="#/${r}" data-route="${r}">${icon(i)}<span>${label}</span></a>`).join(''));
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });
paintLock();
persist();                      // store the tracking start date for older data
render();                       // show saved data immediately
fetchRates().then(render);      // then refresh rates
Sync.start();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
