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
function emptyState() { return { subs: [], rates: {}, ratesBase: '', ratesUpdatedAt: 0, base: 'MYR', budget: 0, budgetCur: 'MYR', hide: false }; }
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
  return out;
}
function load() {
  try { return normalize(JSON.parse(localStorage.getItem(LS_KEY))); }
  catch { return emptyState(); }
}
function save() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(state)); }
  catch { toast('Could not save — storage is full or blocked'); }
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
const dueLabel = d => d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : `in ${d} days`;
const shortDate = d => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const avatar = name => {
  const hue = [...name].reduce((h, c) => h + c.charCodeAt(0) * 7, 0) % 360;
  return `<span class="avatar" style="--h:${hue}" aria-hidden="true">${escapeHtml([...name][0]?.toUpperCase() || '?')}</span>`;
};

/* ---------- Model ---------- */
const active = () => state.subs.filter(s => !s.paused);
const byId = id => state.subs.find(s => s.id === id);
/* first unpaid payment from today onwards */
function nextDue(s) {
  const start = parseDate(s.startDate), paid = parseDate(s.paidThrough), today = startOfToday();
  let n = 0, d = start;
  while (d < today || (paid && d <= paid)) d = occurrence(start, s.cycle, ++n);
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

function markPaid(id) {
  const s = byId(id);
  if (!s || s.paused) return;
  const before = { paidThrough: s.paidThrough, history: [...s.history] };
  const due = isoDate(nextDue(s));
  s.paidThrough = due;
  s.history.push({ due, on: isoDate(new Date()), amount: s.amount, currency: s.currency });
  commit();
  refreshSheet(id);
  toast(`${s.name} marked paid`, 'Undo', () => { Object.assign(s, before); commit(); refreshSheet(id); });
}

/* ---------- Edit lock ---------- */
function setLock(open) {
  unlocked = open;
  clearTimeout(lockTimer);
  if (open) lockTimer = setTimeout(() => { setLock(false); toast('Editing locked again'); }, LOCK_AFTER);
  if (!open && $('#subDialog').open && $('#subForm').elements.id.value) $('#subDialog').close();
  paintLock();
  render();
  if ($('#sheet').open) refreshSheet($('#sheet').dataset.id);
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
  $('#privacyBtn').classList.toggle('on', state.hide);
  ({ dashboard: renderDashboard, subscriptions: renderSubscriptions, calendar: renderCalendar,
     insights: renderInsights, settings: renderSettings })[route]();
}

/* ---------- Home ---------- */
function dueRow(s, date) {
  const d = daysUntil(date);
  return `<li class="due-row">
    <button class="row-btn" data-action="view" data-id="${s.id}">
      ${avatar(s.name)}
      <span class="grow"><strong>${escapeHtml(s.name)}</strong><span class="muted">${shortDate(date)} · <span class="${d <= 3 ? 'due' : ''}">${dueLabel(d)}</span></span></span>
      <strong class="end">${money(s)}</strong>
    </button>
    <button class="btn mini" data-action="pay" data-id="${s.id}" aria-label="Mark ${escapeHtml(s.name)} paid">Paid</button>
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

  page.innerHTML = `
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
      <div class="card"><span class="muted">Due in 30 days</span><div class="stat">${fmt(due)}</div></div>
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

  $('.toolbar').hidden = !state.subs.length;
  $('#subsList').innerHTML = list.length ? list.map(s => {
    const next = nextDue(s), d = daysUntil(next);
    return `
      <article class="sub-card ${s.paused ? 'paused' : ''}">
        <button class="row-btn" data-action="view" data-id="${s.id}">
          ${avatar(s.name)}
          <span class="grow"><strong>${escapeHtml(s.name)}</strong><span class="muted">${escapeHtml(s.category)}</span></span>
        </button>
        <div class="stat">${money(s)} <span class="muted">/ ${{daily:'day',weekly:'week',monthly:'month',yearly:'year'}[s.cycle]}</span></div>
        <div class="sub-meta">${s.paused ? '<span>Paused</span>' : `<span>Next: ${shortDate(next)}</span><span class="${d <= 3 ? 'due' : ''}">${dueLabel(d)}</span>`}</div>
        ${unlocked ? `<div class="actions three">
          <button class="btn ghost" data-action="edit" data-id="${s.id}">Edit</button>
          <button class="btn ghost" data-action="pause" data-id="${s.id}">${s.paused ? 'Resume' : 'Pause'}</button>
          <button class="btn danger" data-action="delete" data-id="${s.id}">Delete</button>
        </div>` : ''}
      </article>`;
  }).join('') : `<div class="card empty full">${state.subs.length
    ? 'Nothing matches.<br><button class="btn ghost" data-action="reset">Clear filters</button>'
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
  $$('[data-locked]').forEach(el => el.classList.toggle('is-locked', !unlocked));
}
$('#baseCurrency').addEventListener('change', async e => {
  state.base = e.target.value;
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
      ${s.paused ? '' : `<dt>Next payment</dt><dd>${shortDate(nextDue(s))} (${dueLabel(daysUntil(nextDue(s)))})</dd>`}
      ${s.notes ? `<dt>Notes</dt><dd>${escapeHtml(s.notes)}</dd>` : ''}
    </dl>
    ${s.history.length ? `<div><h3>Payment history</h3><ul class="rows">${s.history.slice(-5).reverse().map(h =>
      `<li class="hist"><span>Due ${shortDate(parseDate(h.due))}</span><span>${fmt(h.amount, h.currency)}</span></li>`).join('')}</ul></div>` : ''}
    <div class="actions">
      ${s.paused ? '' : `<button class="btn primary" data-action="pay" data-id="${s.id}">Mark paid</button>`}
      ${unlocked ? `<button class="btn ghost" data-action="edit" data-id="${s.id}">Edit</button>`
        : `<button class="btn ghost" data-action="lock">${icon('lock')}Unlock to edit</button>`}
    </div>`;
}

/* ---------- Command palette ---------- */
const COMMANDS = [
  ['Add subscription', 'add'], ['Unlock or lock editing', 'lock'], ['Hide or show amounts', 'privacy'],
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
      state = normalize({ ...state, ...data });
      commit();
      fetchRates().then(render);
      toast('Backup imported');
    } catch { toast('Import failed — invalid backup file'); }
  };
  reader.readAsText(file);
  e.target.value = '';
});

