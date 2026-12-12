// Printable booklets: pick puzzles from the current book and print them (or "Save as PDF" in the browser's print dialog), optionally
// followed by an answer key. Boards are drawn as plain SVG with fixed colours, so a booklet looks the same in dark mode and on paper.
// (Same design as polyomino-panel's print.js.)
//
// buildPrintRoot() fills the hidden #print-root element; style.css shows only that element while printing (see "Printing" there).
// Everything except buildPrintRoot is pure (no DOM), so the layout and the drawing can be tested in node.
import { SHADED, E_ON, hexStep, isHexPolygon, hexPolygonVoids } from './logic.js';
import { hexClueLayout, HEX_UNIT } from './hexarrow.js';

const INK = '#111', GRID = '#9a9a9a', CLUE_BG = '#dcdcdc', VOID_BG = '#b4b4b4';
export const MAX_PRINT = 500;
/** Linked from the header of every page, so a PDF leads back to the puzzles (and a paper copy shows where they came from). */
export const SITE_URL = 'https://joshmermelstein.com/yajilin/';
export const SITE_TEXT = SITE_URL.replace(/^https:\/\//, '').replace(/\/$/, '');

// "1-10, 15, 20-22" -> { ids: [1..10, 15, 20, 21, 22] } (ascending, no repeats) or { error }.
export function parseSelection(text, total) {
  // "1 - 5" means 1-5: close up spaces around dashes before splitting on commas and spaces
  const parts = text.replace(/\s*[-–]\s*/g, '-').split(/[,\s]+/).filter(Boolean);
  if (!parts.length) return { error: 'Enter the puzzles to print, for example 1-10 or 3, 7, 12.' };
  const ids = new Set();
  for (const part of parts) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return { error: `"${part}" isn't a puzzle number or range.` };
    const a = Number(m[1]), b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b < 1 || a > total || b > total) return { error: `This book has puzzles 1 to ${total}.` };
    if (b < a) return { error: `"${part}" is backwards.` };
    for (let i = a; i <= b; i++) ids.add(i);
  }
  if (ids.size > MAX_PRINT) return { error: `Please print at most ${MAX_PRINT} puzzles at a time.` };
  return { ids: [...ids].sort((x, y) => x - y) };
}

// --- Page layout ---------------------------------------------------------------------------------------------
// Boards are laid out by CELL SIZE, not by a fixed count: every board in the selection is drawn with cells of about SIZES[size]
// millimetres (a puzzle needs room to draw a loop in, an answer only has to show it), and a page carries as many columns and rows of
// them as fit on the chosen paper.
export const SIZES = {
  comfortable: { label: 'Comfortable', puzzle: 7, answer: 4 },
  compact: { label: 'Compact', puzzle: 5.5, answer: 3.2 },
};
// `w` x `h` is a paper's printable area in mm: the sheet less `margin` on every side. 'standard' is the smaller of A4 and Letter, so one
// layout serves both, and its margin is the one in style.css. A paper with a `sheet` also asks the print dialog for that sheet (pageRule),
// and `name` is what to choose there.
export const PAPERS = {
  standard: { w: 186, h: 255, margin: 12 },
  a5: { w: 132, h: 194, margin: 8, sheet: 'A5 portrait', name: 'A5' },
  'half-letter': { w: 123.7, h: 199.9, margin: 8, sheet: '5.5in 8.5in', name: 'half letter (5.5 × 8.5 in)' },
};
/** With room for binding, each page leaves this much more (mm) on its inner edge: left on odd pages, right on even ones (style.css). */
export const BINDING_MM = 5;
export const PAGE = { head: 14, caption: 8.5, colGap: 5, rowGap: 6 };      // mm, the same on every paper
const paperOf = (id) => PAPERS[id] ?? PAPERS.standard;

/** The CSS that sets the sheet and its margins for a booklet, or '' where style.css already does. */
export function pageRule(id) {
  const { sheet, margin } = paperOf(id);
  return sheet ? `@media print { @page { size: ${sheet}; margin: ${margin}mm; } }` : '';
}
const BOARD_PAD = 0.12;       // a board's svg is this many cell units wider and taller than its cells (see boardSvg)
const CAPTION_CHAR_MM = 2.0;  // a caption's text is about 2 mm a character at 3.6 mm type

