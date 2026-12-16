import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  compile, parseCsv, toCsv, cluesFromString, cluesToString, solve, checkSolved,
  decodeSolution, storedSolution, symmetryKey, puzzleHash, initialState, SHADED, LOOP, UNKNOWN,
  hexPolygonVoids, emptyLineArrows,
} from '../js/logic.js';
import { tierQuotas, bookShares, bookSize, minWork } from '../tools/quota.mjs';
import { clueStates } from '../js/clues.js';
import { rotateRaw } from '../js/rotate.js';
import { helpContent } from '../js/help.js';
import { rate, nextStep, TIERS } from '../js/rating.js';
import { regionTight, regionBlocks, regionPairs } from '../js/rules/ranges.js';
import { explainStep } from '../js/explain.js';
import { hexNextStep, describeHexStep, hexDifficulty, applyHexStep } from '../js/hexhint.js';
import { boardSvg } from '../js/print.js';
import { Board } from '../js/board.js';
import { makeRng } from '../js/generator.js';
import { generateKoburin, generateHexKoburin } from '../js/generator_koburin.js';
import { referenceCount } from './reference_solver.mjs';

const stateSolved = (P, st) => checkSolved(P, Uint8Array.from(st.cell, (v) => (v === SHADED ? 1 : 0)), Int8Array.from(st.e, (v) => (v === 1 ? 1 : 0)));

test('CSV round-trip and validation for K (Classic & Hex) and M (Minesweeper) clues', () => {
  const sqClues = cluesFromString('1:1:K:2;3:3:M:4;0:0:V:-1', false);
  assert.equal(sqClues[0].koburin, 'ortho');
  assert.equal(sqClues[0].n, 2);
  assert.equal(sqClues[1].koburin, 'minesweeper');
  assert.equal(sqClues[1].n, 4);
  assert.equal(sqClues[2].n, -1);
  assert.equal(cluesToString(sqClues, false), '1:1:K:2;3:3:M:4;0:0:V:-1');

  const hexClues = cluesFromString('2:2:K:3;0:0:V:-1', true);
  assert.equal(hexClues[0].koburin, 'ortho');
  assert.equal(cluesToString(hexClues, true), '2:2:K:3;0:0:V:-1');

  assert.throws(() => cluesFromString('1:1:M:2', true), /bad direction/);
  assert.throws(() => cluesFromString('1:1:K:-1', false), /bad clue number/);
});

test('compile: Classic Koburin counts 4 orthogonal neighbors, Minesweeper counts 8, Hex counts 6 (skipping clues)', () => {
  // Classic 5x5 with two adjacent K clues at (2,2) and (2,3)
  const P = compile({ name: 'k', rows: 5, cols: 5, clues: cluesFromString('2:2:K:2;2:3:K:1', false) });
  assert.equal(P.koburin, 'ortho');
  // (2,2) normally has (1,2),(2,3),(3,2),(2,1); (2,3) is a clue so it is skipped -> 3 cells
  assert.deepEqual(P.rays[0].sort((a, b) => a - b), [1 * 5 + 2, 2 * 5 + 1, 3 * 5 + 2]);

  // Minesweeper 5x5 with M clue at (2,2) and a neighbor clue at (1,1)
  const M = compile({ name: 'm', rows: 5, cols: 5, clues: cluesFromString('2:2:M:3;1:1:M:1', false) });
  assert.equal(M.koburin, 'minesweeper');
  assert.equal(M.rays[0].length, 7);                        // 8 surrounding minus clue at (1,1)
  assert.ok(!M.rays[0].includes(1 * 5 + 1));
  assert.ok(M.rays[0].includes(1 * 5 + 3));                 // diagonal NE included

  // Hex 5x5 polygon with K clue at center (2,2)
  const voids = [...hexPolygonVoids(2)].map((i) => ({ r: (i / 5) | 0, c: i % 5, d: 0, n: -1 }));
  const H = compile({ name: 'hk', grid: 'hex', rows: 5, cols: 5, clues: [...voids, { r: 2, c: 2, d: 0, n: 2, koburin: 'ortho' }] });
  assert.equal(H.koburin, 'ortho');
  const kIdx = H.clues.findIndex((c) => c.koburin);
  assert.equal(H.rays[kIdx].length, 6);
});

