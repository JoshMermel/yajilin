// Automatic dots on inequality puzzles, one pointer per gesture, and CSV files that are not puzzles.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, compile, decodeSolution, storedSolution, SHADED, CSV_HEADER } from '../js/logic.js';
import { reconcile, applyAutoDots, BOX, DOT } from '../js/marks.js';

globalThis.document = globalThis.document || { createElementNS: () => ({}) };
const { Board } = await import('../js/board.js');

const root = new URL('..', import.meta.url).pathname;
const read = (file) => fs.readFileSync(root + file, 'utf8');

// ---- automatic dots
/** A small seeded generator, so a failure repeats. */
const random = (seed) => () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };

for (const id of ['ineq-8x8', 'ineq-10x10']) {
  test(`${id}: automatic dots from an empty board, or from any of the correct boxes, never land on a box of the solution`, () => {
    const rng = random(12345);
    for (const raw of parseCsv(read(`data/${id}.csv`))) {
      const P = compile(raw), sol = decodeSolution(P, P.solution);
      const boxes = [...Array(P.N).keys()].filter((i) => P.clueAt[i] < 0 && sol.cell[i] === SHADED);
      const subsets = [[], boxes, ...boxes.map((b) => [b]), ...boxes.map((b) => boxes.filter((x) => x !== b)),
        ...P.rays.map((ray) => ray.filter((i) => sol.cell[i] === SHADED)),         // exactly one line's boxes: where a count is reached early
        ...Array.from({ length: 20 }, () => boxes.filter(() => rng() < 0.5))];
      for (const subset of subsets) {
        const m = { cells: new Uint8Array(P.N), edges: new Uint8Array(P.numEdges), auto: new Uint8Array(P.N) };
        for (const i of [...P.boxIdx, ...subset]) m.cells[i] = BOX;
        applyAutoDots(P, m, true);
        const bad = boxes.filter((i) => m.cells[i] === DOT);
        assert.deepEqual(bad, [], `${P.name} with boxes ${subset}`);
      }
    }
  });
}

test('an "at most" clue is full at its number; "at least" and "not" clues only when the line cannot take another box', () => {
  for (const [op, dots] of [['<=', true], ['>=', false], ['!=', false], [undefined, true]]) {
    const P = compile({ name: 't', rows: 1, cols: 6, clues: [{ r: 0, c: 0, d: 1, n: 1, ...(op ? { op } : {}) }] });
    const m = { cells: new Uint8Array(P.N), edges: new Uint8Array(P.numEdges), auto: new Uint8Array(P.N) };
    m.cells[2] = BOX;
    applyAutoDots(P, m, true);
    assert.equal(m.cells[5] === DOT, dots, `operator ${op || '='}`);      // cell 5 is on the line but not next to the box
  }
});

test('tidying a saved position removes automatic dots without a reason and brings back none the player cleared', () => {
  const P = compile({ name: 't', rows: 5, cols: 5, clues: [{ r: 0, c: 0, d: 1, n: 1 }] });
  const m = { cells: new Uint8Array(P.N), edges: new Uint8Array(P.numEdges), auto: new Uint8Array(P.N) };
  m.cells[3] = BOX;
  m.cells[20] = DOT; m.auto[20] = 1;                                 // stale: nothing near it
  m.cells[2] = DOT; m.auto[2] = 1;                                   // still has its reason
  reconcile(P, null, m, false);
  assert.deepEqual([m.cells[20], m.auto[20], m.cells[2], m.cells[1], m.cells[4]], [0, 0, DOT, 0, 0]);
});

// ---- one pointer per gesture
/** A 10x10 board drawn into a stub element that is 456 units wide on screen too, so a cell is 44 pixels and (r, c) is easy to point at. */
function rig() {
  const listeners = {}, log = [];
  const svg = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 464, height: 464 }) };
  const el = { innerHTML: '', addEventListener: (type, f) => { listeners[type] = f; }, querySelector: () => svg, setPointerCapture() {} };
  const board = new Board(el, {
    onStart: () => log.push('start'), onEnd: (cancelled) => log.push(cancelled ? 'cancel' : 'end'),
    onTap: (i) => log.push(`tap ${i}`), onStep: (a, b) => log.push(`step ${a} ${b}`),
  });
  board.setPuzzle(compile({ name: 'p', rows: 10, cols: 10, clues: [] }));
  const send = (type, pointerId, c, r = 0, more = {}) => listeners[type]({
    pointerId, pointerType: 'touch', isPrimary: pointerId === 1, button: 0, target: el,
    clientX: 4 + 16 + c * 44 + 22, clientY: 4 + 16 + r * 44 + 22, ...more,
  });
  return { board, log, send, take: () => log.splice(0) };
}

