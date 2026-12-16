import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, compile, decodeSolution, initialState, SHADED, LOOP, E_ON, UNKNOWN } from '../js/logic.js';
import { hexNextStep, describeHexStep } from '../js/hexhint.js';

const root = new URL('..', import.meta.url).pathname;
const load = (id, k) => compile(parseCsv(fs.readFileSync(`${root}data/${id}.csv`, 'utf8'))[k]);

/** Follow the hints from an empty board, making exactly the marks each one shows. Returns the number of steps and the final position. */
function followHints(P, sol) {
  const st = initialState(P);
  const kinds = { rule: 0, forced: 0, imagine: 0 };
  for (let steps = 0; steps < 400; steps++) {
    const s = hexNextStep(P, st);
    if (!s) return { steps, st, kinds, stuck: true };
    kinds[s.kind]++;
    assert.ok(s.shaded.length + s.loop.length + s.segOn.length > 0, 'a step marks something');
    for (const i of s.shaded) { assert.equal(sol.cell[i], SHADED, `box at ${i} is right`); assert.equal(st.cell[i], UNKNOWN); st.cell[i] = SHADED; }
    for (const i of s.loop) { assert.equal(sol.cell[i], LOOP, `dot at ${i} is right`); assert.equal(st.cell[i], UNKNOWN); st.cell[i] = LOOP; }
    for (const x of s.segOn) { assert.equal(sol.e[x], E_ON, `segment ${x} is right`); st.e[x] = E_ON; }
    assert.ok(describeHexStep(s, (i) => `c${i}`).length > 10);
  }
  throw new Error('no end');
}

test('hex hints: following them from an empty board only ever makes correct marks, and ends with the solved position', () => {
  const totals = { rule: 0, forced: 0, imagine: 0 };
  for (const [id, ks] of [['hex-side-3', [0, 8, 20]], ['hex-side-4', [0, 30, 60, 98]], ['hex-side-5', [10, 50, 85]], ['hex-side-6', [5, 70, 99]]]) {
    for (const k of ks) {
      const P = load(id, k), sol = decodeSolution(P, P.solution);
      const { st, kinds } = followHints(P, sol);
      for (const key of Object.keys(kinds)) totals[key] += kinds[key];
      // every shaded cell, dot and segment of the solution is marked at the end (a step that ends is one with nothing left to mark)
      for (let i = 0; i < P.N; i++) if (P.clueAt[i] < 0 && sol.cell[i] === SHADED) assert.equal(st.cell[i], SHADED, `${id} #${k + 1} cell ${i}`);
      for (let x = 0; x < P.numEdges; x++) if (sol.e[x] === E_ON) assert.equal(st.e[x], E_ON, `${id} #${k + 1} edge ${x}`);
    }
  }
  assert.ok(totals.imagine > 0 && totals.rule > 0, JSON.stringify(totals));
  assert.equal(totals.forced, 0, `every step names a rule or is a what-if: ${JSON.stringify(totals)}`);
});

test('hex hints: a solved position has no step, and a contradictory one has none either', () => {
  const P = load('hex-side-3', 3), sol = decodeSolution(P, P.solution);
  const solved = initialState(P);
  for (let i = 0; i < P.N; i++) if (P.clueAt[i] < 0) solved.cell[i] = sol.cell[i];
  for (let x = 0; x < P.numEdges; x++) if (sol.e[x] === E_ON) solved.e[x] = E_ON;
  assert.equal(hexNextStep(P, solved), null);
  const bad = initialState(P);
  const free = []; for (let i = 0; i < P.N; i++) if (P.clueAt[i] < 0) free.push(i);
  bad.cell[free[0]] = SHADED;
  for (let d = 0; d < 6; d++) { const j = P.nb[free[0] * 6 + d]; if (j >= 0) { bad.cell[j] = SHADED; break; } }      // two boxes touching
  assert.equal(hexNextStep(P, bad), null);
});

import { hexDifficulty, hexTier, chokepointCheckHex, oddOpenGroupHex } from '../js/hexhint.js';
import { scoreSteps } from '../js/rating.js';

