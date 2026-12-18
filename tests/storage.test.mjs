import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { IDBFactory } from 'fake-indexeddb';

const source = await readFile(new URL('../storage.js', import.meta.url), 'utf8');
function tab(database, legacy = new Map()) {
  const context = vm.createContext({
    indexedDB: database, TextEncoder, TextDecoder, Blob, Response, CompressionStream, DecompressionStream,
    console, localStorage: {
      getItem: (key) => legacy.get(key) ?? null,
      removeItem: (key) => legacy.delete(key)
    }
  });
  vm.runInContext(source, context);
  return context.PersonioStorage;
}
const state = (title) => ({ items: [{ id: 'one', title, type: 'action', state: 'open' }], reflection: '' });
const plain = (value) => JSON.parse(JSON.stringify(value));

test('legacy migration, previous copy and recovery survive reopening', async () => {
  const db = new IDBFactory();
  const legacy = new Map([['legacy', JSON.stringify(state('Original'))]]);
  const first = tab(db, legacy);
  assert.equal((await first.load({ legacyKey: 'legacy' })).migrated, true);
  assert.equal(legacy.has('legacy'), false);
  await first.save(JSON.stringify(state('Updated')));
  const reopened = tab(db);
  assert.equal((await reopened.load({})).state.items[0].title, 'Updated');
  assert.equal((await reopened.recoverPrevious()).items[0].title, 'Original');
  assert.equal((await reopened.recoverPrevious('before-recovery')).items[0].title, 'Updated');
  assert.deepEqual(plain((await tab(db).load({})).state), state('Updated'));
});

test('stale tabs cannot overwrite a newer snapshot', async () => {
  const db = new IDBFactory();
  const first = tab(db), second = tab(db);
  await first.load({ legacyKey: 'legacy', fallback: state('Original') });
  await second.load({});
  await first.save(JSON.stringify(state('Newer')));
  await assert.rejects(second.save(JSON.stringify(state('Stale'))), /Another PersonioOMG tab/);
  assert.equal((await tab(db).load({})).state.items[0].title, 'Newer');
});

test('compressed history remains complete after save and reopen', async () => {
  const db = new IDBFactory();
  const storage = tab(db);
  await storage.load({ legacyKey: 'legacy', fallback: state('Original') });
  const large = { ...state('History'), reflection: 'A private reflection. '.repeat(1000) };
  const result = await storage.save(JSON.stringify(large));
  assert.equal(result.compressed, true);
  assert.deepEqual(plain((await tab(db).load({})).state), large);
});

test('invalid legacy data is retained', async () => {
  const legacy = new Map([['legacy', '{broken']]);
  await assert.rejects(tab(new IDBFactory(), legacy).load({ legacyKey: 'legacy' }), /could not read/);
  assert.equal(legacy.get('legacy'), '{broken');
});