// A hex cell is 1 unit wide (flat side to flat side), so its circumradius is HR, a row is 1.5 HR below the last, and an odd row sits half a cell right.
const HR = 1 / Math.sqrt(3);
/** A hex board's size in cell units (without the pad). */
const hexUnits = (P) => [P.cols + 0.5, 1.5 * HR * P.rows + HR / 2];

/** A puzzle's board size in cell units. */
export const boardUnits = (P) => { const [w, h] = P.hex ? hexUnits(P) : [P.cols, P.rows]; return [w + BOARD_PAD, h + BOARD_PAD]; };

/** How wide a caption is, in mm ('#', up to three digits, ' · ' and the tier). */
export function captionMm(P, answer = false) {
  const chars = 1 + 3 + (!answer && P.tier ? 3 + P.tier.length : 0);
  return chars * CAPTION_CHAR_MM;
}

/** The grid of boards on a page for these puzzles: { cellMm, cols, rows, perPage }. The cell size is `cellMm`, shrunk if the biggest
 *  board would not fit on a page at that size. All boards share the cell size and the grid (the biggest board sets it). */
export function layoutFor(puzzles, cellMm, { answer = false, paper = 'standard', binding = false } = {}) {
  const { h: areaH, w: fullW } = paperOf(paper), areaW = fullW - (binding ? BINDING_MM : 0);
  let w = 0, h = 0;
  for (const p of puzzles) { const [pw, ph] = boardUnits(p); w = Math.max(w, pw); h = Math.max(h, ph); }
  if (!w) return { cellMm, cols: 1, rows: 1, perPage: 1 };
  const cell = Math.min(cellMm, areaW / w, (areaH - PAGE.head - PAGE.caption) / h);
  const boardH = h * cell;
  let itemW = 0;
  for (const p of puzzles) itemW = Math.max(itemW, boardUnits(p)[0] * cell, captionMm(p, answer));
  const cols = Math.max(1, Math.floor((areaW + PAGE.colGap) / (itemW + PAGE.colGap)));
  const rows = Math.max(1, Math.floor((areaH - PAGE.head + PAGE.rowGap) / (boardH + PAGE.caption + PAGE.rowGap)));
  return { cellMm: cell, cols, rows, perPage: cols * rows };
}

// An answer only has to be compared with, so to save paper big boards are shrunk until MIN_ANSWERS fit on a page, down to cells of
// MIN_ANSWER_MM (a board that would need smaller ones keeps the usual layout).
export const MIN_ANSWERS = 4, MIN_ANSWER_MM = 2;

/** The answer key's grid: layoutFor at `cellMm`, or at the largest cell size below it that puts MIN_ANSWERS on a page. */
export function answerLayout(puzzles, cellMm, { paper, binding } = {}) {
  const at = (mm) => layoutFor(puzzles, mm, { answer: true, paper, binding });
  const usual = at(cellMm);
  if (usual.perPage >= MIN_ANSWERS || at(MIN_ANSWER_MM).perPage < MIN_ANSWERS) return usual;
  let fits = MIN_ANSWER_MM, tooBig = cellMm;             // (bigger cells never put more on a page, so halve the gap between these)
  while (tooBig - fits > 0.001) {
    const mid = (fits + tooBig) / 2;
    if (at(mid).perPage >= MIN_ANSWERS) fits = mid; else tooBig = mid;
  }
  return at(fits);
}

/** How many pages a booklet takes and how many boards go on each. `keyIds` are the puzzles that have an answer (none: no key).
 *  A bound booklet shows pages side by side as 2|3, 4|5, ...: after an even number of puzzle pages, the first answer page would face the
 *  last puzzle, so a blank page goes between them (`blankPages`). */
export function planPrint({ puzzles, ids, keyIds = [], size = 'comfortable', paper = 'standard', binding = false }) {
  const { puzzle: puzzleMm, answer: answerMm } = SIZES[size] ?? SIZES.comfortable;
  const puzzleLayout = layoutFor(ids.map((id) => puzzles[id - 1]), puzzleMm, { paper, binding });
  const keyLayout = keyIds.length ? answerLayout(keyIds.map((id) => puzzles[id - 1]), answerMm, { paper, binding }) : null;
  const puzzlePages = Math.ceil(ids.length / puzzleLayout.perPage);
  return {
    puzzleLayout, keyLayout,
    perPage: puzzleLayout.perPage, keyPerPage: keyLayout?.perPage ?? 0,
    puzzlePages,
    blankPages: binding && keyLayout && puzzlePages % 2 === 0 ? 1 : 0,
    keyPages: keyLayout ? Math.ceil(keyIds.length / keyLayout.perPage) : 0,
  };
}

