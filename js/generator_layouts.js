// Layout experiments: puzzles whose clue layout follows a pattern.
//
//   'symmetric'  the cells that are not on the loop (boxes, arrows) are the same after a half turn of the board, and so are the arrows
//                (an arrow at i pointing d has a twin at N - 1 - i pointing the opposite way). Boards with an even number of rows plus columns.
//                (Exactly symmetric: with every non-loop cell mapped to a non-loop cell a unique loop is its own image, so the numbers match too.)
//   'mirror', 'transpose', 'rot90', 'rot180'   exactly symmetric, numbers and loop too: js/generator_symmetry.js
//   'layout-mirror', 'layout-transpose', 'layout-rot90', 'layout-rot180'   only the clue cells are symmetric: boxes, arrows, numbers and the loop are free
//
// Same method as attemptPuzzle in js/generator.js: a loop that is unique for its holes is built first (tightLoop, so every puzzle is
// unique if the rules can solve it), then a climb chooses which holes are boxes or arrows, and which way the arrows point.
import { solvedByGeneratorRules, RULES } from './rating.js';
import { tightLoop, buildPuzzle, isUndecidedCell, _internals } from './generator.js';
import { UNKNOWN, LOOP, emptyLineArrows } from './logic.js';
import { generateSymmetric, SYMMETRY_MODES } from './generator_symmetry.js';

const { gridNeighbours, undecidedScore, pickDirection, shuffle } = _internals;
const BOX = -2, VOID = -1;   // (VOID: a hole not yet dealt)

/**
 * Returns { puzzle, stats } or null. options: mode, name, budgetMs, edgeBias, shadeShare, upto, prune, verbose;
 *   numbers  'nozeros' (no arrow says 0) or 'twos' (every arrow says 2 or more): a requirement of the finished puzzle
 */
