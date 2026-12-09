import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, hexStep, decodeSolution, SHADED, E_ON } from '../js/logic.js';
import { clueStates } from '../js/clues.js';
import { makeRng } from '../js/generator.js';
import { generateHex } from '../js/generator_hex.js';

globalThis.document = globalThis.document || { createElementNS: () => ({}) };
const { Board } = await import('../js/board.js');
const stubEl = () => ({ innerHTML: '', addEventListener() {}, querySelector() { return null; }, getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; } });
const count = (s, re) => (s.match(re) || []).length;

const P = compile({ name: 'h', grid: 'hex', rows: 5, cols: 4, clues: [{ r: 1, c: 1, d: 5, n: 1 }, { r: 3, c: 2, d: 3, n: 0 }, { r: 0, c: 3, d: 0, n: -1 }] });

test('hex board: the cell under the centre of every hexagon is that cell, and a point far outside is none', () => {
  const b = new Board(stubEl(), {});
  b.setPuzzle(P);
  for (let r = 0; r < P.rows; r++) for (let c = 0; c < P.cols; c++) {
    const [x, y] = b.hexCenter(r, c);
    assert.equal(b.hexCellAt(x, y), r * P.cols + c);
    // a point a little off the centre (still well inside the hexagon) is the same cell
    assert.equal(b.hexCellAt(x + 6, y - 5), r * P.cols + c);
  }
  assert.equal(b.hexCellAt(-30, -30), -1);
  assert.equal(b.hexCellAt(1000, 1000), -1);
});

test('hex board: adjacent() is exactly the six neighbours (and does not wrap round the edge of a row)', () => {
  const b = new Board(stubEl(), {});
  b.setPuzzle(P);
  for (let a = 0; a < P.N; a++) {
    const want = new Set();
    for (let d = 0; d < 6; d++) { const [r, c] = hexStep((a / P.cols) | 0, a % P.cols, d); if (r >= 0 && c >= 0 && r < P.rows && c < P.cols) want.add(r * P.cols + c); }
    for (let z = 0; z < P.N; z++) assert.equal(b.adjacent(a, z), want.has(z), `${a} - ${z}`);
  }
});

