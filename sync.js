/* Google Drive sync: one JSON file in the app's private appDataFolder. */
const Sync = (() => {
  const ID_KEY = 'subtrack_gclient', TOKEN_KEY = 'subtrack_gtoken', LAST_KEY = 'subtrack_lastsync';
  const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
  const FILE = 'subtrack.json';
  const read = (store, k) => { try { return store.getItem(k) || ''; } catch { return ''; } };
  const write = (store, k, v) => { try { v ? store.setItem(k, v) : store.removeItem(k); } catch {} };

  let status = 'idle', error = '', busy = false, again = false, timer = 0, lastPayload = '', client = null, gsi = null;

  const clientId = () => read(localStorage, ID_KEY);
  function token() {
    try {
      const t = JSON.parse(read(sessionStorage, TOKEN_KEY));
      return t.exp > Date.now() ? t.value : '';
    } catch { return ''; }
  }
  const payload = () => JSON.stringify({
    subs: [...state.subs].sort((a, b) => a.id.localeCompare(b.id)),
    deleted: state.deleted, trash: state.trash,
    activity: state.activity.slice(0, 80),
    base: state.base, budget: state.budget, budgetCur: state.budgetCur,
    settingsAt: state.settingsAt
  });
  function set(s, msg = '') { status = s; error = msg; window.onSyncStatus?.(); }

  function loadGoogle() {
    return gsi ||= new Promise((ok, fail) => {
      const el = Object.assign(document.createElement('script'), {
        src: 'https://accounts.google.com/gsi/client', async: true
      });
      el.onload = ok;
      el.onerror = () => { gsi = null; el.remove(); fail(new Error('Could not load Google sign-in')); };
      document.head.append(el);
    });
  }

  function signIn() {
    if (!clientId()) return set('error', 'Add your Google client ID first');
    if (!window.google?.accounts?.oauth2) {
      loadGoogle().catch(e => set('error', e.message));
      return set('error', 'Google sign-in is still loading. Tap again in a moment.');
    }
    client = google.accounts.oauth2.initTokenClient({
      client_id: clientId(), scope: SCOPE,
      callback: r => {
        if (!r.access_token || !google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) {
          return set('error', 'Drive permission was not granted');
        }
        write(sessionStorage, TOKEN_KEY, JSON.stringify({
          value: r.access_token, exp: Date.now() + (r.expires_in - 60) * 1000
        }));
        run();
      },
      error_callback: () => set('error', 'Sign-in window was closed or blocked')
    });
    client.requestAccessToken();
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      ...options,
      headers: { Authorization: `Bearer ${token()}`, ...options.headers }
    });
    if (res.status === 401) { write(sessionStorage, TOKEN_KEY, ''); throw new Error('expired'); }
    if (!res.ok) throw new Error(`Google Drive error ${res.status}`);
    return res;
  }

  function merge(remote) {
    const r = normalize(remote);
    const deleted = { ...r.deleted };
    for (const [id, at] of Object.entries(state.deleted)) deleted[id] = Math.max(at, deleted[id] || 0);

    const subs = new Map(state.subs.map(s => [s.id, s]));
    for (const s of r.subs) if (!subs.has(s.id) || s.updatedAt > subs.get(s.id).updatedAt) subs.set(s.id, s);

    const trashMap = new Map();
    [...(state.trash || []), ...(r.trash || [])].forEach(t => {
      if (!t?.sub?.id) return;
      const prev = trashMap.get(t.sub.id);
      if (!prev || (t.deletedAt || 0) > (prev.deletedAt || 0)) trashMap.set(t.sub.id, t);
    });

    const actMap = new Map();
    [...(state.activity || []), ...(r.activity || [])].forEach(a => {
      if (!a?.id) return;
      actMap.set(a.id, a);
    });

    state.deleted = deleted;
    state.subs = [...subs.values()].filter(s => !(deleted[s.id] >= s.updatedAt));
    state.trash = [...trashMap.values()].sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0)).slice(0, 25);
    state.activity = [...actMap.values()].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 80);

    if (r.settingsAt > state.settingsAt) {
      Object.assign(state, {
        base: r.base, budget: r.budget, budgetCur: r.budgetCur, settingsAt: r.settingsAt
      });
    }
  }

  async function run() {
    if (!clientId() || !token()) return set('signin');
    if (busy) { again = true; return; }
    busy = true;
    set('syncing');
    try {
      const q = new URLSearchParams({
        spaces: 'appDataFolder', q: `name='${FILE}'`,
        fields: 'files(id)', orderBy: 'modifiedTime desc'
      });
      const { files } = await (await api(`https://www.googleapis.com/drive/v3/files?${q}`)).json();
      const before = payload();
      let remoteText = '';

      for (const f of files) {
        const text = await (await api(`https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`)).text();
        const data = JSON.parse(text);
        if (!Array.isArray(data.subs)) throw new Error('The Drive file is not a SubTrack file');
        merge(data);
        remoteText ||= text;
      }

      persist();
      if (typeof FileLink !== 'undefined' && FileLink.linked) {
        FileLink.writeFile(state).catch(() => {});
      }
      const body = payload();

      if (!files.length) {
        const b = 'subtrack' + crypto.randomUUID();
        await api('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
          method: 'POST',
          headers: { 'Content-Type': `multipart/related; boundary=${b}` },
          body: `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: FILE, parents: ['appDataFolder'] })}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`
        });
      } else if (body !== remoteText) {
        await api(`https://www.googleapis.com/upload/drive/v3/files/${files[0].id}?uploadType=media`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body
        });
      }

      lastPayload = body;
      write(localStorage, LAST_KEY, String(Date.now()));
      set('ok');
      if (body !== before) window.onSyncData?.();
    } catch (e) {
      if (e.message === 'expired') set('signin');
      else set('error', navigator.onLine ? e.message : 'You are offline');
    } finally {
      busy = false;
      if (again) { again = false; changed(); }
    }
  }

  function changed() {
    if (!clientId() || payload() === lastPayload) return;
    clearTimeout(timer);
    timer = setTimeout(run, 1500);
  }

  return {
    clientId, run, signIn, changed,
    connected: () => !!clientId(),
    get status() { return status === 'idle' && !token() ? 'signin' : status; },
    get error() { return error; },
    lastSync: () => +read(localStorage, LAST_KEY) || 0,
    configure(id) {
      write(localStorage, ID_KEY, id);
      loadGoogle().catch(e => set('error', e.message));
      set('signin');
    },
    disconnect() {
      clearTimeout(timer);
      if (token()) window.google?.accounts?.oauth2?.revoke(token(), () => {});
      [[sessionStorage, TOKEN_KEY], [localStorage, ID_KEY], [localStorage, LAST_KEY]]
        .forEach(([s, k]) => write(s, k, ''));
      lastPayload = '';
      set('idle');
    },
    start() {
      if (!clientId()) return;
      loadGoogle().catch(() => {});
      if (token()) run();
    }
  };
})();
