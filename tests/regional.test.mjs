import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, initialState, solve, decodeSolution, checkSolved, cluesToString, cluesFromString, parseCsv, toCsv, toCsvRow, puzzleHash, SHADED, LOOP, UNKNOWN, E_ON, E_OFF } from '../js/logic.js';
import { rate, solvedByRules, regionDeduce, regionTight, dominoBlocks, regionBlocks, dominoExit, regionExit, regionLoopExit, contradiction } from '../js/rating.js';
import { generateRegional, growRegions, makeRng } from '../js/generator.js';

// Regional puzzles (experiment): no arrows, no clue cells; the board is cut into regions (`regions`, one id per cell) and a region clue
// ({r, c, n, region: true}, written r:c:G:n) counts the shaded cells of the region its cell lies in. The cell is an ordinary cell.

const G = (r, c, n) => ({ r, c, d: 0, n, region: true });
//  4x4 regions:  0 0 1 1
//                0 2 2 1
//                3 2 2 4
//                3 3 4 4
const REGIONS = [0, 0, 1, 1, 0, 2, 2, 1, 3, 2, 2, 4, 3, 3, 4, 4];

test('the file token: a region clue is r:c:G:n, and the regions column round-trips through the CSV', () => {
  const clues = [G(0, 0, 1), G(1, 3, 2)];
  assert.equal(cluesToString(clues), '0:0:G:1;1:3:G:2');
  assert.deepEqual(cluesFromString('0:0:G:1;1:3:G:2'), clues);
  const p = { name: 'g', rows: 4, cols: 4, clues, regions: REGIONS, solution: '', rules: '', tier: '', score: '', boxes: [] };
  const q = parseCsv(toCsvRow(p))[0];
  assert.deepEqual(q.clues, clues);
  assert.deepEqual(q.regions, REGIONS);
  assert.notEqual(puzzleHash(p), puzzleHash({ ...p, regions: undefined }), 'the regions are part of a puzzle\'s identity');
  assert.ok(toCsv([p]).split('\n')[0].endsWith(',regions'));
  assert.equal(parseCsv(toCsv([{ ...p, regions: undefined, clues: [{ r: 0, c: 0, d: 1, n: 1 }] }]))[0].regions, undefined, 'an arrow puzzle has no regions column');
});

test('compile: a region clue counts its whole region, and its cell stays an ordinary cell', () => {
  const P = compile({ name: 'g', rows: 4, cols: 4, clues: [G(0, 0, 1), G(1, 3, 2)], regions: REGIONS });
  assert.ok(P.regional);
  assert.deepEqual([...P.rays[0]].sort((a, b) => a - b), [0, 1, 4]);
  assert.deepEqual([...P.rays[1]].sort((a, b) => a - b), [2, 3, 7]);
  assert.equal(P.clueAt[0], -1, 'not a clue cell');
  assert.equal(P.labelAt[0], 0);
  assert.equal(P.nb[0 * 4 + 1], 1, 'the loop may pass through the numbered cell');
  assert.equal(initialState(P).cell[0], UNKNOWN);
  assert.throws(() => compile({ name: 'x', rows: 4, cols: 4, clues: [G(0, 0, 1), G(0, 1, 1)], regions: REGIONS }), /two clues in region/);
  assert.throws(() => compile({ name: 'x', rows: 4, cols: 4, clues: [G(0, 0, 1)] }), /needs regions/);
});

// every way to put between kmin and kmax shaded cells in `cells` with no two touching, by brute force
function bruteDeduce(P, st, cells, k) {
  const free = cells.filter((i) => st.cell[i] === UNKNOWN);
  const fixed = cells.filter((i) => st.cell[i] === SHADED).length;
  const touching = (i, j) => P.nb.slice(i * 4, i * 4 + 4).includes(j);
  const hits = new Map(free.map((i) => [i, 0]));
  let total = 0;
  for (let mask = 0; mask < 1 << free.length; mask++) {
    const pick = free.filter((_, b) => mask & (1 << b));
    if (fixed + pick.length !== k) continue;
    if (pick.some((i, a) => pick.some((j, b) => a < b && touching(i, j)))) continue;
    if (pick.some((i) => P.nb.slice(i * 4, i * 4 + 4).some((j) => j >= 0 && st.cell[j] === SHADED))) continue;
    total++; for (const i of pick) hits.set(i, hits.get(i) + 1);
  }
  const out = [];
  if (!total) return out;
  for (const i of free) {
    if (P.nb.slice(i * 4, i * 4 + 4).some((j) => j >= 0 && st.cell[j] === SHADED)) continue;      // touches a box: not a candidate
    if (hits.get(i) === total) out.push([i, SHADED]); else if (hits.get(i) === 0) out.push([i, LOOP]);
  }
  return out;
}

