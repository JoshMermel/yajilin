import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, compile, decodeSolution, SHADED, E_ON } from '../js/logic.js';
import { parseSelection, layoutFor, planPrint, boardSvg, SIZES, PAGE, PAPERS, BINDING_MM, MIN_ANSWERS, MIN_ANSWER_MM, answerLayout, pageRule, SITE_URL, SITE_TEXT, MAX_PRINT } from '../js/print.js';

const root = new URL('..', import.meta.url).pathname;
const load = (id) => parseCsv(fs.readFileSync(`${root}data/${id}.csv`, 'utf8')).map(compile);

test('parseSelection: ranges, lists, spaces around dashes, and clear errors', () => {
  assert.deepEqual(parseSelection('1-3, 7', 10).ids, [1, 2, 3, 7]);
  assert.deepEqual(parseSelection('5 - 6 2', 10).ids, [2, 5, 6]);
  assert.deepEqual(parseSelection('3,3,3-4', 10).ids, [3, 4]);
  assert.match(parseSelection('', 10).error, /Enter the puzzles/);
  assert.match(parseSelection('abc', 10).error, /isn't a puzzle number/);
  assert.match(parseSelection('0', 10).error, /1 to 10/);
  assert.match(parseSelection('9-11', 10).error, /1 to 10/);
  assert.match(parseSelection('5-3', 10).error, /backwards/);
  assert.match(parseSelection(`1-${MAX_PRINT + 1}`, MAX_PRINT + 5).error, /at most/);
});

test('the site is named in the booklet: the header link goes to the real play URL, and so does the README', () => {
  assert.equal(SITE_URL, 'https://joshmermelstein.com/yajilin/');
  assert.equal(SITE_TEXT, 'joshmermelstein.com/yajilin');
  assert.ok(fs.readFileSync(`${root}README.md`, 'utf8').includes(SITE_URL));
});

test('layout: boards are placed by cell size, and bigger boards mean fewer per page', () => {
  const small = layoutFor(load('bonus-intro').slice(0, 4), SIZES.comfortable.puzzle);         // 5x5 boards
  const big = layoutFor(load('bonus-longway-12x12').slice(0, 4), SIZES.comfortable.puzzle);         // 10x10 and up
  assert.ok(small.perPage > big.perPage, `${small.perPage} vs ${big.perPage}`);
  assert.ok(layoutFor(load('bonus-longway-12x12').slice(0, 4), SIZES.compact.puzzle).perPage >= big.perPage);
  assert.equal(small.cols * small.rows, small.perPage);
});

test('every puzzle of every shipped book fits on a page of each paper at both sizes, with cells big enough to read', () => {
  const manifest = JSON.parse(fs.readFileSync(`${root}data/manifest.json`, 'utf8'));
  for (const b of manifest.books) {
    const ps = load(b.id);
    // the biggest board of the book on its own (the layout is set by the biggest board)
    const biggest = ps.reduce((m, p) => (p.rows * p.cols > m.rows * m.cols ? p : m));
    for (const size of Object.keys(SIZES)) {
      for (const [paper, sheet] of Object.entries(PAPERS)) {
        for (const binding of [false, true]) {
          const L = layoutFor([biggest], SIZES[size].puzzle, { paper, binding }), where = `${b.id} ${size} ${paper}${binding ? ' bound' : ''}`;
          const width = sheet.w - (binding ? BINDING_MM : 0);
          assert.ok(L.cellMm >= 3.9, `${where}: cells ${L.cellMm.toFixed(2)} mm`);
          assert.ok(L.cols >= 1 && L.rows >= 1 && L.perPage >= 1);
          assert.ok(biggest.cols * L.cellMm <= width + 1e-6 && biggest.rows * L.cellMm <= sheet.h - PAGE.head + 1e-6, `${where}: does not fit`);
        }
      }
    }
  }
});

test('A5 and half letter: a 20x36 fits on one page, and each asks for its own sheet', () => {
  const tall = load('20x36').slice(0, 3), small = load('8x8').slice(0, 12);
  for (const [paper, wide, high, least] of [['a5', 148, 210, 4.7], ['half-letter', 5.5 * 25.4, 8.5 * 25.4, 4.9]]) {
    const L = layoutFor(tall, SIZES.comfortable.puzzle, { paper }), sheet = PAPERS[paper];
    assert.equal(L.perPage, 1);
    assert.ok(L.cellMm > least, `${paper}: cells ${L.cellMm.toFixed(2)} mm`);
    assert.equal(planPrint({ puzzles: tall, ids: [1, 2, 3], paper }).puzzlePages, 3);
    assert.ok(layoutFor(small, SIZES.compact.puzzle, { paper }).perPage < layoutFor(small, SIZES.compact.puzzle).perPage);
    assert.ok(sheet.w + 2 * sheet.margin <= wide + 1e-6 && sheet.h + 2 * sheet.margin <= high + 1e-6, `${paper}: the area and its margins fit the sheet`);
  }
  assert.equal(pageRule('a5'), '@media print { @page { size: A5 portrait; margin: 8mm; } }');
  assert.equal(pageRule('half-letter'), '@media print { @page { size: 5.5in 8.5in; margin: 8mm; } }');
  assert.equal(pageRule('standard'), '');
  assert.ok(fs.readFileSync(`${root}style.css`, 'utf8').includes(`@page { margin: ${PAPERS.standard.margin}mm; }`));
});

test('room for binding: the inner edge is the left of odd pages and the right of even ones, and boards are laid out in what is left', () => {
  const css = fs.readFileSync(`${root}style.css`, 'utf8');
  assert.ok(css.includes(`.print-page:nth-child(odd) { padding-left: ${BINDING_MM}mm; }`));
  assert.ok(css.includes(`.print-page:nth-child(even) { padding-right: ${BINDING_MM}mm; }`));
  const wide = load('20x20').slice(0, 1);                                       // a board the page's width limits
  const free = layoutFor(wide, 99, { paper: 'half-letter' }), bound = layoutFor(wide, 99, { paper: 'half-letter', binding: true });
  assert.ok(bound.cellMm < free.cellMm);
  const tall = load('20x36').slice(0, 1);                                       // a board its height limits loses nothing
  assert.equal(layoutFor(tall, 99, { paper: 'half-letter', binding: true }).cellMm, layoutFor(tall, 99, { paper: 'half-letter' }).cellMm);
});

test('a bound booklet never opens with answers beside the last puzzle: a blank page follows an even number of puzzle pages', () => {
  const ps = load('20x36');
  const plan = (count, more) => planPrint({ puzzles: ps, ids: Array.from({ length: count }, (_, i) => i + 1), paper: 'half-letter', ...more });
  const key = [1, 2, 3, 4];
  assert.equal(plan(4, { binding: true, keyIds: key }).blankPages, 1);
  assert.equal(plan(3, { binding: true, keyIds: key.slice(0, 3) }).blankPages, 0, 'the answers are already on the back of the last puzzle');
  assert.equal(plan(4, { binding: false, keyIds: key }).blankPages, 0);
  assert.equal(plan(4, { binding: true }).blankPages, 0, 'no answers, nothing to hide');
});

test('the answer key puts at least four on a page in every shipped book, shrinking only the boards that need it', () => {
  const manifest = JSON.parse(fs.readFileSync(`${root}data/manifest.json`, 'utf8'));
  for (const b of manifest.books) {
    const ps = load(b.id), biggest = [ps.reduce((m, p) => (p.rows * p.cols > m.rows * m.cols ? p : m))];
    for (const [size, { answer }] of Object.entries(SIZES)) {
      for (const paper of Object.keys(PAPERS)) {
        for (const binding of [false, true]) {
          const usual = layoutFor(biggest, answer, { answer: true, paper, binding }), key = answerLayout(biggest, answer, { paper, binding });
          const where = `${b.id} ${size} ${paper}${binding ? ' bound' : ''}`;
          assert.ok(key.perPage >= MIN_ANSWERS && key.cellMm >= MIN_ANSWER_MM, `${where}: ${key.perPage} a page at ${key.cellMm.toFixed(2)} mm`);
          if (usual.perPage >= MIN_ANSWERS) assert.deepEqual(key, usual, where);
          else assert.ok(key.cellMm < usual.cellMm, where);
        }
      }
    }
  }
  const plan = planPrint({ puzzles: load('20x36'), ids: [1, 2, 3, 4, 5], keyIds: [1, 2, 3, 4, 5], paper: 'half-letter', binding: true });
  assert.equal(plan.keyPerPage, 4);
  assert.equal(plan.keyPages, 2);
});

test('planPrint counts the pages of the puzzles and of the answer key', () => {
  const ps = load('bonus-intro');
  const ids = Array.from({ length: 30 }, (_, i) => i + 1);
  const none = planPrint({ puzzles: ps, ids, keyIds: [], size: 'comfortable' });
  assert.equal(none.keyPages, 0);
  assert.equal(none.puzzlePages, Math.ceil(30 / none.perPage));
  const withKey = planPrint({ puzzles: ps, ids, keyIds: ids, size: 'comfortable' });
  assert.ok(withKey.keyPerPage >= withKey.perPage, 'answers are drawn smaller, so at least as many fit');
  assert.equal(withKey.keyPages, Math.ceil(30 / withKey.keyPerPage));
});

test('boardSvg: every clue has its number and an arrow; the answer adds the boxes and exactly the loop', () => {
  for (const P of load('bonus-longway-12x12').slice(0, 3).concat(load('bonus-skyscraper-8x36').slice(0, 2))) {
    const blank = boardSvg(P);
    assert.equal((blank.match(/class="num"/g) || []).length, P.clues.length);
    assert.equal((blank.match(/class="arrow"/g) || []).length, P.clues.length);
    assert.equal((blank.match(/class="clue"/g) || []).length, P.clues.length);
    assert.ok(!/class="loop"/.test(blank), 'the puzzle itself shows no loop');
    const sol = decodeSolution(P, P.solution);
    const ans = boardSvg(P, sol);
    let boxes = 0, segs = 0;
    for (let i = 0; i < P.N; i++) if (P.clueAt[i] < 0 && sol.cell[i] === SHADED) boxes++;
    for (let x = 0; x < P.numEdges; x++) if (sol.e[x] === E_ON) segs++;
    assert.equal((ans.match(/class="box"/g) || []).length, boxes);
    assert.equal((ans.match(/class="loop"/g) || []).length, segs);
    for (const n of P.clues.map((c) => c.n)) assert.ok(blank.includes(`>${n}</text>`));
    assert.ok(blank.startsWith('<svg') && blank.endsWith('</svg>'));
  }
});

test('pre-placed boxes are drawn on the puzzle itself, not only in the answer', () => {
  const P = compile({ name: 'x', rows: 4, cols: 4, clues: [{ r: 0, c: 0, d: 1, n: 0 }], boxes: [{ r: 2, c: 2 }] });
  assert.equal((boardSvg(P).match(/class="box"/g) || []).length, 1);
});

test('a void cell prints as a darker cell with a cross, no number and no arrow, and it is not counted as a clue', () => {
  const P = compile({ name: 'v', rows: 3, cols: 4, clues: [{ r: 0, c: 0, d: 1, n: 1 }, { r: 1, c: 2, d: 0, n: -1 }] });
  const svg = boardSvg(P);
  assert.equal((svg.match(/class="void"/g) || []).length, 1);
  assert.equal((svg.match(/class="void-x"/g) || []).length, 1);
  assert.equal((svg.match(/class="clue"/g) || []).length, 1, 'only the real arrow is a clue cell');
  assert.equal((svg.match(/class="num"/g) || []).length, 1);
  assert.equal((svg.match(/class="arrow"/g) || []).length, 1);
});

test('a hex board prints hexagons: a clue and an arrow per arrow cell, and the answer adds the boxes and exactly the loop; its size counts the half-cell shift', async () => {
  const { parseCsv, compile, decodeSolution, E_ON, SHADED } = await import('../js/logic.js');
  const { boardUnits } = await import('../js/print.js');
  const fs = await import('node:fs');
  const P = compile(parseCsv(fs.readFileSync(new URL('../data/hex-side-4.csv', import.meta.url), 'utf8'))[10]);
  const blank = boardSvg(P);
  const arrowCount = P.clues.filter((c) => c.n >= 0).length;
  assert.equal((blank.match(/class="clue"/g) || []).length, arrowCount);
  assert.equal((blank.match(/class="arrow"/g) || []).length, arrowCount);
  assert.equal((blank.match(/class="box"/g) || []).length, 0);
  const sol = decodeSolution(P, P.solution);
  const ans = boardSvg(P, sol);
  assert.equal((ans.match(/class="box"/g) || []).length, [...P.solution].filter((ch) => ch === 'x').length);
  assert.equal((ans.match(/class="loop"/g) || []).length, [...sol.e].filter((v) => v === E_ON).length);
  assert.ok(sol.cell.some((v) => v === SHADED));
  const [w, h] = boardUnits(P);
  assert.ok(w > P.cols && w < P.cols + 0.5 && h < P.rows, 'hex polygon width matches its widest row without the extra half-cell shift, shorter than the rows (hex rows nest)');
  const m = /viewBox="([-\d. ]+)"/.exec(ans)[1].split(' ').map(Number);
  assert.ok(Math.abs(m[0] - (0.5 - 0.06)) < 0.01, 'odd-radius hex polygon viewBox starts at x = 0.5 - pad so it centers over its caption');
  assert.ok(Math.abs(m[2] - w) < 0.05 && Math.abs(m[3] - h) < 0.05, 'the svg box matches boardUnits');
  const rectHex = compile({ name: 'rh', grid: 'hex', rows: 4, cols: 4, clues: [] });
  assert.ok(boardUnits(rectHex)[0] > 4.5, 'rectangular hex boards still include the half-cell shift');
  // a pre-placed box is part of the puzzle, so the blank page shows it too (no hex book has one yet; a loaded file may)
  const raw = parseCsv(fs.readFileSync(new URL('../data/hex-side-4.csv', import.meta.url), 'utf8'))[10], at = raw.solution.indexOf('x');
  const withBox = compile({ ...raw, boxes: [{ r: Math.floor(at / raw.cols), c: at % raw.cols }] });
  assert.equal((boardSvg(withBox).match(/class="box"/g) || []).length, 1);
});

test('printed boards use no class that the app stylesheet styles (a CSS rule would override the drawing, e.g. a heavy .frame outline)', () => {
  const css = fs.readFileSync(`${root}style.css`, 'utf8');
  const styled = new Set([...css.matchAll(/\.([a-z][\w-]*)/gi)].map((m) => m[1]));
  for (const id of ['hex-side-4', 'bonus-5x5']) {
    const file = `${root}data/${id}.csv`;
    if (!fs.existsSync(file)) continue;
    const P = compile(parseCsv(fs.readFileSync(file, 'utf8'))[3]);
    const svg = boardSvg(P, decodeSolution(P, P.solution));
    const used = new Set([...svg.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
    for (const c of used) if (c !== 'print-board') assert.ok(!styled.has(c), `${id}: class "${c}" is styled by style.css`);
  }
});