test('Classic Koburin diagonal blocking (regionBlocks) and overlapping pair subtraction (regionPairs)', () => {
  // Classic Koburin 2 at (2,2) with (1,2) known LOOP -> 3 open ortho neighbors: (2,3), (3,2), (2,1).
  // Wait: to force (3,3) to be LOOP via regionBlocks, (2,3) and (3,2) must hold at least one box:
  // with 2 boxes in {(2,3), (3,2), (2,1)}, at least one of (2,3) or (3,2) is shaded -> (3,3) cannot be shaded!
  const P = compile({ name: 'kb', rows: 5, cols: 5, clues: cluesFromString('2:2:K:2', false) });
  const st = initialState(P);
  st.cell[1 * 5 + 2] = LOOP;
  const blocks = regionBlocks(P, st);
  const hit = blocks.find((f) => f.info.cell === 3 * 5 + 3);
  assert.ok(hit, 'diagonal cell (3,3) blocked by Koburin 2 clue');
  assert.deepEqual(hit.sets, [['c', 3 * 5 + 3, LOOP]]);
  const ex = explainStep(P, { rule: 'regionBlocks', tier: 'Medium', weight: 10, ...hit }, st);
  assert.match(ex.text, /2 clue at C3/);
  assert.doesNotMatch(ex.text, /line|region/i);

  // Overlapping Koburin pair subtraction:
  // Clue A = 2 at (1,1), Clue B = 1 at (2,2); they share (1,2) and (2,1).
  // Mark B's non-shared cells (2,3) and (3,2) as LOOP -> shared {(1,2),(2,1)} hold exactly 1 box ->
  // A's remaining {(0,1),(1,0)} must hold 1 box; if (0,1) is LOOP then (1,0) MUST be SHADED!
  const P2 = compile({ name: 'kp', rows: 5, cols: 5, clues: cluesFromString('1:1:K:2;2:2:K:1', false) });
  const st2 = initialState(P2);
  st2.cell[2 * 5 + 3] = LOOP;
  st2.cell[3 * 5 + 2] = LOOP;
  st2.cell[0 * 5 + 1] = LOOP;
  const pairs = regionPairs(P2, st2);
  const sh = pairs.flatMap((f) => f.sets).find((s) => s[0] === 'c' && s[1] === 1 * 5 + 0 && s[2] === SHADED);
  assert.ok(sh, 'overlapping Koburin pair subtraction forces (1,0) shaded');
});

test('Minesweeper Koburin 8-ring tight placement (regionTight)', () => {
  // Minesweeper 4 at (2,2): 8 surrounding cells; mark (1,2) LOOP -> unique placement is the 4 corners!
  const P = compile({ name: 'mt', rows: 5, cols: 5, clues: cluesFromString('2:2:M:4', false) });
  const st = initialState(P);
  st.cell[1 * 5 + 2] = LOOP;
  const tight = regionTight(P, st);
  assert.equal(tight.length, 1);
  const shaded = tight[0].sets.filter((s) => s[2] === SHADED).map((s) => s[1]).sort((a, b) => a - b);
  assert.deepEqual(shaded, [1 * 5 + 1, 1 * 5 + 3, 3 * 5 + 1, 3 * 5 + 3]);
});