test('regionDeduce agrees with brute force on random regions and partly filled boards', () => {
  const rng = makeRng(7);
  let compared = 0;
  for (let t = 0; t < 300; t++) {
    const rows = 5, cols = 5;
    const owner = growRegions(rows, cols, rng, 3 + ((rng() * 3) | 0), 12);
    const P = compile({ name: 'g', rows, cols, clues: [G(0, 0, 0)].map((c) => ({ ...c, r: (owner.indexOf(owner[0]) / cols) | 0 })), regions: Array.from(owner) });
    const st = initialState(P);
    const cells = P.regionCells[owner[0]];
    for (const i of cells) { const x = rng(); if (x < 0.15) st.cell[i] = SHADED; else if (x < 0.3) st.cell[i] = LOOP; }
    for (let k = 0; k <= cells.length; k++) {
      const got = regionDeduce(P, st, cells, k, k).map((s) => [s[1], s[2]]).sort((a, b) => a[0] - b[0]);
      const want = bruteDeduce(P, st, cells, k).sort((a, b) => a[0] - b[0]);
      assert.deepEqual(got, want, `region ${cells} state ${[...st.cell]} count ${k}`);
      compared++;
    }
  }
  assert.ok(compared > 500);
});

test('generated regional puzzles are solved by the rules, have exactly one solution, and a numbered cell can be a box', () => {
  for (const [rows, cols, seed] of [[6, 6, 1], [6, 6, 2], [6, 6, 3], [8, 8, 1], [8, 8, 2]]) {
    const r = generateRegional(rows, cols, makeRng(seed), { avgSize: 4, budgetMs: 60000 });
    assert.ok(r, `${rows}x${cols} seed ${seed}`);
    const P = r.puzzle;
    assert.ok(P.regional && P.clues.every((c) => c.region));
    assert.ok(solvedByRules(P).solved, 'the rules solve it');
    const all = solve(P, { limit: 2 });
    assert.equal(all.count, 1, 'the exhaustive solver finds exactly one solution');
    assert.equal(rate(P).solved, true);
    const sol = decodeSolution(P, P.solution);
    const shaded = Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0));
    assert.ok(checkSolved(P, shaded, sol.e), 'the stored solution is valid');
    for (let k = 0; k < P.clues.length; k++) assert.equal([...P.rays[k]].filter((i) => shaded[i]).length, P.clues[k].n, 'each number counts its region');
    for (let i = 0; i < P.N; i++) if (shaded[i]) for (let d = 0; d < 4; d++) { const j = P.nb[i * 4 + d]; assert.ok(j < 0 || !shaded[j], 'boxes never touch'); }
  }
});

import fs from 'node:fs';
import { rotated } from '../js/rotate.js';
import { clueStates } from '../js/clues.js';
import { boardSvg } from '../js/print.js';
import { explainStep } from '../js/explain.js';
import { nextSteps } from '../js/rating.js';

// the Regional books (data/regional-*.csv): `per` puzzles from the start of each, so the tests stay quick as the books grow
const manifest = JSON.parse(fs.readFileSync(new URL('../data/manifest.json', import.meta.url), 'utf8'));
const regionalBooks = manifest.books.filter((b) => b.group === 'Regional');
const squareRegionalBooks = regionalBooks.filter((b) => !b.id.startsWith('regional-hex'));
const book = (per = Infinity) => squareRegionalBooks.flatMap((b) => parseCsv(fs.readFileSync(new URL(`../${b.file}`, import.meta.url), 'utf8')).slice(0, per).map((p) => compile(p)));