test('one finger draws', () => {
  const { send, take } = rig();
  send('pointerdown', 1, 0); send('pointermove', 1, 2); send('pointerup', 1, 2);
  assert.deepEqual(take(), ['start', 'step 0 1', 'step 1 2', 'end']);
});

test('a second finger before the first has moved cancels the gesture and draws nothing', () => {
  const { board, send, take } = rig();
  send('pointerdown', 1, 0); send('pointerdown', 2, 6);
  send('pointermove', 1, 0); send('pointermove', 2, 7); send('pointerup', 2, 7); send('pointermove', 1, 3); send('pointerup', 1, 3);
  assert.deepEqual(take(), ['start', 'cancel']);
  assert.equal(board.gesture, null);
  send('pointerdown', 1, 4); send('pointerup', 1, 4);
  assert.deepEqual(take(), ['start', 'tap 4', 'end'], 'the board is free again');
});

test('a second finger during a stroke is ignored: its moves, release and cancel leave the stroke alone', () => {
  const { send, take } = rig();
  send('pointerdown', 1, 0); send('pointermove', 1, 1);
  send('pointerdown', 2, 6, 5); send('pointermove', 2, 8, 5); send('pointercancel', 2, 8, 5); send('pointerup', 2, 8, 5); send('lostpointercapture', 2, 8, 5);
  send('pointermove', 1, 2); send('pointerup', 1, 2);
  assert.deepEqual(take(), ['start', 'step 0 1', 'step 1 2', 'end']);
});

test('a stroke the browser cancels (a second finger starting to zoom) keeps the lines already drawn; an unfinished tap does nothing', () => {
  const { board, send, take } = rig();
  send('pointerdown', 1, 0); send('pointermove', 1, 1); send('pointerdown', 2, 6, 5); send('pointercancel', 1, 1); send('pointercancel', 2, 6, 5);
  assert.deepEqual(take(), ['start', 'step 0 1', 'end']);
  assert.equal(board.gesture, null);
  send('pointerdown', 1, 4); send('pointercancel', 1, 4);
  assert.deepEqual(take(), ['start', 'cancel']);
});

test('a pointer lost without pointerup does not wedge the board', () => {
  // told by the browser that the capture is gone: a stroke stays, an unfinished tap does nothing
  const a = rig();
  a.send('pointerdown', 1, 0); a.send('pointermove', 1, 1); a.send('lostpointercapture', 1, 1);
  assert.deepEqual(a.take(), ['start', 'step 0 1', 'end']);
  assert.equal(a.board.gesture, null);
  a.send('pointerdown', 5, 3); a.send('lostpointercapture', 5, 3);
  assert.deepEqual(a.take(), ['start', 'cancel']);
  // told nothing: the next first finger takes over
  const b = rig();
  b.send('pointerdown', 7, 0, 0, { isPrimary: true }); b.send('pointermove', 7, 1);
  b.send('pointerdown', 8, 4, 0, { isPrimary: true }); b.send('pointerup', 8, 4);
  assert.deepEqual(b.take(), ['start', 'step 0 1', 'end', 'start', 'tap 4', 'end']);
  // a mouse keeps its id
  const c = rig(), mouse = { pointerType: 'mouse', isPrimary: true };
  c.send('pointerdown', 1, 0, 0, mouse); c.send('pointerdown', 1, 4, 0, mouse); c.send('pointerup', 1, 4, 0, mouse);
  assert.deepEqual(c.take(), ['start', 'cancel', 'start', 'tap 4', 'end']);
  // another kind of pointer is a second pointer: the one after it gets through
  const d = rig();
  d.send('pointerdown', 1, 0);
  d.send('pointerdown', 9, 4, 0, mouse);
  d.send('pointerdown', 9, 4, 0, mouse); d.send('pointerup', 9, 4, 0, mouse);
  assert.deepEqual(d.take(), ['start', 'cancel', 'start', 'tap 4', 'end']);
});