test('Classic & Minesweeper Koburin generators produce unique, rules-solved puzzles cross-checked against bruteCount', () => {
  for (const mode of ['ortho', 'minesweeper']) {
    const r = generateKoburin(6, 6, makeRng(mode === 'ortho' ? 101 : 202), { mode, name: `test-${mode}` });
    assert.ok(r && r.puzzle, `generated 6x6 ${mode}`);
    const csv = toCsv([r.puzzle]);
    const parsed = parseCsv(csv)[0];
    const P = compile(parsed);
    assert.equal(P.koburin, mode);

    // Exhaustive solver check
    const ex = solve(P, { limit: 2 });
    assert.equal(ex.count, 1, `${mode}: unique by solve`);
    // Also cross-check solve() vs brute-force referenceCount() on a tiny 4x4 board
    const tiny = compile({
      name: `tiny-${mode}`,
      rows: 4,
      cols: 4,
      clues: cluesFromString(mode === 'minesweeper' ? '1:1:M:2;2:2:M:1' : '1:1:K:1;2:2:K:1', false),
    });
    assert.equal(solve(tiny, { limit: 50 }).count, referenceCount(tiny), `${mode}: solve matches referenceCount on 4x4`);

    // Stored solution passes storedSolution & checkSolved
    const dec = storedSolution(P);
    assert.ok(dec, `${mode}: stored solution valid`);

    // Rotation preserves puzzle & symmetryKey is invariant
    const rot = rotateRaw(parsed, puzzleHash(parsed));
    assert.equal(symmetryKey(parsed), symmetryKey(rot), `${mode}: symmetryKey rotation-invariant`);
    assert.equal(solve(compile(rot), { limit: 2 }).count, 1, `${mode}: rotated puzzle still unique`);

    // Contextual help & clue states
    const help = helpContent(P);
    assert.match(help.title, mode === 'minesweeper' ? /Minesweeper Koburin/ : /Koburin/);
    const marks = { cells: new Uint8Array(P.N), edges: new Uint8Array(P.numEdges) };
    for (let i = 0; i < P.N; i++) if (dec.cell[i] === SHADED) marks.cells[i] = 1;
    for (let x = 0; x < P.numEdges; x++) if (dec.e[x] === 1) marks.edges[x] = 1;
    assert.ok(clueStates(P, marks).every((s) => s === 'ok'), `${mode}: all clues ok on solution`);

    // Every rated step explains cleanly without arrow/region terminology leaks
    const rt = rate(P);
    assert.notEqual(rt.tier, 'Unsolved');
    const st = initialState(P);
    for (let stepIdx = 0; stepIdx < 400; stepIdx++) {
      const step = nextStep(P, st);
      if (!step) break;
      const e = explainStep(P, step, st);
      assert.ok(e.text && e.text.length > 5);
      assert.doesNotMatch(e.text, /undefined|NaN|its line/);
      for (const [k, idx, v] of step.sets) {
        if (k === 'c') st.cell[idx] = v; else st.e[idx] = v;
      }
    }
    assert.ok(stateSolved(P, st), `${mode}: step-by-step hints solve the board`);

    // Board & Print SVG render cleanly (octagon ONLY on Minesweeper)
    const fakeEl = { innerHTML: '', addEventListener() {}, removeEventListener() {}, querySelector() { return null; } };
    const board = new Board(fakeEl);
    board.setPuzzle(P);
    board.render(marks, { clueState: clueStates(P, marks), badShaded: new Set() });
    const printSvg = boardSvg(P, dec);
    if (mode === 'minesweeper') {
      assert.match(fakeEl.innerHTML, /class="clue-oct"/);
      assert.match(printSvg, /class="oct"/);
    } else {
      assert.doesNotMatch(fakeEl.innerHTML, /class="clue-oct"/);
      assert.doesNotMatch(printSvg, /class="oct"/);
    }
  }
});

