// On-device storage (IndexedDB). Messages live here, not on the server.
// The device's private keys are stored as non-extractable CryptoKey objects:
// a script can use them on this device but can never read their bytes out.

const DB = 'kovo', VER = 1;
let dbp;
function db() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('kv');
      const m = d.createObjectStore('msgs', { keyPath: 'id' });
      m.createIndex('chat', ['chat', 'ts']);
      d.createObjectStore('chats', { keyPath: 'id' });
      d.createObjectStore('peers', { keyPath: 'id' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function store(name, mode = 'readonly') { return (await db()).transaction(name, mode).objectStore(name); }

export const kvGet = async (k) => req((await store('kv')).get(k));
export const kvSet = async (k, v) => req((await store('kv', 'readwrite')).put(v, k));
export const kvDel = async (k) => req((await store('kv', 'readwrite')).delete(k));

export const putMsg = async (m) => req((await store('msgs', 'readwrite')).put(m));
export const getMsg = async (id) => req((await store('msgs')).get(id));
export async function chatMsgs(chat, limit = 200) {
  const idx = (await store('msgs')).index('chat');
  const range = IDBKeyRange.bound([chat, 0], [chat, Infinity]);
  return new Promise((resolve, reject) => {
    const out = [];
    const c = idx.openCursor(range, 'prev');
    c.onsuccess = () => {
      const cur = c.result;
      if (!cur || out.length >= limit) return resolve(out.reverse());
      out.push(cur.value); cur.continue();
    };
    c.onerror = () => reject(c.error);
  });
}

// The call history: the call entries kept in the conversations, newest first.
export async function callMsgs(limit = 150) {
  const all = await req((await store('msgs')).getAll());
  return all.filter((m) => m.t === 'call').sort((a, b) => b.ts - a.ts).slice(0, limit);
}

export const putChat = async (c) => req((await store('chats', 'readwrite')).put(c));
export const getChat = async (id) => req((await store('chats')).get(id));
export const allChats = async () => req((await store('chats')).getAll());

export const putPeer = async (p) => req((await store('peers', 'readwrite')).put(p));
export const getPeer = async (id) => req((await store('peers')).get(id));

export async function wipe() {
  (await db()).close();
  dbp = null;
  await new Promise((r) => { const x = indexedDB.deleteDatabase(DB); x.onsuccess = x.onerror = x.onblocked = () => r(); });
}