// ---- CSV files
const row = (over = {}) => Object.values({ name: 'a', rows: 3, cols: 3, clues: '0:0:R:1', solution: '', rules: '', tier: '', score: '', boxes: '', ...over }).join(',');

test('a CSV needs no header line', () => {
  assert.equal(parseCsv(row()).length, 1);
  assert.equal(parseCsv(`${CSV_HEADER}\n# a comment\n\n${row()}\n`).length, 1);
  assert.equal(parseCsv('').length, 0);
});

test('a bad row is rejected with its line number and what is wrong', () => {
  const bad = [
    [{ rows: 0 }, /rows/], [{ cols: 'x' }, /cols/], [{ cols: 2.5 }, /cols/], [{ rows: 1000 }, /rows/],
    [{ clues: '3:0:R:1' }, /off the/], [{ clues: '0:3:R:1' }, /off the/], [{ clues: ':0:R:1' }, /position/], [{ clues: '-1:0:R:1' }, /position/],
    [{ clues: '0:0:R' }, /bad clue/], [{ clues: '0:0:X:1' }, /direction/], [{ clues: '0:0::1' }, /direction/], [{ clues: '0:0:UR:1' }, /direction/],
    [{ clues: '0:0:A:1' }, /direction/], [{ clues: '0:0:R:one' }, /number/], [{ clues: '0:0:G:-1' }, /number/],
    [{ boxes: '3:0' }, /off the/], [{ boxes: '1' }, /bad box/], [{ boxes: '1:b' }, /position/],
    [{ solution: 'xx' }, /solution/], [{ regions: '0.0.0' }, /regions/], [{ regions: '0.0.0.0.0.0.0.0.99' }, /region/], [{ regions: '0.0.0.0.0.0.0.0.a' }, /region/],
  ];
  for (const [over, why] of bad) assert.throws(() => parseCsv(`${CSV_HEADER}\n${row(over)}`), (e) => /^line 2: /.test(e.message) && why.test(e.message), JSON.stringify(over));
  assert.throws(() => parseCsv('<!DOCTYPE html>\n<p>Not found</p>'), /line 1/);
});

test('every CSV the app lists still parses and compiles', () => {
  const manifest = JSON.parse(read('data/manifest.json'));
  for (const b of manifest.books) {
    const puzzles = parseCsv(read(b.file));
    assert.equal(puzzles.length, b.count, b.id);
    for (const p of puzzles) {
      const P = compile(p);
      if (P.solution) assert.ok(storedSolution(P), `${b.id} ${P.name}: the stored solution is used`);
    }
  }
});

test('a stored solution that does not solve its puzzle is not used', () => {
  for (const file of ['data/8x8.csv', 'data/hex-5x5.csv']) {
    const raw = parseCsv(read(file))[0], other = parseCsv(read(file))[1];
    assert.ok(storedSolution(compile(raw)), file);
    const box = raw.solution.indexOf('x');
    for (const solution of ['', 'z'.repeat(raw.solution.length), 'x'.repeat(raw.solution.length), '#'.repeat(raw.solution.length), other.solution,
      `${raw.solution.slice(0, box)}#${raw.solution.slice(box + 1)}`]) {
      assert.equal(storedSolution(compile({ ...raw, solution })), null, `${file}: ${solution}`);
    }
  }
});

test('the frame experiment is not listed in the picker', () => {
  assert.equal(JSON.parse(read('data/manifest.json')).books.find((b) => b.id === 'frame-experiment').hidden, true);
});

test('no listed book has an arrow that counts nothing: every arrow has a cell in its line that is not an arrow itself', async () => {
  const { emptyLineArrows } = await import('../js/logic.js');
  const manifest = JSON.parse(read('data/manifest.json'));
  let checked = 0;
  for (const b of manifest.books.filter((x) => !x.hidden)) {
    for (const raw of parseCsv(read(b.file))) {
      checked++;
      assert.deepEqual(emptyLineArrows(compile(raw)), [], `${b.id} ${raw.name}`);
    }
  }
  assert.ok(checked > 5000, `${checked} puzzles`);
});