test('a quarter turn keeps a regional puzzle the same puzzle: regions turn with the board, and the rotated board is solved by the same rules', () => {
  assert.equal(regionalBooks.length, 12, 'the square Regional books are in the manifest');
  for (const P of book(1)) {                                              // the first puzzle of each book (12x5 pentominoes too: not square)
    const R = rotated(P, 'h');
    assert.ok(R.regional && R.rows === P.cols && R.cols === P.rows);
    assert.equal(R.regionCells.length, P.regionCells.length);
    assert.deepEqual(R.clues.map((c) => c.n).sort(), P.clues.map((c) => c.n).sort());
    assert.equal(rate(R).solved, true, "rated solvable, trial rules included");
    // (the rules above never guess, so a board they solve completely has one solution; the exhaustive count is the independent check, and it is
    // only affordable on the small boards: 8x8 and 10x10 regional boards take 7 to 90 s each, which was 217 of the suite's 222 seconds)
    if (P.rows * P.cols <= 40) assert.equal(solve(R, { limit: 2 }).count, 1);
  }
});

test('a region clue shows green when its boxes are all there, red when there are too many or it has no room left, and nothing before that', () => {
  const P = compile({ name: 'g', rows: 4, cols: 4, clues: [G(0, 0, 1)], regions: REGIONS });     // region 0 = cells 0, 1, 4
  const marks = (cells) => ({ cells: Uint8Array.from({ length: 16 }, (_, i) => cells[i] || 0), edges: new Uint8Array(32) });
  assert.deepEqual(clueStates(P, marks({})), ['']);
  assert.deepEqual(clueStates(P, marks({ 1: 1 })), ['ok']);
  assert.deepEqual(clueStates(P, marks({ 0: 1, 4: 1 })), ['bad']);
  assert.deepEqual(clueStates(P, marks({ 0: 2, 1: 2, 4: 2 })), ['bad'], 'every cell is a dot and the number is still missing');
});

test('hints and printing know regions', () => {
  // the first hint of the first few puzzles of each book: never broken text, and at least one of them talks about a region
  let P = null;
  for (const Q of book(3)) {
    const st = initialState(Q);
    const step = nextSteps(Q, st);
    assert.ok(step, `${Q.name}: a first step`);
    const text = step.firings.map((f) => explainStep(Q, { rule: step.rule, tier: step.tier, weight: step.weight, sets: f.sets, info: f.info }, st).text).join(' ');
    assert.ok(!/undefined|NaN/.test(text), `${Q.name}: ${text}`);
    if (!P && /region/.test(text)) P = Q;
  }
  assert.ok(P, 'some first hint mentions a region');
  const svg = boardSvg(P, decodeSolution(P, P.solution));
  assert.match(svg, /class="region-line"/);
  assert.equal((svg.match(/class="num"/g) || []).length, P.clues.length, 'one number per numbered region');
  assert.ok(!svg.includes('class="clue"'), 'no grey clue cells');
});

import { colorBalanceFirings, regionPairs } from '../js/rating.js';

test('the regional rules (regionTight, regionBlocks, regionExit, regionLoopExit, colour balance, region pairs) never contradict the solution, on random partly filled boards', () => {
  const rng = makeRng(11);
  const counts = {};
  const checks = [
    ['regionTight', regionTight],
    ['regionBlocks', regionBlocks],
    ['regionExit', regionExit],
    ['regionLoopExit', regionLoopExit],
    ['colorBalance', colorBalanceFirings],
    ['regionPairs', regionPairs],
  ];
  for (const P of book(8)) {
    const sol = decodeSolution(P, P.solution);
    for (let t = 0; t < 40; t++) {
      const st = initialState(P);
      const reveal = rng() * 0.8;                                           // how much of the solution is already filled in
      for (let i = 0; i < P.N; i++) if (rng() < reveal) st.cell[i] = sol.cell[i] === SHADED ? SHADED : LOOP;
      for (let x = 0; x < P.numEdges; x++) if (rng() < reveal * 0.5 && sol.e[x] === E_ON) st.e[x] = E_ON;
      for (const [id, find] of checks) {
        for (const f of find(P, st)) {
          counts[id] = (counts[id] || 0) + 1;
          const ex = explainStep(P, { rule: id, tier: 'Medium', weight: 10, sets: f.sets, info: f.info }, st);
          assert.ok(ex.text.length > 15 && !/undefined|NaN/.test(ex.text), `${id}: ${ex.text}`);
          for (const [kind, i, v] of f.sets) {
            if (kind === 'c') assert.equal(v === SHADED, sol.cell[i] === SHADED, `${P.name} ${id}: cell ${i} is wrong`);
            else assert.equal(v === E_ON, sol.e[i] === E_ON, `${P.name} ${id}: edge ${i} is wrong`);
          }
        }
      }
    }
  }
  for (const [id] of checks) assert.ok(counts[id] > 0, `${id} fired 0 times (${JSON.stringify(counts)})`);
});

