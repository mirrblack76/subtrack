/* SubTrack FileLink — links a local JSON file via the File System Access API. */
const FileLink = (() => {
  const DB_NAME = 'subtrack_fs_v1';
  const STORE = 'handles';
  const KEY = 'data';
  let handle = null;
  let pendingResume = null;
  let writeQueue = Promise.resolve();

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) {
          req.result.createObjectStore(STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet() {
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch { return null; }
  }

  async function idbSet(v) {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        if (v == null) tx.objectStore(STORE).delete(KEY);
        else tx.objectStore(STORE).put(v, KEY);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch {}
  }

  const supported = () =>
    'showSaveFilePicker' in window && 'showOpenFilePicker' in window;

  async function verifyPerm(h, mode = 'readwrite') {
    try {
      const opts = { mode };
      if ((await h.queryPermission(opts)) === 'granted') return true;
      if ((await h.requestPermission(opts)) === 'granted') return true;
    } catch {}
    return false;
  }

  async function pickNew() {
    if (!supported()) {
      throw new Error('File System Access API is not supported in this browser. Please use Chrome or Edge.');
    }
    const h = await window.showSaveFilePicker({
      suggestedName: 'subtrack-data.json',
      types: [{ description: 'SubTrack JSON', accept: { 'application/json': ['.json'] } }]
    });
    handle = h;
    await idbSet(h);
    pendingResume = null;
    return h;
  }

  async function pickExisting() {
    if (!supported()) {
      throw new Error('File System Access API is not supported in this browser. Please use Chrome or Edge.');
    }
    const [h] = await window.showOpenFilePicker({
      types: [{ description: 'SubTrack JSON', accept: { 'application/json': ['.json'] } }],
      multiple: false
    });
    handle = h;
    await idbSet(h);
    pendingResume = null;
    return h;
  }

  async function readFile() {
    if (!handle) throw new Error('No file is currently linked.');
    const file = await handle.getFile();
    if (!file.size) return null;
    return JSON.parse(await file.text());
  }

  async function writeFile(data) {
    if (!handle) throw new Error('No file is currently linked.');
    const p = writeQueue.then(async () => {
      const w = await handle.createWritable();
      await w.write(JSON.stringify(data, null, 2));
      await w.close();
    });
    writeQueue = p.catch(() => {});
    return p;
  }

  async function tryResume() {
    const stored = await idbGet();
    if (!stored) return false;
    try {
      const p = await stored.queryPermission({ mode: 'readwrite' });
      if (p === 'granted') { handle = stored; return true; }
      pendingResume = stored;
      return false;
    } catch {
      pendingResume = stored;
      return false;
    }
  }

  async function resumeWithGesture() {
    if (!pendingResume) return false;
    const ok = await verifyPerm(pendingResume);
    if (!ok) return false;
    handle = pendingResume;
    pendingResume = null;
    return true;
  }

  async function unlink() {
    handle = null;
    pendingResume = null;
    await idbSet(null);
  }

  return {
    get supported() { return supported(); },
    get linked() { return !!handle; },
    get name() { return handle?.name || ''; },
    get hasPendingResume() { return !!pendingResume; },
    get pendingName() { return pendingResume?.name || ''; },
    pickNew, pickExisting, tryResume, resumeWithGesture,
    readFile, writeFile, unlink
  };
})();
