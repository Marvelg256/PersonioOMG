(() => {
  const DATABASE_NAME = 'personiomg.local';
  const DATABASE_VERSION = 1;
  const SNAPSHOT_STORE = 'snapshots';
  const SNAPSHOT_ID = 'primary';
  const PREVIOUS_ID = 'previous';
  const COMPRESS_FROM_BYTES = 4096;
  const MIN_SAVINGS_RATIO = 0.92;
  let databasePromise;
  let writeQueue = Promise.resolve();
  let revision = 0;

  function openDatabase() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in globalThis)) {
        reject(new Error('This browser does not support on-device database storage.'));
        return;
      }
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(SNAPSHOT_STORE)) database.createObjectStore(SNAPSHOT_STORE, { keyPath: 'id' });
      };
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => database.close();
        resolve(database);
      };
      request.onerror = () => reject(request.error || new Error('Could not open the on-device database.'));
      request.onblocked = () => reject(new Error('Close other PersonioOMG tabs, then reload to open your saved data.'));
    });
    return databasePromise;
  }

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('The database request failed.'));
    });
  }

  function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error || new Error('The database transaction was interrupted.'));
      transaction.onerror = () => reject(transaction.error || new Error('The database transaction failed.'));
    });
  }

  async function encodeSnapshot(json) {
    const rawBytes = new TextEncoder().encode(json);
    let payload = json;
    let format = 'json-v1';
    let storedBytes = rawBytes.byteLength;

    if (rawBytes.byteLength >= COMPRESS_FROM_BYTES && 'CompressionStream' in globalThis && 'DecompressionStream' in globalThis) {
      try {
        const stream = new Blob([rawBytes]).stream().pipeThrough(new CompressionStream('gzip'));
        const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
        if (compressed.byteLength < rawBytes.byteLength * MIN_SAVINGS_RATIO) {
          payload = compressed;
          storedBytes = compressed.byteLength;
          format = 'gzip-json-v1';
        }
      } catch (error) {
        console.info('Lossless compression was unavailable; saving the original JSON.', error);
      }
    }
    return { id: SNAPSHOT_ID, format, payload, rawBytes: rawBytes.byteLength, storedBytes, savedAt: new Date().toISOString() };
  }

  async function decodeSnapshot(record) {
    if (!record || typeof record.format !== 'string') throw new Error('The saved data format is not recognized. The stored copy has been left untouched.');
    let json;
    if (record.format === 'json-v1') {
      json = typeof record.payload === 'string' ? record.payload : new TextDecoder().decode(record.payload);
    } else if (record.format === 'gzip-json-v1') {
      if (!('DecompressionStream' in globalThis)) throw new Error('This browser cannot open the compressed saved data. Update the browser, then reload; the stored copy has been left untouched.');
      const stream = new Blob([record.payload]).stream().pipeThrough(new DecompressionStream('gzip'));
      json = await new Response(stream).text();
    } else {
      throw new Error('The saved data version is not recognized. The stored copy has been left untouched.');
    }
    const state = JSON.parse(json);
    if (!state || typeof state !== 'object' || !Array.isArray(state.items)) throw new Error('The saved commitments could not be validated. The stored copy has been left untouched.');
    return { state, json };
  }

  async function readRecord(database, id = SNAPSHOT_ID) {
    const transaction = database.transaction(SNAPSHOT_STORE, 'readonly');
    const done = transactionDone(transaction);
    const record = await requestResult(transaction.objectStore(SNAPSHOT_STORE).get(id));
    await done;
    return record;
  }

  async function writeRecord(database, record, expected, { recovery = false } = {}) {
    const transaction = database.transaction(SNAPSHOT_STORE, 'readwrite');
    const done = transactionDone(transaction);
    const store = transaction.objectStore(SNAPSHOT_STORE);
    let conflict = false;
    let nextRevision;
    const request = store.get(SNAPSHOT_ID);
    request.onsuccess = () => {
      const current = request.result;
      const currentRevision = current?.revision || 0;
      if (currentRevision !== expected) {
        conflict = true;
        transaction.abort();
        return;
      }
      nextRevision = currentRevision + 1;
      if (current && !recovery) store.put({ ...current, id: PREVIOUS_ID });
      if (current && recovery) store.put({ ...current, id: 'before-recovery' });
      store.put({ ...record, id: SNAPSHOT_ID, revision: nextRevision });
    };
    try { await done; }
    catch (error) {
      if (conflict) throw new Error('Another PersonioOMG tab changed your data. Export any unsaved work, then reload this tab.');
      throw error;
    }
    return nextRevision;
  }

  async function saveSnapshot(json) {
    const record = await encodeSnapshot(json);
    const database = await openDatabase();
    // Verify the encoded payload before replacing the confirmed snapshot.
    const decoded = await decodeSnapshot(record);
    if (decoded.json !== json) throw new Error('The prepared copy did not match. Your saved copy is unchanged.');
    revision = await writeRecord(database, record, revision);
    return { rawBytes: record.rawBytes, storedBytes: record.storedBytes, compressed: record.format === 'gzip-json-v1' };
  }

  async function load({ legacyKey, fallback }) {
    const database = await openDatabase();
    const existing = await readRecord(database);
    if (existing) {
      revision = existing.revision || 0;
      const decoded = await decodeSnapshot(existing);
      return { state: decoded.state, migrated: false, rawBytes: existing.rawBytes, storedBytes: existing.storedBytes, compressed: existing.format === 'gzip-json-v1' };
    }

    const legacyJson = localStorage.getItem(legacyKey);
    const json = legacyJson === null ? JSON.stringify(fallback) : legacyJson;
    let state;
    try {
      state = JSON.parse(json);
    } catch {
      throw new Error('PersonioOMG could not read the existing saved copy. It has not been replaced or removed.');
    }
    if (!state || typeof state !== 'object' || !Array.isArray(state.items)) {
      throw new Error('PersonioOMG could not validate the existing saved copy. It has not been replaced or removed.');
    }

    const saved = await saveSnapshot(json);
    const verified = await readRecord(database);
    const decoded = await decodeSnapshot(verified);
    if (decoded.json !== json) throw new Error('The existing saved copy could not be verified in the new database. The old copy has been kept.');
    if (legacyJson !== null) localStorage.removeItem(legacyKey);
    return { state: decoded.state, migrated: legacyJson !== null, rawBytes: saved.rawBytes, storedBytes: saved.storedBytes, compressed: saved.compressed };
  }

  function save(json) {
    const operation = writeQueue.catch(() => {}).then(() => saveSnapshot(json));
    writeQueue = operation;
    return operation;
  }

  async function recoverPrevious(source = PREVIOUS_ID) {
    if (![PREVIOUS_ID, 'before-recovery'].includes(source)) throw new Error('Unsupported recovery copy.');
    const database = await openDatabase();
    const current = await readRecord(database);
    const previous = await readRecord(database, source);
    if (!previous) throw new Error('No previous local copy is available.');
    const decoded = await decodeSnapshot(previous);
    const replacement = await encodeSnapshot(decoded.json);
    revision = await writeRecord(database, replacement, current?.revision || 0, { recovery: true });
    return decoded.state;
  }

  globalThis.PersonioStorage = Object.freeze({ load, save, recoverPrevious });
})();