test('regionTight (Beginner): unique packing of >= 2 boxes settles an L-tromino, T-tetromino or X-pentomino at a glance', () => {
  // 4x4 with a 3-cell L-tromino (region 0: cells 0, 1, 4) needing 2 boxes -> 1 and 4 are boxes, 0 is a dot
  const P = compile({ name: 'rt', rows: 4, cols: 4, clues: [G(0, 0, 2)], regions: REGIONS });
  const fs = regionTight(P, initialState(P));
  assert.equal(fs.length, 1);
  assert.deepEqual(fs[0].sets.sort((a, b) => a[1] - b[1]), [['c', 0, LOOP], ['c', 1, SHADED], ['c', 4, SHADED]]);
  assert.match(explainStep(P, { rule: 'regionTight', tier: 'Beginner', weight: 3, sets: fs[0].sets, info: fs[0].info }).text, /only one way to fit them/);
  // 2x2 region (region 2: cells 5, 6, 9, 10) needing 2 boxes has TWO diagonal placements -> not tight
  const Q = compile({ name: 'rt2', rows: 4, cols: 4, clues: [G(1, 1, 2)], regions: REGIONS });
  assert.equal(regionTight(Q, initialState(Q)).length, 0);
});

test('dominoBlocks (Beginner) and regionBlocks (Medium): an outside cell touching a box in every placement is a dot', () => {
  // 4x4: region 0 is L-tromino (0, 1, 4) with clue 1; with corner cell 0 known to be LOOP, only 2 open cells {1, 4} remain (need=1) -> dominoBlocks (Beginner).
  const P = compile({ name: 'rb', rows: 4, cols: 4, clues: [G(0, 0, 1)], regions: REGIONS });
  const st = initialState(P);
  st.cell[0] = LOOP;
  const db = dominoBlocks(P, st);
  assert.equal(db.length, 1);
  assert.deepEqual(db[0].sets, [['c', 5, LOOP]]);
  assert.match(explainStep(P, { rule: 'dominoBlocks', tier: 'Beginner', weight: 6, sets: db[0].sets, info: db[0].info }).text, /In the highlighted region, either B1 or A2 is a box\. Both touch B2, so B2 is a dot\./);
  assert.equal(regionBlocks(P, st).length, 0, '2-open-cell need=1 belongs to Beginner dominoBlocks');

  // 2x2 region (region 2: cells 5, 6, 9, 10) needing 2 boxes -> 4 open cells -> regionBlocks (Medium) blocks no extra? Wait: a 3-cell region needing 2 boxes is tight;
  // a 4-cell L-tetromino (0, 1, 2, 4) needing 2 boxes has 2 placements: {0,2} and {1,4} and {2,4}? Every placement puts a box in {1,4} or {0,4}...
  // Actually: in a 4x4 with region 0 = {0, 1, 2, 4} needing 2 boxes, placements are {0,2}, {1,4}, {2,4}. Every placement touches cell 5 (B2) via {1,4}? No, {0,2} doesn't touch 5.
  // Use a 4-cell row {0, 1, 2, 3} needing 2 boxes: placements are {0,2}, {0,3}, {1,3}; cell 4 touches {0} only; instead a 3-cell non-touching shape with 1 box: no, 2x2 (5,6,9,10) needing 2 boxes has placements {5,10} and {6,9} — cell 1 (B1) touches 5, cell 2 touches 6; neither touches both.
  // A 3-cell corner + extra cell: region {0, 1, 4, 8} needing 2 boxes with 8 touching 4: placements are {0,8}, {1,4}, {1,8}; every placement puts a box in {1, 8} or {4}? Check {0,8} touches 4 (inside); check {0, 1, 4} needing 1 box? That's 3 open cells, need=1! No cell touches all 3.
  // Region {1, 4, 6} (disconnected not needed) -> Region {0, 1, 2, 4} with 0=LOOP leaves {1, 2, 4} needing 2 -> placements {1,4} and {2,4}: every placement has 4, and cell 5 touches 1 and 4 -> wait 4 is forced by regionTight? No, 2 placements so NOT tight, and cell 5 touches 4 or 1 in every placement!
  const reg4 = [0, 0, 0, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  const Q = compile({ name: 'rbM', rows: 4, cols: 4, clues: [G(0, 0, 2)], regions: reg4 });
  const stQ = initialState(Q); stQ.cell[0] = LOOP;                     // 3 open cells {1, 2, 4}, need=2 -> placements {1,4} and {2,4} (cell 5 touches 1 & 4)
  const rb = regionBlocks(Q, stQ);
  assert.ok(rb.some((f) => f.info.cell === 5), '3-open-cell need=2 fires Medium regionBlocks');
  assert.match(explainStep(Q, { rule: 'regionBlocks', tier: 'Medium', weight: 15, sets: rb[0].sets, info: rb[0].info }).text, /puts a box next to B2/);
});

test('dominoExit (Beginner) and regionExit (Medium): a 1-domino in a corner forces a box, and a 2x2 with 2 boxes surrounds itself with dots', () => {
  // Corner 1-domino: (0,0)-(0,1) on a 4x4 -> 2 open cells need=1 -> Beginner dominoExit forces (0,0) shaded
  const regCorner = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  const P1 = compile({ name: 're1', rows: 4, cols: 4, clues: [G(0, 0, 1)], regions: regCorner });
  const f1 = dominoExit(P1, initialState(P1));
  assert.ok(f1.some((f) => f.sets.some(([, i, v]) => i === 0 && v === SHADED)), 'corner cell of 1-domino is a box');
  const boxStep = f1.find((f) => f.info.rem.length < 2);
  assert.match(explainStep(P1, { rule: 'dominoExit', tier: 'Beginner', weight: 6, sets: boxStep.sets, info: boxStep.info }).text, /In the highlighted region, either A1 or B1 is a box\. If B1 is, A1 has only one exit — so A1 is a box\./);
  assert.equal(regionExit(P1, initialState(P1)).length, 0, '1-domino belongs to Beginner dominoExit');

  // Interior 2x2 with 2 boxes (region 2: cells 5, 6, 9, 10 in 4x4 REGIONS) -> Medium regionExit -> all 8 orthogonal neighbours are dots!
  const P2 = compile({ name: 're2', rows: 4, cols: 4, clues: [G(1, 1, 2)], regions: REGIONS });
  const f2 = regionExit(P2, initialState(P2));
  const dots = [...new Set(f2.flatMap((f) => f.sets.filter(([, , v]) => v === LOOP).map(([, i]) => i)))].sort((a, b) => a - b);
  assert.deepEqual(dots, [1, 2, 4, 7, 8, 11, 13, 14], 'all 8 neighbours of a 2x2 with clue 2 are dots');
  assert.match(explainStep(P2, { rule: 'regionExit', tier: 'Medium', weight: 16, sets: f2[0].sets, info: f2[0].info }).text, /either B2 is a box or C2 and B3 are boxes.*either way,/);
});

test('regionLoopExit (Medium): a dot with 3 exits where 2 enter a 1-region must use the 3rd exit', () => {
  // 4x4: region 0 is L-tromino (0, 1, 4) with clue 1; cell 0 is LOOP, so one of {1, 4} is a box.
  // Cell 5 (B2) is LOOP and edge B2-C2 is ruled out, leaving 3 exits: B1 (1), A2 (4), B3 (9).
  // Since at least one of B1, A2 is a box, B2 can use at most one of them -> B2-B3 (edge 2*5+1 = 11) is forced ON.
  const P = compile({ name: 'rle', rows: 4, cols: 4, clues: [G(0, 0, 1)], regions: REGIONS });
  const st = initialState(P);
  st.cell[0] = LOOP;
  st.cell[5] = LOOP;
  st.e[2 * 5] = E_OFF;                                             // rule out B2-C2
  const fs = regionLoopExit(P, st);
  assert.equal(fs.length, 1);
  assert.deepEqual(fs[0].sets, [['e', 2 * 5 + 1, E_ON]]);
  assert.match(explainStep(P, { rule: 'regionLoopExit', tier: 'Medium', weight: 18, sets: fs[0].sets, info: fs[0].info }).text, /at least one of B1 and A2 is a box, so B2 can use at most one of them\. That leaves B2 needing the line to B3\./);
});

test('per-region colour balance narrows a single region and detects impossible colour parity', () => {
  // 4x4 (8 light, 8 dark, D = 0), two regions:
  //   region 0 = {0(L), 1(D), 4(D)} (L-tromino) with clue 1 -> diff in {-1 (dark box), +1 (light box)}
  //   region 1 = rest (13 cells) with 1 light box already fixed at 15 (3,3: L) and all other cells LOOP -> diff = +1
  // Overall D = 0 requires region 0 to have diff = -1 -> its box cannot be on light cell 0, so cell 0 is LOOP!
  const regions = [0, 0, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  const P = compile({ name: 'rcb', rows: 4, cols: 4, clues: [G(0, 0, 1), G(0, 2, 1)], regions });
  const st = initialState(P);
  st.cell[15] = SHADED;
  for (let i = 0; i < 16; i++) if (regions[i] === 1 && i !== 15) st.cell[i] = LOOP;
  const fs = colorBalanceFirings(P, st);
  assert.ok(fs.some((f) => f.sets.some(([, i, v]) => i === 0 && v === LOOP)), 'cell 0 (light) is forced to LOOP');
  const regStep = fs.find((f) => f.info.region === 0) || fs[0];
  const ex = explainStep(P, { rule: 'colorBalance', tier: 'Hard', weight: 50, sets: regStep.sets, info: regStep.info }, st);
  assert.match(ex.text, /\. So A1 is a dot\.$/);
  // Putting the box at light cell 0 makes D = +2 != 0 -> balanceBroken catches it!
  st.cell[0] = SHADED;
  assert.equal(contradiction(P, st), true);
});

test('colour balance fixes a board that is level: a 2x2 puzzle-sized example', () => {
  // 4x4 board, no numbers, so only the chessboard speaks: 8 light and 8 dark cells, so light boxes = dark boxes. With 2 light boxes known
  // and every other light cell a dot, no dark cell may be a box beyond 2.
  const P = compile({ name: 'b', rows: 4, cols: 4, clues: [], regions: new Array(16).fill(0) });
  const st = initialState(P);
  const light = [], dark = [];
  for (let i = 0; i < 16; i++) ((((i / 4) | 0) + (i % 4)) & 1 ? dark : light).push(i);
  st.cell[light[0]] = SHADED; st.cell[light[3]] = SHADED;
  for (const i of light.slice(1)) if (i !== light[3]) st.cell[i] = LOOP;
  const sets = colorBalanceFirings(P, st).flatMap((f) => f.sets);
  assert.equal(sets.length, 0, 'two dark boxes are still needed: nothing forced while any dark cell is open');
  for (const i of dark.slice(0, 2)) st.cell[i] = SHADED;
  const done = colorBalanceFirings(P, st).flatMap((f) => f.sets);
  assert.deepEqual(done.map(([, i, v]) => [i, v]).sort((a, b) => a[0] - b[0]), dark.slice(2).map((i) => [i, LOOP]).sort((a, b) => a[0] - b[0]), 'the remaining dark cells are dots');
});

import { mergeBlankRegions } from '../js/logic.js';

test('mergeBlankRegions joins neighbouring regions that have no number and leaves the rest', () => {
  // 2x4: regions 0 | 1 | 2 | 3 side by side; only 1 and 3 are numbered, so 0 stays alone (its neighbour 1 is numbered) and 2 stays alone too
  const none = mergeBlankRegions(2, 4, [0, 1, 2, 3, 0, 1, 2, 3], (g) => g === 1 || g === 3);
  assert.equal(none.merged, 0);
  // numbered 3 only: 0, 1 and 2 touch in a row, so they become one region, 3 stays
  const m = mergeBlankRegions(2, 4, [0, 1, 2, 3, 0, 1, 2, 3], (g) => g === 3);
  assert.equal(m.merged, 2);
  assert.deepEqual(m.regions, [0, 0, 0, 1, 0, 0, 0, 1]);
  assert.equal(m.idOf(3), 1);
  assert.equal(m.idOf(2), 0);
});

test('no two neighbouring regions are both without a number in a generated puzzle', () => {
  // (only the grown-region generator merges them: the layout-first Regional books keep every border, since the layout is the design)
  const clean = (p) => {
    const numbered = new Set(p.clues.map((c) => p.regions[c.r * p.cols + c.c]));
    for (let r = 0; r < p.rows; r++) for (let c = 0; c < p.cols; c++) {
      const i = r * p.cols + c;
      for (const j of [c + 1 < p.cols ? i + 1 : -1, r + 1 < p.rows ? i + p.cols : -1]) {
        if (j < 0 || p.regions[i] === p.regions[j]) continue;
        if (!numbered.has(p.regions[i]) && !numbered.has(p.regions[j])) return false;
      }
    }
    return new Set(p.regions).size === Math.max(...p.regions) + 1;           // and the ids have no gaps
  };
  const made = generateRegional(6, 6, makeRng(5), { name: 'm', density: 0.2, avgSize: 4, maxSize: 9, spread: 0.6, minNumbered: 0.4, budgetMs: 60000 });
  assert.ok(made, 'a puzzle was generated');
  assert.ok(clean(made.puzzle), 'the generated puzzle has no two neighbouring regions without a number');
});

import { symmetryKey, colName } from '../js/logic.js';
import { generateHexRegional } from '../js/generator_hex.js';
import { hexNextStep, describeHexStep, applyHexStep, hexDifficulty } from '../js/hexhint.js';

test('hex regional: CSV round-trip, mergeBlankRegions, symmetryKey, board/print SVG, and step-by-step hex hints', async () => {
  // 2x4 hex grid: odd-r neighbours (0,1) touches (1,0),(1,1); check hex mergeBlankRegions
  const merged = mergeBlankRegions(2, 4, [0, 1, 2, 3, 0, 1, 2, 3], (g) => g === 3, true);
  assert.equal(merged.merged, 2);
  assert.deepEqual(merged.regions, [0, 0, 0, 1, 0, 0, 0, 1]);

  let made = null;
  for (let seed = 1; seed <= 8 && !made; seed++) {
    const r = generateHexRegional(6, 6, makeRng(seed), { kind: 'trihex', budgetMs: 20000 });
    if (r) made = r;
  }
  assert.ok(made, 'generated a 6x6 hex regional puzzle');
  const P = made.puzzle;
  assert.equal(P.grid, 'hex');
  assert.ok(P.regional && P.clues.every((c) => c.region));

  // CSV round-trip & symmetryKey
  const csv = toCsv([P]);
  assert.ok(csv.split('\n')[0].endsWith(',regions,grid'));
  const back = parseCsv(csv)[0];
  assert.equal(back.grid, 'hex');
  assert.deepEqual(back.regions, P.regions);
  assert.deepEqual(back.clues, P.clues);
  assert.equal(symmetryKey(back), symmetryKey(P));

  // Board markup & print SVG
  globalThis.document = globalThis.document || { createElementNS: () => ({}) };
  const { Board } = await import('../js/board.js');
  const el = { innerHTML: '', addEventListener() {}, querySelector() { return null; }, getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; } };
  const b = new Board(el, {});
  b.setPuzzle(P);
  const marks = { cells: new Uint8Array(P.N), edges: new Uint8Array(P.numEdges), auto: new Uint8Array(P.N) };
  b.render(marks, { clueState: clueStates(P, marks), badShaded: new Set() });
  assert.ok(el.innerHTML.includes('class="region-line"'), 'hex board renders region borders');
  assert.equal((el.innerHTML.match(/class="region-num/g) || []).length, P.clues.length, 'one number per numbered hex region');
  assert.ok(!el.innerHTML.includes('class="clue-bg'), 'no arrow clue cells');

  const sol = decodeSolution(P, P.solution);
  const svg = boardSvg(P, sol);
  assert.match(svg, /class="region-line"/);
  assert.equal((svg.match(/class="num"/g) || []).length, P.clues.length);

  // Solve step-by-step with hexNextStep + describeHexStep and check soundness against stored solution
  const nameOf = (i) => `${colName(i % P.cols)}${((i / P.cols) | 0) + 1}`;
  const st = initialState(P);
  let steps = 0;
  for (let k = 0; k < 4 * P.N; k++) {
    const s = hexNextStep(P, st);
    if (!s) break;
    const text = describeHexStep(s, nameOf);
    assert.ok(text.length > 5 && !/undefined|NaN/.test(text), `bad hint text: ${text}`);
    for (const i of s.shaded) assert.equal(sol.cell[i], SHADED, `shaded cell ${i} contradicts solution in ${s.rule || s.kind}`);
    for (const i of s.loop) assert.equal(sol.cell[i], LOOP, `loop cell ${i} contradicts solution in ${s.rule || s.kind}`);
    for (const x of s.segOn) assert.equal(sol.e[x], E_ON, `edge ${x} contradicts solution in ${s.rule || s.kind}`);
    applyHexStep(st, s);
    steps++;
  }
  assert.ok(steps > 0, 'took hint steps');
  const d = hexDifficulty(P);
  assert.ok(d && d.tier, 'hexDifficulty solves generated puzzle');
});

test('new Regional books (Gentle, All 1s, Hex) meet their book invariants', () => {
  const load = (id) => {
    const b = manifest.books.find((x) => x.id === id);
    assert.ok(b, `book ${id} in manifest`);
    const rows = parseCsv(fs.readFileSync(new URL(`../${b.file}`, import.meta.url), 'utf8'));
    assert.equal(rows.length, b.count, `${id} count matches manifest`);
    return rows;
  };

  const gentle = load('regional-gentle');
  assert.equal(gentle.length, 100);
  for (const p of gentle) {
    assert.equal(p.tier, 'Beginner', `${p.name} should be Beginner`);
    assert.ok(p.regions && p.clues.every((c) => c.region));
  }

  const ones = load('regional-ones');
  assert.equal(ones.length, 500);
  for (const p of ones) {
    assert.ok(p.regions && p.clues.length > 0 && p.clues.every((c) => c.region && c.n === 1), `${p.name}: every clue must be a 1`);
  }

  for (const [id, dim] of [['regional-hex-side-4', 7], ['regional-hex-side-5', 9]]) {
    const hex = load(id);
    assert.equal(hex.length, 500, `${id} has 500 puzzles`);
    for (const p of hex) {
      assert.equal(p.grid, 'hex');
      assert.equal(p.rows, dim);
      assert.equal(p.cols, dim);
      assert.ok(p.regions && p.clues.every((c) => c.region || c.n < 0));
    }
    for (const p of hex.slice(0, 3)) {
      const P = compile(p);
      const d = hexDifficulty(P);
      assert.ok(d, `${p.name} solved by hexDifficulty`);
      assert.equal(d.tier, p.tier, `${p.name} tier matches stored`);
      const svg = boardSvg(P, decodeSolution(P, p.solution));
      assert.match(svg, /class="region-line"/);
    }
  }
});

test('square regional puzzle with void cells ignores voids in balanceBroken() and does not draw "-1"', async () => {
  const { balanceBroken } = await import('../js/rules/areas.js');
  const P = compile({
    name: 'reg-void', rows: 4, cols: 4,
    regions: [0, 0, 1, 1, 0, 0, 1, 1, 2, 2, 3, 3, 2, 2, 3, 3],
    clues: [
      { r: 0, c: 0, d: 0, n: 1, region: true },
      { r: 0, c: 2, d: 0, n: 0, region: true },
      { r: 2, c: 0, d: 0, n: 0, region: true },
      { r: 2, c: 2, d: 0, n: -1 },
    ],
  });
  const st = initialState(P);
  assert.equal(balanceBroken(P, st), false, 'void in unnumbered region must not trigger false chessboard balance failure');
  const svg = boardSvg(P);
  assert.doesNotMatch(svg, />-1</, 'void clue must not render "-1" text in print SVG');
});
