// Hands pictures from one page to another (AI Draw -> the studio) through
// IndexedDB: a layered picture is a few MB, far past sessionStorage's quota.
(() => {
  const DB_NAME = 'aura-handoff';
  const STORE = 'kv';
  const KEY = 'import';
  const MAX_AGE_MS = 10 * 60 * 1000;   // a hand-off nobody picked up shouldn't surprise anyone later

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function run(mode, action) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    });
  }

  window.AuraHandoff = {
    // Rejects if the browser won't store it; the caller decides what to tell the user.
    put: (value) => run('readwrite', (store) => store.put({ ...value, at: Date.now() }, KEY)),

    // Returns the waiting hand-off once (and clears it), or null.
    async take() {
      try {
        const value = await run('readonly', (store) => store.get(KEY));
        if (!value) return null;
        await run('readwrite', (store) => store.delete(KEY));
        return Date.now() - value.at < MAX_AGE_MS ? value : null;
      } catch (e) {
        return null;
      }
    }
  };
})();