// --- Drawing -------------------------------------------------------------------------------------------------
const f = (v) => +v.toFixed(3);
const H = Math.SQRT1_2;
const VEC = [[0, -1], [1, 0], [0, 1], [-1, 0], [H, -H], [H, H], [-H, H], [-H, -H]];     // arrow directions: 0 up, 1 right, 2 down, 3 left, then up-right, down-right, down-left, up-left
const HEX_VEC = HEX_UNIT;     // hex arrows: east, south-east, south-west, west, north-west, north-east

/** An arrow centred at (x, y), `len` long, pointing in direction d, as lines (no font needed, so it prints the same everywhere). */
function arrowMarkup(x, y, d, len, vec = VEC) {
  const [ux, uy] = vec[d], h = len / 2, head = len * 0.36;
  const tx = x + ux * h, ty = y + uy * h;
  // the two barbs of the head: the shaft direction turned by +-135 degrees
  const barb = (sign) => { const a = Math.atan2(uy, ux) + sign * (Math.PI * 3 / 4); return `M${f(tx)} ${f(ty)}L${f(tx + Math.cos(a) * head)} ${f(ty + Math.sin(a) * head)}`; };
  return `<path class="arrow" d="M${f(x - ux * h)} ${f(y - uy * h)}L${f(tx)} ${f(ty)}${barb(1)}${barb(-1)}" fill="none" stroke="${INK}" stroke-width="0.075" stroke-linecap="round" stroke-linejoin="round"/>`;
}

/** A clue's number, with its operator (at least, at most, not) small in front of it. */

/**
 * One board as an SVG string (a cell is 1 unit). `sol` (decoded solution: { cell, e }) draws the answer: the boxes and the loop.
 * Clue cells are grey with the number and an arrow; pre-placed boxes are always drawn.
 */