/* ---------- Add / edit dialog ---------- */
function openDialog(sub = null) {
  if (sub && !requireUnlock()) return;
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
  if (f.id.value && (!old || !requireUnlock())) return;
  const name = f.name.value.trim();
  if (!name) { f.name.value = ''; f.name.reportValidity(); return; }
  /* keep the original anchor date unless the user changes the field */
  const moved = !old || f.startDate.value !== f.startDate.dataset.shown || f.cycle.value !== old.cycle;
  const data = cleanSub({
    ...old, id: old?.id, name, amount: parseFloat(f.amount.value), currency: f.currency.value, cycle: f.cycle.value,
    startDate: moved ? f.startDate.value : old.startDate, paidThrough: moved ? '' : old.paidThrough,
    category: f.category.value.trim() || 'Other', notes: f.notes.value.trim()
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
  pause: id => { if (!requireUnlock()) return; const s = byId(id); s.paused = !s.paused; commit(); },
  delete: id => {
    if (!requireUnlock()) return;
    const i = state.subs.findIndex(s => s.id === id);
    if (i < 0) return;
    const [removed] = state.subs.splice(i, 1);
    commit();
    toast(`${removed.name} deleted`, 'Undo', () => { state.subs.splice(i, 0, removed); commit(); });
  },
  privacy: () => { if ($('#palette').open) $('#palette').close(); state.hide = !state.hide; commit(); },
  search: () => openPalette(),
  reset: () => { $('#search').value = ''; $('#filterCat').value = ''; render(); },
  day: (_, b) => { calDay = +b.dataset.day; render(); },
  month: (_, b) => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + +b.dataset.step, 1); calDay = null; render(); },
  ics: () => exportICS(),
  csv: () => exportCSV(),
  backup: () => { download(`subtrack-backup-${isoDate(new Date())}.json`, 'application/json', JSON.stringify(state, null, 2)); toast('Backup exported'); },
  import: () => requireUnlock() && $('#importFile').click(),
  clear: () => {
    if (!requireUnlock() || !confirm('Delete ALL subscriptions and settings? This cannot be undone.')) return;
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

/* ---------- Boot ---------- */
$$('[data-nav]').forEach(nav => nav.innerHTML = PAGES.map(([r, i, label]) =>
  `<a href="#/${r}" data-route="${r}">${icon(i)}<span>${label}</span></a>`).join(''));
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });
paintLock();
render();                       // show saved data immediately
fetchRates().then(render);      // then refresh rates
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