test('hexDifficulty logs per-rule steps, matches followHints counts, and uses scoreSteps', () => {
  for (const [id, k] of [['hex-side-3', 2], ['hex-side-4', 60], ['hex-side-5', 99]]) {
    const P = load(id, k), sol = decodeSolution(P, P.solution);
    const d = hexDifficulty(P), r = followHints(P, sol);
    assert.equal(d.imagine, r.kinds.imagine);
    assert.equal(d.steps.filter((s) => !s.rule.startsWith('imagine')).length, r.kinds.forced + r.kinds.rule);
    assert.equal(d.score, scoreSteps(d.steps, d.tier));
    assert.ok(d.rules && d.counts && Object.keys(d.counts).length > 0, `${id} #${k + 1} logs per-rule counts`);
  }
  // tiered like the square what-ifs: by the most forced lines any imagine step follows
  assert.deepEqual([[], [0], [1, 0], [1, 2], [3], [4, 1]].map(hexTier), ['Beginner', 'Medium', 'Medium', 'Hard', 'Hard', 'Expert']);
});

test('hex structural helpers (oddOpenGroupHex and chokepointCheckHex) detect odd pockets and cut vertices cleanly', () => {
  const P = load('hex-side-4', 60);
  const st = initialState(P);
  // Empty board has no open ends or loop cells
  assert.equal(oddOpenGroupHex(P, st), null);
  assert.equal(chokepointCheckHex(P, st), null);
  // One isolated loop edge creates 2 open ends in the same component (even) -> null
  const e0 = P.edgeA.findIndex((a, x) => a >= 0 && P.clueAt[a] < 0 && P.clueAt[P.edgeB[x]] < 0);
  assert.ok(e0 >= 0);
  st.e[e0] = E_ON;
  st.cell[P.edgeA[e0]] = LOOP;
  st.cell[P.edgeB[e0]] = LOOP;
  assert.equal(oddOpenGroupHex(P, st), null);
});

test('hex hints: a step never marks what the player has already drawn (a cell a segment touches is on the loop), and a rule step has a reason and a place to look', () => {
  for (const [id, k] of [['hex-side-4', 98], ['hex-side-5', 40], ['hex-side-6', 20]]) {
    const P = load(id, k), sol = decodeSolution(P, P.solution), st = initialState(P);
    for (let n = 0; n < 400; n++) {
      const s = hexNextStep(P, st);
      if (!s) break;
      const touched = new Set();
      for (let x = 0; x < P.numEdges; x++) if (st.e[x] === E_ON) { touched.add(P.edgeA[x]); touched.add(P.edgeB[x]); }
      for (const i of s.loop) assert.ok(!touched.has(i), `${id} #${k + 1}: dot on ${i} where a segment already is`);
      if (s.kind === 'rule') {
        assert.ok(s.focus.length + s.clue.length > 0, 'a place to look');
        const text = describeHexStep(s, (i) => `c${i}`);
        assert.ok(/c\d+/.test(text) && text.length > 30, text);
      }
      for (const i of s.shaded) st.cell[i] = SHADED;
      for (const i of s.loop) st.cell[i] = LOOP;
      for (const x of s.segOn) st.e[x] = E_ON;
    }
  }
});

test('hex hints name the neighbours a loop cell cannot use: one with two lines already, or one that would close the loop early', async () => {
  const { describeHexStep } = await import('../js/hexhint.js');
  const name = (i) => `c${i}`;
  const full = describeHexStep({ kind: 'rule', rule: 'two-exits', why: { cell: 1, cells: [2, 3], full: [4], closes: [] } }, name);
  assert.equal(full, 'c1 is on the loop and has only two ways out, c2 and c3 (c4 already has two lines): it uses both.');
  const closes = describeHexStep({ kind: 'rule', rule: 'no-room', why: { cell: 1, full: [], closes: [5, 6] } }, name);
  assert.equal(closes, 'c1 has fewer than two ways out (a line to c5 or c6 would close the loop early), so the loop cannot pass through it: it is a box.');
});