export function boardSvg(P, sol = null) {
  if (P.hex) return hexBoardSvg(P, sol);
  const { rows, cols } = P, pad = 0.06;
  let g = `<rect x="0" y="0" width="${cols}" height="${rows}" fill="#fff"/>`;
  for (const cl of P.clues) {
    const x = cl.c, y = cl.r, horiz = cl.d === 1 || cl.d === 3;
    if (cl.region) continue;              // regional: the numbers are drawn on top of the board below
    if (cl.n < 0) {                       // a void cell: darker grey crossed out, so it reads on a black-and-white printer too
      g += `<rect class="void" x="${x}" y="${y}" width="1" height="1" fill="${VOID_BG}"/>`;
      g += `<path class="void-x" d="M${x + 0.12} ${y + 0.12}L${x + 0.88} ${y + 0.88}M${x + 0.88} ${y + 0.12}L${x + 0.12} ${y + 0.88}" stroke="${INK}" stroke-width="0.06" stroke-linecap="round" opacity="0.55"/>`;
      continue;
    }
    g += `<rect class="clue" x="${x}" y="${y}" width="1" height="1" fill="${CLUE_BG}"/>`;
    if (cl.koburin) {
      const mx = x + 0.5, my = y + 0.5;
      if (cl.koburin === 'minesweeper') {
        const r = 0.38, a = r * (Math.SQRT2 - 1);
        const pts = [[mx - a, my - r], [mx + a, my - r], [mx + r, my - a], [mx + r, my + a], [mx + a, my + r], [mx - a, my + r], [mx - r, my + a], [mx - r, my - a]]
          .map(([px, py]) => `${f(px)},${f(py)}`).join(' ');
        g += `<polygon class="oct" points="${pts}" fill="none" stroke="${INK}" stroke-width="0.055" stroke-linejoin="round"/>`;
      }
      g += `<text class="num" x="${f(mx)}" y="${f(my + (cl.koburin === 'minesweeper' ? 0.155 : 0.18))}" font-size="${cl.koburin === 'minesweeper' ? '0.44' : '0.52'}" font-weight="700" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" fill="${INK}">${cl.n}</text>`;
    } else {
      // number and arrow stack for sideways arrows and sit side by side for vertical ones, as on screen
      const nx = x + 0.5 - (horiz ? 0 : 0.17), ny = y + 0.5 + (horiz ? -0.2 : 0);
      const ax = x + 0.5 + (horiz ? 0 : 0.26), ay = y + 0.5 + (horiz ? 0.25 : 0);
      g += `<text class="num" x="${f(nx)}" y="${f(ny + 0.16)}" font-size="0.46" font-weight="700" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" fill="${INK}">${cl.n}</text>`;
      g += arrowMarkup(ax, ay, cl.d, horiz ? 0.42 : 0.46);
    }
  }
  for (let i = 1; i < cols; i++) g += `<line x1="${i}" y1="0" x2="${i}" y2="${rows}" stroke="${GRID}" stroke-width="0.025" stroke-dasharray="0.07 0.06"/>`;
  for (let i = 1; i < rows; i++) g += `<line x1="0" y1="${i}" x2="${cols}" y2="${i}" stroke="${GRID}" stroke-width="0.025" stroke-dasharray="0.07 0.06"/>`;
  const box = (i) => `<rect class="box" x="${(i % cols) + 0.1}" y="${((i / cols) | 0) + 0.1}" width="0.8" height="0.8" rx="0.1" fill="${INK}"/>`;
  const given = new Set(P.boxIdx);
  for (const i of given) g += box(i);
  if (sol) {
    for (let i = 0; i < P.N; i++) if (P.clueAt[i] < 0 && !given.has(i) && sol.cell[i] === SHADED) g += box(i);
    for (let x = 0; x < P.numEdges; x++) {
      if (sol.e[x] !== E_ON) continue;
      const a = x >> 1, b = (x & 1) ? a + cols : a + 1;
      g += `<line class="loop" x1="${(a % cols) + 0.5}" y1="${((a / cols) | 0) + 0.5}" x2="${(b % cols) + 0.5}" y2="${((b / cols) | 0) + 0.5}" stroke="${INK}" stroke-width="0.14" stroke-linecap="round"/>`;
    }
  }
  if (P.regional) {                       // regions: heavy borders, and each number in the corner of one of its cells (on a white halo, over any box)
    let d = '';
    for (let i = 0; i < P.N; i++) {
      const r = (i / cols) | 0, c = i % cols;
      if (c + 1 < cols && P.regionOf[i] !== P.regionOf[i + 1]) d += `M${c + 1} ${r}v1`;
      if (r + 1 < rows && P.regionOf[i] !== P.regionOf[i + cols]) d += `M${c} ${r + 1}h1`;
    }
    if (d) g += `<path class="region-line" d="${d}" fill="none" stroke="${INK}" stroke-width="0.07" stroke-linecap="square"/>`;
    for (const cl of P.clues) g += `<text class="num" x="${f(cl.c + 0.09)}" y="${f(cl.r + 0.36)}" font-size="0.32" font-weight="700" font-family="Helvetica, Arial, sans-serif" fill="${INK}" stroke="#fff" stroke-width="0.07" paint-order="stroke" stroke-linejoin="round">${cl.n}</text>`;
  }
  g += `<rect x="0" y="0" width="${cols}" height="${rows}" fill="none" stroke="${INK}" stroke-width="0.08"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" class="print-board" viewBox="${-pad} ${-pad} ${cols + 2 * pad} ${rows + 2 * pad}">${g}</svg>`;
}

