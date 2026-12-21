/* ============================================================
   SubTrack — multi-page app (hash router + localStorage)
   ============================================================ */

const LS_KEY = 'subtrack_v2';
const BASE_CURRENCIES = ['MYR','USD','EUR','GBP','SGD','JPY','INR','AUD'];
const CURRENCIES = ['USD','EUR','GBP','MYR','SGD','JPY','INR','AUD','CAD','CHF','CNY','KRW'];

let state = load();
const COLORS = ['#4f8cff','#f97066','#f5a524','#2fbf71','#a78bfa','#22b8cf','#f472b6','#94a3b8'];

/* ---------- Persistence ---------- */
function emptyState() { return { subs: [], rates: {}, ratesBase: '', ratesUpdatedAt: 0, base: 'MYR' }; }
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
    notes: String(s.notes || '')
  };
}
function normalize(s) {
  const out = { ...emptyState(), ...(s || {}) };
  out.subs = (Array.isArray(out.subs) ? out.subs : []).map(cleanSub).filter(Boolean);
  if (!BASE_CURRENCIES.includes(out.base)) out.base = 'MYR';
  if (!out.ratesBase && out.rates?.[out.base] === 1) out.ratesBase = out.base;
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

/* ---------- Utils ---------- */
const $  = (sel, root=document) => root.querySelector(sel);
const $$ = (sel, root=document) => [...root.querySelectorAll(sel)];

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}
function toast(msg, actionLabel, onAction) {
  const t = $('#toast');
  t.textContent = msg;
  if (actionLabel) {
    const b = Object.assign(document.createElement('button'), { textContent: actionLabel });
    b.onclick = () => { t.classList.remove('show'); onAction(); };
    t.append(b);
  }
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), actionLabel ? 6000 : 2200);
}
function fmt(amount, cur = state.base) {
  return new Intl.NumberFormat(undefined, {
    style: 'currency', currency: cur, maximumFractionDigits: 2
  }).format(amount);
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

/* ---------- Router ---------- */
const ROUTES = ['dashboard', 'subscriptions', 'insights', 'settings'];

function router() {
  const hash = location.hash.replace('#/', '') || 'dashboard';
  const route = ROUTES.includes(hash) ? hash : 'dashboard';

  document.title = `${route[0].toUpperCase() + route.slice(1)} — SubTrack`;
  window.scrollTo(0, 0);
  ROUTES.forEach(r => {
    const page = $(`#page-${r}`);
    if (page) page.hidden = r !== route;
  });
  $$('[data-route]').forEach(a => {
    const on = a.dataset.route === route;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });

  renderRoute(route);
}

function renderRoute(route) {
  if (route === 'dashboard')     renderDashboard();
  if (route === 'subscriptions') renderSubscriptions();
  if (route === 'insights')      renderInsights();
  if (route === 'settings')      renderSettings();
}

/* ============================================================
   DASHBOARD
   ============================================================ */
function categoryTotals() {
  const by = {};
  state.subs.forEach(s => by[s.category] = (by[s.category] || 0) + monthlyCost(s));
  return Object.entries(by).sort((a, b) => b[1] - a[1]);
}

function renderDashboard() {
  const subs = state.subs;
  $('#dashEmpty').hidden = subs.length > 0;
  $('#dashContent').hidden = !subs.length;
  const missing = subs.filter(s => toBase(s.amount, s.currency) === null).length;
  $('#dashSubtitle').textContent = missing
    ? `${missing} subscription${missing === 1 ? '' : 's'} left out of totals: no exchange rate yet. Connect to the internet and reload.`
    : new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  if (!subs.length) return;

  const monthly = subs.reduce((t, s) => t + monthlyCost(s), 0);
  $('#kpiMonthly').textContent = fmt(monthly);
  $('#kpiMonthlySub').textContent = `${subs.length} active subscription${subs.length === 1 ? '' : 's'}`;
  $('#kpiYearly').textContent = fmt(monthly * 12);

  /* Every charge within 30 days, including repeats of daily/weekly ones */
  let due = 0, charges = 0;
  const upcoming = [];
  subs.forEach(s => {
    const next = nextPayment(s.startDate, s.cycle);
    if (daysUntil(next) > 30) return;
    upcoming.push({ ...s, next });
    const start = parseDate(s.startDate);
    for (let n = 0, d = start; daysUntil(d) <= 30; d = occurrence(start, s.cycle, ++n)) {
      if (d >= startOfToday()) { due += toBase(s.amount, s.currency) ?? 0; charges++; }
    }
  });
  upcoming.sort((a, b) => a.next - b.next);
  $('#kpiDue').textContent = fmt(due);
  $('#kpiDueSub').textContent = `${charges} payment${charges === 1 ? '' : 's'}`;
  $('#upcomingBadge').textContent = upcoming.length;

  $('#upcomingList').innerHTML = upcoming.length ? upcoming.map(s => {
    const d = daysUntil(s.next);
    return `
      <li><button class="row-btn" data-action="edit" data-id="${s.id}">
        ${avatar(s.name)}
        <span class="grow"><strong>${escapeHtml(s.name)}</strong><span class="muted">${shortDate(s.next)} · ${s.cycle}</span></span>
        <span class="end"><strong>${money(s)}</strong><span class="${d <= 7 ? 'due' : 'muted'}">${dueLabel(d)}</span></span>
      </button></li>`;
  }).join('') : `<li class="empty">Nothing due in the next 30 days.</li>`;

  drawDonut(categoryTotals(), monthly);
}

function drawDonut(entries, total) {
  let offset = 0;
  const arcs = entries.map(([, v], i) => {
    const pct = total ? v / total * 100 : 0;
    const arc = `<circle r="15.915" cx="21" cy="21" stroke="${COLORS[i % COLORS.length]}" stroke-dasharray="${pct} ${100 - pct}" stroke-dashoffset="${25 - offset}"/>`;
    offset += pct;
    return arc;
  }).join('');
  $('#dashChart').innerHTML = `
    <div class="donut-wrap">
      <svg class="donut" viewBox="0 0 42 42" aria-hidden="true">${arcs}</svg>
      <ul class="legend">${entries.map(([k, v], i) => `
        <li><i style="background:${COLORS[i % COLORS.length]}"></i><span class="grow">${escapeHtml(k)}</span><span>${fmt(v)}</span></li>`).join('')}
      </ul>
    </div>`;
}

/* ============================================================
   SUBSCRIPTIONS
   ============================================================ */
function renderSubscriptions() {
  /* Populate category filter */
  const cats = [...new Set(state.subs.map(s => s.category))].sort();
  const filter = $('#filterCat');
  const current = filter.value;
  filter.innerHTML = `<option value="">All categories</option>` +
    cats.map(c => `<option ${c === current ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('');

  /* Apply search / filter / sort */
  const q = $('#search').value.trim().toLowerCase();
  const cat = filter.value;
  const sort = $('#sortBy').value;

  let list = state.subs.filter(s =>
    (!q || s.name.toLowerCase().includes(q)) &&
    (!cat || (s.category || 'Other') === cat)
  );

  if (sort === 'name')   list.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === 'amount') list.sort((a, b) => monthlyCost(b) - monthlyCost(a));
  if (sort === 'next')   list.sort((a, b) => nextPayment(a.startDate, a.cycle) - nextPayment(b.startDate, b.cycle));

  $('.toolbar').hidden = !state.subs.length;
  const grid = $('#subsList');
  if (!list.length) {
    grid.innerHTML = state.subs.length ? `
      <div class="card empty full">
        <p>Nothing matches your search or filter.</p>
        <button class="btn ghost" data-action="reset">Clear filters</button>
      </div>` : `
      <div class="card empty full">
        <p>No subscriptions yet.</p>
        <button class="btn primary" data-action="add">Add your first subscription</button>
      </div>`;
    return;
  }

  grid.innerHTML = list.map(s => {
    const next = nextPayment(s.startDate, s.cycle);
    const d = daysUntil(next);
    const extra = [];
    if (s.currency !== state.base) extra.push(`${fmt(s.amount, s.currency)}`);
    if (s.cycle !== 'monthly') extra.push(`≈ ${fmt(monthlyCost(s))}/month`);
    return `
      <article class="sub-card">
        <div class="sub-top">
          ${avatar(s.name)}
          <div class="grow">
            <div class="sub-name">${escapeHtml(s.name)}</div>
            <span class="chip">${escapeHtml(s.category)}</span>
          </div>
        </div>
        <div>
          <div class="sub-amount">${money(s)} <span class="muted">/ ${{daily:'day',weekly:'week',monthly:'month',yearly:'year'}[s.cycle]}</span></div>
          <div class="muted">${extra.join(' · ') || '&nbsp;'}</div>
        </div>
        ${s.notes ? `<div class="notes muted">${escapeHtml(s.notes)}</div>` : ''}
        <div class="sub-meta">
          <span>Next: ${shortDate(next)}</span>
          <span class="${d <= 7 ? 'due' : ''}">${dueLabel(d)}</span>
        </div>
        <div class="sub-actions">
          <button class="btn ghost" data-action="edit" data-id="${s.id}" aria-label="Edit ${escapeHtml(s.name)}">Edit</button>
          <button class="btn danger" data-action="delete" data-id="${s.id}" aria-label="Delete ${escapeHtml(s.name)}">Delete</button>
        </div>
      </article>`;
  }).join('');
}

/* ============================================================
   INSIGHTS
   ============================================================ */
function renderInsights() {
  const entries = categoryTotals();
  const total = entries.reduce((t, [, v]) => t + v, 0);
  const max = entries[0]?.[1] || 1;
  $('#insightsBreakdown').innerHTML = entries.length ? `
    <h2>Monthly cost by category</h2>
    <ul class="bars">${entries.map(([k, v], i) => `
      <li>
        <div class="bar-head"><span>${escapeHtml(k)}</span><span>${fmt(v)} <span class="muted">${total ? Math.round(v / total * 100) : 0}%</span></span></div>
        <div class="track"><div style="width:${v / max * 100}%;background:${COLORS[i % COLORS.length]}"></div></div>
      </li>`).join('')}
    </ul>` : `<div class="empty">No data yet.<br><button class="btn primary" data-action="add">Add subscription</button></div>`;
}

/* ============================================================
   SETTINGS
   ============================================================ */
function renderSettings() {
  const sel = $('#baseCurrency');
  sel.innerHTML = BASE_CURRENCIES.map(c =>
    `<option ${c === state.base ? 'selected' : ''}>${c}</option>`).join('');
  const info = () => $('#rateInfo').textContent = state.ratesBase === state.base && state.ratesUpdatedAt
    ? `Exchange rates updated ${new Date(state.ratesUpdatedAt).toLocaleString()}`
    : 'Exchange rates not loaded yet.';
  info();
  sel.onchange = async () => {
    state.base = sel.value;
    save();
    await fetchRates(true);
    info();
    toast(`Base currency set to ${state.base}`);
  };

  const theme = $('#themeSelect');
  theme.value = document.documentElement.dataset.theme || '';
  theme.onchange = () => {
    if (theme.value) document.documentElement.dataset.theme = theme.value;
    else delete document.documentElement.dataset.theme;
    try { localStorage.setItem('subtrack_theme', theme.value); } catch {}
  };
}

/* ============================================================
   MODAL (add / edit)
   ============================================================ */
const PRESETS = [['Netflix','Entertainment'],['Spotify','Music'],['YouTube Premium','Entertainment'],['iCloud+','Cloud'],['Internet','Utilities'],['Gym','Health']];
$('#presets').addEventListener('click', e => {
  const b = e.target.closest('[data-preset]');
  if (!b) return;
  const [name, category] = PRESETS[b.dataset.preset];
  const form = $('#subForm');
  form.name.value = name;
  form.category.value = category;
  form.amount.focus();
});

function openDialog(sub = null) {
  const dlg = $('#subDialog');
  const form = $('#subForm');
  $('#dialogTitle').textContent = sub ? 'Edit subscription' : 'Add subscription';
  $('#dialogCurrency').innerHTML = CURRENCIES.map(c =>
    `<option ${((sub && sub.currency) || state.base) === c ? 'selected' : ''}>${c}</option>`).join('');

  form.id.value       = sub?.id || '';
  form.name.value     = sub?.name || '';
  form.amount.value   = sub?.amount ?? '';
  form.currency.value = sub?.currency || state.base;
  form.cycle.value    = sub?.cycle || 'monthly';
  form.startDate.value = isoDate(sub ? nextPayment(sub.startDate, sub.cycle) : new Date());
  /* Keep the original anchor date unless the user changes the field */
  form.startDate.dataset.shown = form.startDate.value;
  form.startDate.dataset.anchor = sub?.startDate || '';
  form.category.value = sub?.category || '';
  form.notes.value    = sub?.notes || '';

  $('#catList').innerHTML = [...new Set(['Entertainment','Music','Tools','Cloud','Utilities','Health', ...state.subs.map(s => s.category)])]
    .map(c => `<option value="${escapeHtml(c)}"></option>`).join('');
  $('#presets').hidden = !!sub;
  $('#presets').innerHTML = PRESETS.map(([n], i) => `<button type="button" data-preset="${i}">${n}</button>`).join('');

  dlg.showModal();
  if (matchMedia('(pointer: fine)').matches) form.name.focus();
}

$('#subForm').addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target;
  const existingId = f.id.value;
  const data = {
    id: existingId || crypto.randomUUID(),
    name: f.name.value.trim(),
    amount: parseFloat(f.amount.value),
    currency: f.currency.value,
    cycle: f.cycle.value,
    startDate: f.startDate.value === f.startDate.dataset.shown && f.startDate.dataset.anchor
      ? f.startDate.dataset.anchor : f.startDate.value,
    category: f.category.value.trim() || 'Other',
    notes: f.notes.value.trim()
  };

  if (!data.name) { f.name.value = ''; f.name.reportValidity(); return; }

  if (existingId) {
    const i = state.subs.findIndex(s => s.id === existingId);
    if (i >= 0) state.subs[i] = data;
    toast('Subscription updated');
  } else {
    state.subs.push(data);
    toast('Subscription added');
  }
  save();
  $('#subDialog').close();
  renderRoute(currentRoute());
});

/* Close dialog buttons */
$('#subDialog').addEventListener('click', e => {
  if (e.target === e.currentTarget || e.target.closest('[data-close]')) $('#subDialog').close();
});

/* ============================================================
   GLOBAL EVENT DELEGATION
   ============================================================ */
document.addEventListener('click', e => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;

  if (action === 'add') openDialog();
  if (action === 'edit') {
    const sub = state.subs.find(s => s.id === btn.dataset.id);
    if (sub) openDialog(sub);
  }
  if (action === 'reset') {
    $('#search').value = '';
    $('#filterCat').value = '';
    renderSubscriptions();
  }
  if (action === 'delete') {
    const i = state.subs.findIndex(s => s.id === btn.dataset.id);
    if (i < 0) return;
    const [removed] = state.subs.splice(i, 1);
    save();
    renderRoute(currentRoute());
    toast(`${removed.name} deleted`, 'Undo', () => {
      state.subs.splice(i, 0, removed);
      save();
      renderRoute(currentRoute());
    });
  }
});

/* Filters on subscriptions page */
['search', 'sortBy', 'filterCat'].forEach(id => {
  const el = document.getElementById(id);
  if (el) el.addEventListener('input', () => renderSubscriptions());
});

/* Export / Import / Clear */
$('#exportBtn')?.addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), {
    href: url, download: `subtrack-backup-${new Date().toISOString().slice(0,10)}.json`
  });
  a.click();
  URL.revokeObjectURL(url);
  toast('Backup exported');
});

$('#importBtn')?.addEventListener('click', () => $('#importFile').click());
$('#importFile')?.addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!Array.isArray(data.subs)) throw new Error('Invalid file');
      if (state.subs.length && !confirm(`Replace your ${state.subs.length} current subscriptions with this backup?`)) return;
      state = normalize({ ...state, ...data });
      save();
      fetchRates().then(() => renderRoute(currentRoute()));
      toast('Backup imported');
      renderRoute(currentRoute());
    } catch {
      toast('Import failed — invalid JSON');
    }
  };
  reader.readAsText(file);
  e.target.value = '';
});

$('#clearBtn')?.addEventListener('click', () => {
  if (!confirm('Delete ALL subscriptions and settings? This cannot be undone.')) return;
  state = emptyState();
  save();
  toast('All data cleared');
  renderRoute(currentRoute());
});

/* ============================================================
   BOOT
   ============================================================ */
function currentRoute() {
  const h = location.hash.replace('#/', '') || 'dashboard';
  return ROUTES.includes(h) ? h : 'dashboard';
}

async function boot() {
  if (!location.hash) location.hash = '#/dashboard';
  window.addEventListener('hashchange', router);
  router();   // show saved data immediately, refresh rates after
  fetchRates().then(() => renderRoute(currentRoute()));

  /* Register service worker (PWA) */
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
boot();