export function generateLayout(rows, cols, rng, { mode = 'symmetric', name = 'gen', budgetMs = 60000, edgeBias = 0.8, shadeShare = 0.6, upto, prune = true, verbose = false, maxIter = 4000, numbers = null } = {}) {
  if (SYMMETRY_MODES.includes(mode)) return generateSymmetric(rows, cols, mode, rng, { name, budgetMs, edgeBias, shadeShare, upto, prune, verbose, maxIter, numbers });
  if (mode.startsWith('layout-') && SYMMETRY_MODES.includes(mode.slice(7))) return generateSymmetric(rows, cols, mode.slice(7), rng, { name, budgetMs, edgeBias, shadeShare, upto, prune, verbose, maxIter, numbers, layoutOnly: true });   // only the layout is symmetric   // exact symmetry: js/generator_symmetry.js
  const t0 = Date.now(), N = rows * cols;
  const say = (...a) => { if (verbose) console.error('  layout:', ...a); };
  const symmetric = mode === 'symmetric';
  if (symmetric && (rows + cols) % 2) throw new Error('a half turn needs an even number of rows plus columns');
  const rot = (i) => N - 1 - i;

  // 1. the loop
  let loop = null;
  for (let tries = 0; tries < 60 && !loop && Date.now() - t0 < budgetMs; tries++) {
    loop = tightLoop(rows, cols, rng, { startDensity: 0.2, symmetric, maxIters: 8 * N + 400, budgetMs: Math.min(20000, budgetMs - (Date.now() - t0)) });
  }
  if (!loop) { say('no loop'); return null; }
  say(`loop after ${Date.now() - t0} ms`);
  const holes = []; for (let i = 0; i < N; i++) if (loop.holes[i]) holes.push(i);

  // 2. the assignment: val[i] is BOX, VOID or an arrow direction for every hole; isClue marks arrows and voids
  const val = new Int8Array(N).fill(0);
  const isClue = new Uint8Array(N);
  const twin = (i) => (symmetric ? rot(i) : -1);
  const twinVal = (v) => (symmetric && v >= 0 ? (v + 2) % 4 : v);
  const put = (i, v) => { val[i] = v; isClue[i] = v === BOX ? 0 : 1; };
  const putPair = (i, v) => { put(i, v); if (symmetric) put(rot(i), twinVal(v)); };
  const boxAround = (i) => gridNeighbours(rows, cols, i).some((j) => loop.holes[j] && val[j] === BOX);
  const canBox = (i) => !boxAround(i) && (!symmetric || (rot(i) !== i && !boxAround(rot(i))));
  const aim = (i) => {
    const d = pickDirection(rows, cols, i, isClue, rng, edgeBias, null, numbers, loop.holes, 0);
    return d;
  };
  for (const i of holes) put(i, VOID);                              // (every hole starts as a void: not a box, so canBox only sees the boxes dealt so far)
  for (const i of shuffle([...holes], rng)) {
    if (symmetric && i > rot(i)) continue;                           // a twin is dealt with together
    if (rng() < shadeShare && canBox(i)) { put(i, BOX); if (symmetric) put(rot(i), BOX); continue; }
    const d = aim(i); if (d < 0) return null; putPair(i, d);
  }

  const clueMap = () => { const m = new Map(); for (const i of holes) if (val[i] !== BOX) m.set(i, val[i]); return m; };
  const evaluate = () => {
    const P = buildPuzzle(rows, cols, loop, clueMap(), name);
    const r = solvedByGeneratorRules(P, upto);
    const gap = P.clues.filter((c) => c.n >= 0 && ((numbers === 'nozeros' && c.n < 1) || (numbers === 'twos' && c.n < 2))).length + emptyLineArrows(P).length;
    return { P, r, gap, u: (r.solved ? 0 : undecidedScore(P, r.state) + 0.001) + 3 * gap };
  };
  let cur = evaluate(), iter = 0, checks = 1;
  const dist = (a, b) => Math.abs(((a / cols) | 0) - ((b / cols) | 0)) + Math.abs((a % cols) - (b % cols));
  // the choices for a hole: what it can become besides what it is
  const options = (i) => {
    const out = [];
    if (canBox(i)) out.push(BOX);
    for (let d = 0; d < 4; d++) out.push(d);
    return out.filter((v) => v !== val[i]);
  };
  for (; iter < maxIter && cur.u > 0 && Date.now() - t0 < budgetMs; iter++) {
    const temp = 0.6 * (1 - iter / maxIter) + 0.05;
    const und = [];
    for (let i = 0; i < N; i++) if (cur.P.clueAt[i] < 0 && isUndecidedCell(cur.P, cur.r.state, i)) und.push(i);
    const target = und.length ? und[(rng() * und.length) | 0] : (rng() * N) | 0;
    let cand = [];
    for (let radius = 3; radius <= 8 && !cand.length; radius++) cand = holes.filter((i) => dist(i, target) <= radius && (!symmetric || i < rot(i) || dist(rot(i), target) > radius));
    if (!cand.length) break;
    const i = cand[(rng() * cand.length) | 0];
    const opts = options(i);
    if (!opts.length) continue;
    const nv = opts[(rng() * opts.length) | 0];
    const old = val[i], oldTwin = symmetric ? val[rot(i)] : 0;
    putPair(i, nv);
    const next = evaluate(); checks++;
    if (next.u <= cur.u || rng() < Math.exp(-(next.u - cur.u) / temp)) cur = next;
    else { put(i, old); if (symmetric) put(rot(i), oldTwin); }
  }
  say(`${iter} iterations, ${checks} checks, undecided ${cur.u.toFixed(1)}, ${Date.now() - t0} ms`);
  if (cur.u > 0) return null;
  let puzzle = cur.P;
  if (prune && symmetric) {                                          // turn arrow pairs back into box pairs while the rules still solve it
    for (const i of shuffle(holes.filter((h) => val[h] >= 0 && h < rot(h)), rng)) {
      if (Date.now() - t0 > budgetMs) break;
      const old = val[i], oldTwin = val[rot(i)];
      if (!canBox(i)) continue;
      put(i, BOX); put(rot(i), BOX);
      const q = evaluate(); checks++;
      if (q.u === 0) puzzle = q.P; else { put(i, old); put(rot(i), oldTwin); }
    }
  }
  return { puzzle, stats: { iterations: iter, checks, ms: Date.now() - t0 } };
}