test('hex board: the markup has a hexagon per cell, per clue, per box, and a line per segment', () => {
  const el = stubEl(), b = new Board(el, {});
  b.setPuzzle(P);
  const marks = { cells: new Uint8Array(P.N), edges: new Uint8Array(P.numEdges), auto: new Uint8Array(P.N) };
  marks.cells[0] = 1; marks.cells[7] = 1; marks.cells[17] = 2;
  const edge = P.ed[8 * 6 + 0];                               // cell 8 (a loop cell): its east segment
  marks.edges[edge] = 1;
  b.render(marks, { clueState: clueStates(P, marks), badShaded: new Set() });
  const s = el.innerHTML;
  assert.equal(count(s, /<polygon class="clue-bg/g), 2, 'two arrows');
  assert.equal(count(s, /<polygon class="void-bg/g), 1, 'one void');
  assert.equal(count(s, /<polygon class="shaded/g), 2);
  assert.equal(count(s, /<circle class="dot/g), 1);
  assert.equal(count(s, /<line class="seg"/g), 1);
  assert.equal(count(s, /class="axis-label/g), P.rows + P.cols);
  assert.ok(/class="frame"/.test(s));
});

test('hex generator: a 6x6 puzzle has one solution, falls to propagation plus lookahead, and its solution passes the checker', async () => {
  const { solve, checkSolved } = await import('../js/logic.js');
  const { probe } = await import('../js/generator_hex.js');
  let made = 0;
  for (let k = 1; k <= 4 && made < 2; k++) {
    const g = generateHex(6, 6, makeRng(k), { budgetMs: 30000 });
    if (g.fail) continue;
    made++;
    const Q = g.puzzle;
    const r = solve(Q, { limit: 2 });
    assert.equal(r.count, 1);
    assert.ok(probe(Q).level >= 0, 'solvable by propagation and one-step lookahead');
    const sol = decodeSolution(Q, Q.solution);
    assert.ok(checkSolved(Q, Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0)), sol.e));
    assert.ok(g.arrows.size >= 1 && g.holes.size > g.arrows.size - 1);
    assert.ok([...Q.solution].every((ch) => ch !== undefined));
    assert.equal([...Q.solution].filter((ch) => ch === '#').length, g.arrows.size);
    // no two boxes touch, and no arrow cell is a box
    const boxes = [...Q.solution].map((ch, i) => (ch === 'x' ? i : -1)).filter((i) => i >= 0);
    for (const i of boxes) for (let d = 0; d < 6; d++) assert.ok(!boxes.includes(Q.nb[i * 6 + d]));
  }
  assert.ok(made >= 1, 'at least one of four seeds makes a puzzle');
});

test('findHoles: no two holes touch, enough of them, and exactly one loop runs through the other cells (6x6 and 7x7)', async () => {
  const { findHoles, loopCount, hexAdjacency } = await import('../js/generator_hex.js');
  for (const [rows, cols, seed] of [[6, 6, 1], [6, 6, 2], [7, 7, 3]]) {
    const holes = findHoles(rows, cols, makeRng(seed), { deadline: Date.now() + 60000 });
    assert.ok(holes, `${rows}x${cols} seed ${seed}`);
    assert.ok(holes.size >= 0.2 * rows * cols);
    const adj = hexAdjacency(rows, cols);
    for (const i of holes) for (const j of adj[i]) assert.ok(!holes.has(j), 'holes do not touch');
    const r = loopCount(rows, cols, holes, { limit: 3 });
    assert.equal(r.count, 1);
  }
});

test('generateHex with touching arrows: arrows may touch, boxes never touch, and solutions stay valid', async () => {
  const { checkSolved } = await import('../js/logic.js');
  const { hexAdjacency } = await import('../js/generator_hex.js');
  const adj = hexAdjacency(6, 6);
  let sawTouchingArrows = 0, made = 0;
  for (let k = 1; k <= 10 && made < 6; k++) {
    const g = generateHex(6, 6, makeRng(200 + k), { budgetMs: 15000 });
    if (g.fail) continue;
    made++;
    const Q = g.puzzle;
    const sol = decodeSolution(Q, Q.solution);
    assert.ok(checkSolved(Q, Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0)), sol.e));
    // no two shaded boxes touch
    for (const i of g.holes) {
      if (g.arrows.has(i)) continue;
      for (const j of adj[i]) assert.ok(!(g.holes.has(j) && !g.arrows.has(j)), 'boxes must not touch');
    }
    // check whether any two arrows touch
    for (const i of g.arrows.keys()) {
      if (adj[i].some((j) => g.arrows.has(j))) { sawTouchingArrows++; break; }
    }
  }
  assert.ok(made >= 4, `only made ${made} puzzles`);
  assert.ok(sawTouchingArrows >= 1, 'expected at least one puzzle with touching arrows');
});

test('regular hexagon boards: outer voids omitted, interior voids rendered, D6 symmetryKey, and arrow + regional generation', async () => {
  const { isHexPolygon, hexPolygonVoids, hexPolygonSymmetries, symmetryKey, checkSolved, toCsv, parseCsv } = await import('../js/logic.js');
  const { generateHexRegional } = await import('../js/generator_hex.js');
  const { hexDifficulty } = await import('../js/hexhint.js');
  const { boardSvg } = await import('../js/print.js');
  // 1. Arrow hex on side-4 regular hexagon (radius 3 = 37 cells in 7x7)
  let g = null;
  for (let s = 1; s <= 10 && !g; s++) {
    const r = generateHex(7, 7, makeRng(300 + s), { radius: 3, budgetMs: 15000 });
    if (!r.fail) g = r;
  }
  assert.ok(g, 'generated side-4 arrow hexagon');
  const Q = g.puzzle;
  assert.equal(isHexPolygon(Q), true);
  assert.equal(hexPolygonVoids(3).size, 12);
  const sol = decodeSolution(Q, Q.solution);
  assert.ok(checkSolved(Q, Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0)), sol.e));
  // Render in Board: 0 void-bg (outer corners omitted), outer corner returns -1 in hexCellAt
  const el = stubEl(), b = new Board(el, {});
  b.setPuzzle(Q);
  const marks = { cells: new Uint8Array(Q.N), edges: new Uint8Array(Q.numEdges), auto: new Uint8Array(Q.N) };
  b.render(marks, { clueState: clueStates(Q, marks), badShaded: new Set() });
  assert.equal(count(el.innerHTML, /<polygon class="void-bg/g), 0, 'outer corner voids are not drawn');
  const [ox, oy] = b.hexCenter(0, 0);
  assert.equal(b.hexCellAt(ox, oy), -1, 'outer corner hex is not interactive');
  const [cx, cy] = b.hexCenter(3, 3);
  assert.equal(b.hexCellAt(cx, cy), 3 * 7 + 3, 'center hex is interactive');
  // D6 symmetryKey: rotating clues 60 deg gives the exact same symmetryKey
  const rot60 = hexPolygonSymmetries(3)[1];
  const rotatedRaw = {
    name: 'rot', grid: 'hex', rows: 7, cols: 7,
    clues: Q.clues.map((cl) => {
      if (hexPolygonVoids(3).has(cl.r * 7 + cl.c)) return cl;
      const [nr, nc] = rot60.cell(cl.r, cl.c);
      return { ...cl, r: nr, c: nc, d: cl.n < 0 ? 0 : rot60.dir(cl.d) };
    }),
  };
  assert.equal(symmetryKey(Q), symmetryKey(rotatedRaw), 'D6 rotated hexagon shares symmetryKey');

  // 2. Regional hex on side-4 regular hexagon with 1 center void (36 cells -> trihex tiling)
  const reg = generateHexRegional(7, 7, makeRng(42), { radius: 3, voidStyle: 'center', kind: 'trihex', budgetMs: 20000 });
  assert.ok(reg, 'generated side-4 trihex regional hexagon with center void');
  const R = reg.puzzle;
  assert.equal(isHexPolygon(R), true);
  assert.ok(hexDifficulty(R), 'hexDifficulty solves regional hexagon with interior void');
  const rsol = decodeSolution(R, R.solution);
  assert.ok(checkSolved(R, Uint8Array.from(rsol.cell, (v) => (v === SHADED ? 1 : 0)), rsol.e));
  // CSV round-trip
  const rt = compile(parseCsv(toCsv([R]))[0]);
  assert.equal(isHexPolygon(rt), true);
  assert.equal(symmetryKey(R), symmetryKey(rt));
  // Render in Board & print: exactly 1 interior void-bg drawn (the center void) + void-wall
  b.setPuzzle(R);
  const rmarks = { cells: new Uint8Array(R.N), edges: new Uint8Array(R.numEdges), auto: new Uint8Array(R.N) };
  b.render(rmarks, { clueState: clueStates(R, rmarks), badShaded: new Set() });
  assert.equal(count(el.innerHTML, /<polygon class="void-bg/g), 1, '1 interior void rendered');
  assert.ok(/class="void-wall"/.test(el.innerHTML), 'interior void has thick wall');
  const svg = boardSvg(R, rsol);
  assert.equal(count(svg, /class="void"/g), 1, 'print SVG draws only the 1 interior void');
});

test('regular hexagon axial labels: top-left is A1, center is D4/E5, SW steps preserve letter, and hover highlights both axes', async () => {
  const { hexPolygonVoids, cellName, hexAxialCol } = await import('../js/logic.js');
  for (const [R, wantCenter] of [[2, 'C3'], [3, 'D4'], [4, 'E5'], [5, 'F6']]) {
    const side = 2 * R + 1, outer = hexPolygonVoids(R);
    const clues = [...outer].map((i) => ({ r: (i / side) | 0, c: i % side, d: 0, n: -1 }));
    const H = compile({ name: `h${R}`, grid: 'hex', rows: side, cols: side, clues });
    // center cell
    assert.equal(cellName(H, R * side + R), wantCenter);
    // first active cell in row 0 is A1
    let c0 = 0; while (outer.has(c0)) c0++;
    assert.equal(cellName(H, c0), 'A1');
    // every active cell has a unique name, SW steps preserve letter and increment row, E steps increment letter and preserve row
    const seen = new Set();
    for (let i = 0; i < H.N; i++) {
      if (outer.has(i)) continue;
      const nm = cellName(H, i);
      assert.ok(!seen.has(nm), `duplicate cell name ${nm}`);
      seen.add(nm);
      const r = (i / side) | 0, c = i % side;
      const [sr, sc] = hexStep(r, c, 2); // SW
      if (sr >= 0 && sc >= 0 && sr < side && sc < side && !outer.has(sr * side + sc)) {
        assert.equal(hexAxialCol(R, sr, sc), hexAxialCol(R, r, c), 'SW step preserves diagonal letter');
      }
      const [er, ec] = hexStep(r, c, 0); // E
      if (er >= 0 && ec >= 0 && er < side && ec < side && !outer.has(er * side + ec)) {
        assert.equal(hexAxialCol(R, er, ec), hexAxialCol(R, r, c) + 1, 'E step increments diagonal letter');
      }
    }
    // Board renders 2*(2R+1) perimeter labels (2R+1 rows + 2R+1 diagonals) and hovering center highlights both
    const el = stubEl(), b = new Board(el, {});
    b.setPuzzle(H);
    const marks = { cells: new Uint8Array(H.N), edges: new Uint8Array(H.numEdges), auto: new Uint8Array(H.N) };
    b.hoverCell = R * side + R;
    b.render(marks, { clueState: clueStates(H, marks), badShaded: new Set() });
    assert.equal(count(el.innerHTML, /class="axis-label/g), 2 * side);
    assert.equal(count(el.innerHTML, /class="axis-label[^"]*here/g), 2, 'hovering center highlights row and diagonal');
    assert.ok(el.innerHTML.includes(`here" x="`) && el.innerHTML.includes(`>${R + 1}</text>`));
    assert.ok(el.innerHTML.includes(`>${wantCenter[0]}</text>`));
  }
});