/** A hex board as an SVG string (a cell is 1 unit wide): the same drawing as boardSvg, on hexagons. */
function hexBoardSvg(P, sol) {
  const { rows, cols } = P, pad = 0.06, [W, Hh] = hexUnits(P);
  const ctr = (i) => [0.5 + (i % cols) + (((i / cols) | 0) & 1) * 0.5, HR + ((i / cols) | 0) * 1.5 * HR];
  const verts = (i, k = 1) => { const [x, y] = ctr(i), w = 0.5 * k, h = (HR / 2) * k, t = HR * k; return [[x, y - t], [x + w, y - h], [x + w, y + h], [x, y + t], [x - w, y + h], [x - w, y - h]]; };
  const pts = (i, k = 1) => verts(i, k).map(([x, y]) => `${f(x)},${f(y)}`).join(' ');
  const outline = (i) => 'M' + verts(i).map(([x, y]) => `${f(x)} ${f(y)}`).join('L') + 'Z';
  const outer = isHexPolygon(P) ? hexPolygonVoids((rows - 1) >> 1) : null;
  const isOuter = (i) => !!(outer && outer.has(i));
  const isVoid = (i) => P.clueAt[i] >= 0 && P.clues[P.clueAt[i]].n < 0;
  let g = '', grid = '';
  for (let i = 0; i < P.N; i++) if (!isOuter(i)) grid += outline(i);
  g += `<path d="${grid}" fill="#fff"/>`;
  for (const cl of P.clues) {
    if (cl.region) continue;
    const i = cl.r * cols + cl.c, [x, y] = ctr(i);
    if (cl.n < 0) {
      if (isOuter(i)) continue;
      g += `<polygon class="void" points="${pts(i)}" fill="${VOID_BG}"/>`;
      g += `<path class="void-x" d="M${f(x - 0.25)} ${f(y - 0.25)}L${f(x + 0.25)} ${f(y + 0.25)}M${f(x + 0.25)} ${f(y - 0.25)}L${f(x - 0.25)} ${f(y + 0.25)}" stroke="${INK}" stroke-width="0.06" stroke-linecap="round" opacity="0.55"/>`;
      continue;
    }
    g += `<polygon class="clue" points="${pts(i)}" fill="${CLUE_BG}"/>`;
    if (cl.koburin) {
      g += `<text class="num" x="${f(x)}" y="${f(y + 0.175)}" font-size="0.5" font-weight="700" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" fill="${INK}">${cl.n}</text>`;
    } else {
      const lay = hexClueLayout(cl.d);                  // the arrow at its true angle through the cell, the number beside it (js/hexarrow.js)
      g += `<text class="num" x="${f(x + lay.num[0])}" y="${f(y + lay.num[1] + 0.16)}" font-size="0.46" font-weight="700" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" fill="${INK}">${cl.n}</text>`;
      g += arrowMarkup(x + lay.arrow[0], y + lay.arrow[1], cl.d, lay.len, HEX_VEC);
    }
  }
  g += `<path d="${grid}" fill="none" stroke="${GRID}" stroke-width="0.025" stroke-dasharray="0.07 0.06"/>`;
  const given = new Set(P.boxIdx);                     // pre-placed boxes are part of the puzzle: drawn on the puzzle page too
  for (let i = 0; i < P.N; i++) if (P.clueAt[i] < 0 && (given.has(i) || (sol && sol.cell[i] === SHADED))) g += `<polygon class="box" points="${pts(i, 0.72)}" fill="${INK}" stroke="${INK}" stroke-width="0.06" stroke-linejoin="round"/>`;
  if (sol) {
    for (let x = 0; x < P.numEdges; x++) {
      if (sol.e[x] !== E_ON) continue;
      const [x1, y1] = ctr(P.edgeA[x]), [x2, y2] = ctr(P.edgeB[x]);
      g += `<line class="loop" x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" stroke="${INK}" stroke-width="0.14" stroke-linecap="round"/>`;
    }
  }
  let wall = '', regWall = '';                           // the board's outline (incl. interior void walls), and (regional) heavy borders between regions
  for (let i = 0; i < P.N; i++) {
    if (isOuter(i)) continue;
    const v = verts(i), r = (i / cols) | 0, c = i % cols;
    const sides = [[v[1], v[2]], [v[2], v[3]], [v[3], v[4]], [v[4], v[5]], [v[5], v[0]], [v[0], v[1]]];
    for (let d = 0; d < 6; d++) {
      const [nr, nc] = hexStep(r, c, d);
      const out = nr < 0 || nc < 0 || nr >= rows || nc >= cols;
      const j = out ? -1 : nr * cols + nc;
      if (out || isOuter(j)) {
        const [a, b] = sides[d];
        wall += `M${f(a[0])} ${f(a[1])}L${f(b[0])} ${f(b[1])}`;
      } else if (d < 3) {
        if (isVoid(i) !== isVoid(j)) {
          const [a, b] = sides[d];
          wall += `M${f(a[0])} ${f(a[1])}L${f(b[0])} ${f(b[1])}`;
        } else if (P.regional && !isVoid(i) && !isVoid(j) && P.regionOf[i] !== P.regionOf[j]) {
          const [a, b] = sides[d];
          regWall += `M${f(a[0])} ${f(a[1])}L${f(b[0])} ${f(b[1])}`;
        }
      }
    }
  }
  if (regWall) g += `<path class="region-line" d="${regWall}" fill="none" stroke="${INK}" stroke-width="0.07" stroke-linejoin="round" stroke-linecap="round"/>`;
  if (P.regional) {
    for (const cl of P.clues) {
      if (!cl.region) continue;
      const [x, y] = ctr(cl.r * cols + cl.c);
      g += `<text class="num" x="${f(x)}" y="${f(y - HR * 0.28)}" font-size="0.31" font-weight="700" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" fill="${INK}" stroke="#fff" stroke-width="0.07" paint-order="stroke" stroke-linejoin="round">${cl.n}</text>`;
    }
  }
  g += `<path class="print-frame" d="${wall}" fill="none" stroke="${INK}" stroke-width="0.08" stroke-linejoin="round" stroke-linecap="round"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" class="print-board" viewBox="${-pad} ${-pad} ${W + 2 * pad} ${Hh + 2 * pad}">${g}</svg>`;
}

