// A write to storage that fails is said once.
import test from 'node:test';
import assert from 'node:assert/strict';

const shown = [], data = new Map();
let full = false, listeners = 0;
const warning = { set hidden(v) { shown.push(v); } };
globalThis.document = { getElementById: (id) => (id === 'save-warning' ? warning : { addEventListener: () => { listeners++; } }) };
globalThis.localStorage = {
  getItem: (k) => data.get(k) ?? null,
  setItem: (k, v) => { if (full) throw new Error('QuotaExceededError'); data.set(k, v); },
  removeItem: (k) => data.delete(k),
};
const { store } = await import('../js/dom.js');

test('saving works quietly, and the first failed write shows the warning once', () => {
  store.set('a', '1');
  assert.deepEqual([store.get('a'), shown], ['1', []]);
  full = true;
  assert.equal(store.trySet('b', '2'), false);
  assert.deepEqual(shown, [], 'trySet leaves the telling to its caller');
  store.set('b', '2'); store.set('c', '3');
  assert.deepEqual([shown, listeners], [[false], 1]);
});
