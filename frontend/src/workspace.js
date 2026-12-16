// A read/write transaction serializes simultaneous first visits in different tabs.
// Only release the credential once the browser confirms it has been persisted.
function openCredential() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('atlas-workspace', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('credentials');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('credentials', 'readwrite');
      const store = tx.objectStore('credentials');
      const read = store.get('workspace');
      let secret;
      read.onsuccess = () => {
        secret = read.result;
        if (secret === undefined) {
          secret = Array.from(crypto.getRandomValues(new Uint8Array(32)),
            byte => byte.toString(16).padStart(2, '0')).join('');
          store.add(secret, 'workspace');
        }
        if (!/^[a-f0-9]{64}$/.test(secret)) tx.abort();
      };
      tx.oncomplete = () => resolve(secret);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}

let credential;
export async function authorization() {
  try {
    credential ??= openCredential();
    return 'Bearer ' + await credential;
  } catch {
    credential = undefined;
    throw new Error('Atlas needs browser storage to open your workspace. Allow site data and try again.');
  }
}