// --- The page --------------------------------------------------------------------------------------------------
const PAGE_RULE_ID = 'print-page-rule';
/** Take the booklet's sheet size away again, so that printing the game itself uses the person's usual paper. */
export const clearPageRule = () => document.getElementById(PAGE_RULE_ID)?.remove();
const div = (cls, parent, text) => {
  const el = document.createElement('div');
  el.className = cls;
  if (text !== undefined) el.textContent = text;
  parent?.appendChild(el);
  return el;
};

/**
 * Fill (and return) the #print-root element.
 *   book       { title } the current book
 *   puzzles    the book's compiled puzzles;  ids  the 1-based numbers to print
 *   size       'comfortable' or 'compact' (SIZES)
 *   paper      a key of PAPERS
 *   binding    leave room on the inner edge of each page, for a booklet printed on both sides and bound on the left
 *   solutionOf puzzle -> decoded solution ({ cell, e }) or null
 */
export function buildPrintRoot({ book, puzzles, ids, size = 'comfortable', paper = 'standard', binding = false, includeKey, solutionOf }) {
  let root = document.getElementById('print-root');
  if (!root) { root = document.createElement('div'); root.id = 'print-root'; document.body.appendChild(root); }
  root.textContent = '';
  root.dataset.paper = paper;
  root.toggleAttribute('data-narrow', paperOf(paper).w < 150);          // a smaller header (style.css)
  root.toggleAttribute('data-binding', binding);
  clearPageRule();
  const rule = pageRule(paper);
  if (rule) document.head.append(Object.assign(document.createElement('style'), { id: PAGE_RULE_ID, textContent: rule }));

  const link = (text, cls) => { const a = document.createElement('a'); a.href = SITE_URL; a.textContent = text; a.className = cls; return a; };
  const addPages = (list, layout, withSolution, heading) => {
    const k = layout.perPage;
    for (let i = 0; i < list.length; i += k) {
      const page = div('print-page', root);
      const head = div('print-head', page);
      div('print-brand', head).append(link('Yajilin', 'print-name'));
      head.append(link(SITE_TEXT, 'print-url'));
      div('print-book', head, `${book.title}${heading ? ` · ${heading}` : ''}`);
      const grid = div('print-grid', page);
      grid.style.setProperty('--cols', layout.cols);
      for (const id of list.slice(i, i + k)) {
        const P = puzzles[id - 1];
        const fig = div('print-item', grid);
        div('print-caption', fig, `#${id}${!withSolution && P.tier ? ` · ${P.tier}` : ''}`);
        fig.insertAdjacentHTML('beforeend', boardSvg(P, withSolution ? solutionOf(P) : null));
        fig.lastElementChild.style.width = `${boardUnits(P)[0] * layout.cellMm}mm`;       // one cell size for every board, whatever its shape
      }
    }
  };

  const keyIds = includeKey ? ids.filter((id) => solutionOf(puzzles[id - 1])) : [];
  const plan = planPrint({ puzzles, ids, keyIds, size, paper, binding });
  addPages(ids, plan.puzzleLayout, false, null);
  if (plan.blankPages) div('print-page', root, '\u00a0');             // (not empty: a page with nothing on it may not be printed)
  if (keyIds.length) addPages(keyIds, plan.keyLayout, true, 'Answers');
  return root;
}
