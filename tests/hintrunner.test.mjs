// The Hint button's work runs in a worker: what goes there and back is plain data, and an abandoned task never reports.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, compile, initialState } from '../js/logic.js';
import { applySets } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { describeHexStep, applyHexStep } from '../js/hexhint.js';
import { reliesOn } from '../js/hintstep.js';
import { rotated } from '../js/rotate.js';
import { runHintTask } from '../js/hintwork.js';
import { makeHintRunner } from '../js/hintrunner.js';

const root = new URL('..', import.meta.url).pathname;
const book = (id) => parseCsv(fs.readFileSync(`${root}data/${id}.csv`, 'utf8'));
/** As a worker does it: the task and the answer are each copied (structuredClone throws on anything that cannot be sent). */
const viaWorker = (task) => structuredClone(runHintTask(structuredClone(task)));
const explain = (P, res, firing, st) => explainStep(P, { rule: res.rule, tier: res.tier, weight: res.weight, sets: firing.sets, info: firing.info }, st);

test('a step worked out on copies explains the same as one worked out in place', () => {
  const eight = book('8x8'), wide = book('20x36')[0];
  const puzzles = [eight[0], eight[280], eight[399], book('bonus-zeros-8x8')[5], book('regional-symmetric-8x8')[200], rotated(wide, 'x')].map(compile);
  let relied = 0;
  for (const P of puzzles) {
    const st = initialState(P);
    for (let n = 0; n < 200; n++) {
      const here = runHintTask({ kind: 'step', P, st: structuredClone(st) });
      const there = viaWorker({ kind: 'step', P, st });
      assert.deepEqual(there, structuredClone(here), `${P.name} step ${n}`);
      if (there.kind !== 'step') break;
      const firing = there.res.firings[0];
      assert.deepEqual(explain(P, there.res, firing, there.st), explain(P, here.res, here.res.firings[0], here.st), `${P.name} step ${n}`);
      if (there.background.length) {
        const used = viaWorker({ kind: 'relies', P, st: there.st, rule: there.res.rule, firing, background: there.background });
        assert.deepEqual(used, structuredClone(reliesOn(P, here.st, here.res.rule, here.res.firings[0], here.background)));
        relied += used.length;
      }
      Object.assign(st, there.st);
      applySets(st, firing.sets);
    }
  }
  assert.ok(relied > 0, 'some step relied on a skipped fact');
});

test('a hex step survives the copy too', () => {
  const P = compile(book('hex-side-4')[40]), st = initialState(P), name = (i) => String(i);
  let steps = 0;
  for (; steps < 200; steps++) {
    const found = viaWorker({ kind: 'step', P, st });
    if (found.kind !== 'hexstep') { assert.equal(found.kind, 'stuck'); break; }
    assert.ok(describeHexStep(found.step, name).length);
    applyHexStep(st, found.step);
  }
  assert.ok(steps > 5);
});

// ---- the runner
function fakeWorkers() {
  const made = [];
  const createWorker = () => { const w = { sent: [], ended: false, postMessage(m) { this.sent.push(m); }, terminate() { this.ended = true; } }; made.push(w); return w; };
  return { made, createWorker };
}
const later = () => new Promise((r) => setTimeout(r, 120));

test('the answer comes back once, and an idle worker is used again', () => {
  const { made, createWorker } = fakeWorkers(), got = [];
  const r = makeHintRunner({ createWorker, runHere: () => assert.fail('not here') });
  r.run('a', (e, v) => got.push(v));
  made[0].onmessage({ data: { id: made[0].sent[0].id, result: 'A' } });
  made[0].onmessage({ data: { id: made[0].sent[0].id, result: 'A' } });
  r.cancel();
  r.run('b', (e, v) => got.push(v));
  made[0].onmessage({ data: { id: made[0].sent[1].id, error: 'boom' } });
  assert.deepEqual([got, made.length, made[0].ended, r.busy], [['A', undefined], 1, false, false]);
});

test('cancelling, or asking for something else, ends the busy worker and drops its answer', () => {
  const { made, createWorker } = fakeWorkers(), got = [];
  const r = makeHintRunner({ createWorker, runHere: () => assert.fail('not here') });
  r.run('a', () => got.push('a'));
  r.run('b', (e, v) => got.push(v));
  assert.deepEqual([made[0].ended, made.length], [true, 2]);
  made[0].onmessage({ data: { id: made[0].sent[0].id, result: 'A' } });
  r.cancel();
  made[1].onmessage({ data: { id: made[1].sent[0].id, result: 'B' } });
  assert.deepEqual([got, made[1].ended, r.busy], [[], true, false]);
});

test('without a usable worker the task runs on this thread, unless cancelled', async () => {
  const got = [];
  const none = makeHintRunner({ createWorker: () => { throw new Error('no workers'); }, runHere: (t) => t.toUpperCase() });
  none.run('a', (e, v) => got.push(v));
  await later();
  none.run('b', (e, v) => got.push(v)); none.cancel();
  await later();
  const { made, createWorker } = fakeWorkers();
  const broken = makeHintRunner({ createWorker, runHere: (t) => t.toUpperCase() });
  broken.run('c', (e, v) => got.push(v));
  made[0].onerror({ preventDefault() {} });               // its file would not load
  await later();
  broken.run('d', (e, v) => got.push(v));
  await later();
  assert.deepEqual([got, made.length, made[0].ended], [['A', 'C', 'D'], 1, true]);
});