test('Hex Koburin generator produces unique regular-hexagon puzzles with full step-by-step hints and clean SVG/print', () => {
  const r = generateHexKoburin(3, makeRng(303), { name: 'test-hex-koburin' });
  assert.ok(r && r.puzzle, 'generated side-4 Hex Koburin');
  const csv = toCsv([r.puzzle]);
  const parsed = parseCsv(csv)[0];
  const P = compile(parsed);
  assert.equal(P.hex, true);
  assert.equal(P.koburin, 'ortho');
  assert.equal(solve(P, { limit: 2 }).count, 1);

  const dec = storedSolution(P);
  assert.ok(dec, 'hex stored solution valid');

  // Step-by-step hex hints finish the puzzle and describe steps without arrow/region leaks
  const st = initialState(P);
  for (let steps = 0; steps < 200; steps++) {
    if (stateSolved(P, st)) break;
    const h = hexNextStep(P, st);
    assert.ok(h, `hexHint returned step ${steps}`);
    const text = describeHexStep(h, (i) => `c${i}`);
    assert.ok(text.length > 5);
    assert.doesNotMatch(text, /undefined|NaN|its line|its region/);
    applyHexStep(st, h);
  }
  assert.ok(stateSolved(P, st), 'hex hints solved Hex Koburin');
  assert.ok(hexDifficulty(P), 'hexDifficulty rated Hex Koburin');

  const help = helpContent(P);
  assert.match(help.title, /Hex Koburin/);

  const printSvg = boardSvg(P, dec);
  assert.doesNotMatch(printSvg, /class="arrow"/);
  assert.doesNotMatch(printSvg, /class="oct"/);
});

test('shipped Koburin books meet size, tier order, uniqueness, clue purity, and print CSS-isolation invariants', () => {
  const root = new URL('..', import.meta.url).pathname;
  const manifest = JSON.parse(fs.readFileSync(`${root}data/manifest.json`, 'utf8'));
  const css = fs.readFileSync(`${root}style.css`, 'utf8');
  const styled = new Set([...css.matchAll(/\.([a-z][\w-]*)/gi)].map((m) => m[1]));
  const kobBooks = manifest.books.filter((b) => b.group === 'Koburin');
  assert.equal(kobBooks.length, 9);
  const allKeys = new Set();

  for (const b of kobBooks) {
    const ps = parseCsv(fs.readFileSync(`${root}${b.file}`, 'utf8'));
    assert.equal(ps.length, b.count, `${b.id}: count matches manifest`);
    assert.equal(ps.length, bookSize(b.id), `${b.id}: matches bookSize`);

    if (b.id === 'koburin-gentle') {
      assert.ok(ps.every((p) => p.tier === 'Beginner'), 'koburin-gentle is all Beginner');
    } else {
      for (let i = 0; i < ps.length; i++) {
        assert.notEqual(ps[i].tier, 'Unsolved', `${b.id} ${ps[i].name}: unsolved`);
        if (i > 0) {
          const t0 = TIERS.indexOf(ps[i - 1].tier), t1 = TIERS.indexOf(ps[i].tier);
          assert.ok(t0 < t1 || (t0 === t1 && (ps[i - 1].score ?? 0) <= (ps[i].score ?? 0)), `${b.id}: tier/score order at #${i + 1}`);
        }
      }
      assert.ok(ps.some((p) => p.tier === 'Medium') && ps.some((p) => p.tier === 'Hard') && ps.some((p) => p.tier === 'Expert'), `${b.id}: spans Medium..Expert`);
    }

    const wantMode = b.sub === 'Minesweeper' ? 'minesweeper' : 'ortho';
    const wantHex = b.sub === 'Hex';
    for (const p of ps) {
      const k = symmetryKey(p);
      assert.ok(!allKeys.has(k), `${b.id} ${p.name}: duplicate symmetryKey across Koburin books`);
      allKeys.add(k);
      const P = compile(p);
      assert.equal(!!P.hex, wantHex, `${b.id} ${p.name}: hex flag`);
      assert.equal(P.koburin, wantMode, `${b.id} ${p.name}: koburin mode`);
      assert.equal(emptyLineArrows(P).length, 0, `${b.id} ${p.name}: no walled-in clues`);
      assert.ok(storedSolution(P), `${b.id} ${p.name}: valid stored solution`);
    }

    // Check print SVG uses no CSS-styled class on the first puzzle of each Koburin book
    const P0 = compile(ps[0]);
    const svg = boardSvg(P0, decodeSolution(P0, ps[0].solution));
    const used = new Set([...svg.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
    for (const c of used) if (c !== 'print-board') assert.ok(!styled.has(c), `${b.id}: print class "${c}" styled by style.css`);
  }
});
