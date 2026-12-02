// Large Beginner puzzles with the usual number of arrows (experiments/easy-large/README.md has the measurements behind each step):
//   1. forced edge arrows are planted before the loop is built (generator.js plantTightArrows), so a board offers many places to start;
//   2. the ordinary generator runs with only the Beginner rules, which ends with more arrows than usual;
//   3. squeeze() turns arrows into boxes while the Beginner rules still solve the puzzle.
// The themed Bonus books use the same steps within their theme (THEMES).
import { solve, initialState, decodeSolution, checkSolved, emptyLineArrows, SHADED, LOOP, UNKNOWN, E_ON, DR, DC } from './logic.js';
import { RULES, BEGINNER_UPTO, beginnerBookkeeping, solvedByBeginnerRules, ratePuzzle } from './rating.js';
import { generatePuzzle, buildPuzzle, pickDirection } from './generator.js';

export const PLANT_PER_100 = 3.5;   // forced arrows asked for per 100 cells (the loop takes most of them)

/** An arrow pointing at the nearer of its two edges, among arrows that are not exactly half way. */
const towardEdge = (P, c) => { const d = [c.r, P.cols - 1 - c.c, P.rows - 1 - c.r, c.c]; return d[c.d] < d[(c.d + 2) % 4]; };

/**
 * The themes of the Bonus books that a Beginner section can keep. Each says how the generator is called (`gen`, `plant`) and what the
 * squeeze must respect (`gen` may be a function of the random numbers, for a theme that varies from puzzle to puzzle): `aim(i, board)` re-aims an arrow (-1: no arrow can sit there), where board = { P0, rows, cols, isClue, isHole, rng }
 * describes the squeeze's position, and `violations(P)` counts how far a puzzle is from the theme (0: it has it).
 */
export const THEMES = {
  plain: { gen: { edgeBias: 0.8 } },
  // arrows point away from the nearest edge, so no forced edge arrows (they point at it); the books have about 1 arrow in 10 that does not
  longway: {
    plant: 0, gen: { edgeBias: 0.1 },
    aim: (i, { rows, cols, isClue, rng }) => pickDirection(rows, cols, i, isClue, rng, 0.1),
    violations: (P) => Math.max(0, P.clues.filter((c) => towardEdge(P, c)).length - Math.floor(0.18 * P.clues.length)),
  },
  // every arrow in a puzzle points the same way (the forced ones too, so they all sit along one edge). Climbs either finish quickly or
  // not at all here, so short climbs and many fresh starts: at 16x16 about 20 times as many puzzles per minute as the usual 6000 moves.
  onedir: {
    gen: { oneDirection: true, maxIter: 250, restarts: Infinity },
    aim: (i, { P0, rows, cols, isClue, rng }) => pickDirection(rows, cols, i, isClue, rng, null, [P0.clues[0].d]),
    violations: (P) => P.clues.filter((c) => c.d !== P.clues[0].d).length,
  },
  // no arrow says 0
  nozeros: {
    gen: { numbers: 'nozeros' },
    aim: (i, { rows, cols, isClue, isHole, rng }) => {           // one of the directions whose line holds a box
      const counts = [0, 1, 2, 3].filter((d) => {
        for (let r = ((i / cols) | 0) + DR[d], c = (i % cols) + DC[d]; r >= 0 && c >= 0 && r < rows && c < cols; r += DR[d], c += DC[d]) if (isHole[r * cols + c] && !isClue[r * cols + c]) return true;
        return false;
      });
      return counts.length ? counts[(rng() * counts.length) | 0] : -1;
    },
    violations: (P) => P.clues.filter((c) => c.n === 0).length,
  },
  // the Diagonal books: every arrow along a diagonal (no forced edge arrows yet: plantTightArrows only knows rows and columns) ...
  diagonal: {
    plant: 0, gen: { diagonal: 1 },
    aim: (i, { rows, cols, isClue, rng }) => pickDirection(rows, cols, i, isClue, rng, null, [4, 5, 6, 7]),
    violations: (P) => P.clues.filter((c) => c.d < 4).length,
  },
  // ... or some of each, in a share that varies from puzzle to puzzle; the squeeze draws new arrows in the puzzle's own share
  mixed: {
    gen: (rng) => ({ diagonal: [0.3, 0.5, 0.7][(rng() * 3) | 0] }),
    aim: (i, { P0, rows, cols, isClue, rng }) => pickDirection(rows, cols, i, isClue, rng, null, rng() * P0.clues.length < P0.clues.filter((c) => c.d >= 4).length ? [4, 5, 6, 7] : [0, 1, 2, 3]),
    violations: (P) => (P.clues.some((c) => c.d >= 4) && P.clues.some((c) => c.d < 4) ? 0 : 1),
  },
};

/**
 * Forced arrows: arrows with a number above 0 whose boxes are all known on the empty board (the number fills the line, or every other
 * cell of each odd stretch of it). Returns { clues: Set(clue index), boxes: Set(cell) }.
 */
export function forcedArrows(P) {
  const st = initialState(P);
  beginnerBookkeeping(P, st);
  const clues = new Set(), boxes = new Set();
  for (const r of RULES.slice(0, BEGINNER_UPTO)) {
    if (r.id !== 'clueFull' && r.id !== 'clueTight') continue;
    for (const f of r.find(P, st, {})) { clues.add(f.info.clue); for (const [k, i, v] of f.sets) if (k === 'c' && v === SHADED) boxes.add(i); }
  }
  return { clues, boxes };
}

/** The loop and the arrow cells of a puzzle that carries its solution. */
function decompose(P) {
  const st = decodeSolution(P, P.solution);
  const holes = Uint8Array.from({ length: P.N }, (_, i) => (P.clueAt[i] >= 0 || st.cell[i] === SHADED ? 1 : 0));
  const edges = Int8Array.from({ length: 2 * P.N }, (_, x) => (st.e[x] === E_ON ? 1 : 0));
  return { loop: { holes, edges }, clueDir: new Map(P.clues.map((c) => [c.r * P.cols + c.c, c.d])) };
}

/**
 * Take arrows away from a solved Beginner puzzle until at most `target` are left (or the time runs out). The loop never changes, so every
 * cell off the loop is an arrow or a box, and boxes may not touch. Two moves:
 *   1. turn an arrow into a box, if the Beginner rules still solve the puzzle;
 *   2. when no arrow can simply go, force one out and repair: re-aim nearby arrows and swap arrows with boxes (annealing on the number of
 *      cells left undecided) until the rules solve it again with fewer arrows than before.
 * `keep`: cells whose role (arrow or box) and direction may not change. It also stops after `maxChecks` solvability checks (a limit that
 * does not depend on the machine's speed). Returns { puzzle, checks, ms }.
 */
export function squeeze(P0, rng, { target, budgetMs = 60000, maxChecks = Infinity, repairIters = 400, keep = new Set(), name = P0.name, onImprove = null, theme = THEMES.plain }) {
  const { rows, cols } = P0, N = rows * cols;
  const { loop, clueDir: start } = decompose(P0);
  const holes = [...Array(N).keys()].filter((i) => loop.holes[i]);
  let clueDir = new Map(start), best = P0, checks = 0;
  const t0 = Date.now(), left = () => checks < maxChecks && Date.now() - t0 < budgetMs;
  const pick = (list) => list[(rng() * list.length) | 0];
  const nb = (i) => { const r = (i / cols) | 0, c = i % cols, o = []; if (r) o.push(i - cols); if (c < cols - 1) o.push(i + 1); if (r < rows - 1) o.push(i + cols); if (c) o.push(i - 1); return o; };
  const isBox = (i) => loop.holes[i] && !clueDir.has(i);
  const canBox = (i) => !keep.has(i) && nb(i).every((j) => !isBox(j));
  const rayLen = (i, d) => { let r = ((i / cols) | 0) + DR[d], c = (i % cols) + DC[d], n = 0; while (r >= 0 && c >= 0 && r < rows && c < cols) { if (!clueDir.has(r * cols + c)) n++; r += DR[d]; c += DC[d]; } return n; };
  const anyWay = (i) => pick([0, 1, 2, 3].filter((d) => rayLen(i, d) > 0)) ?? 0;
  const aim = !theme.aim ? anyWay : (i) => { const isClue = new Uint8Array(N); for (const k of clueDir.keys()) isClue[k] = 1; return theme.aim(i, { P0, rows, cols, isClue, isHole: loop.holes, rng }); };
  const turn = (i) => { const d = aim(i); if (d >= 0) clueDir.set(i, d); return d >= 0; };   // false: no arrow can sit at i
  const evaluate = () => {
    checks++;
    const P = buildPuzzle(rows, cols, loop, clueDir, name);
    const r = solvedByBeginnerRules(P);
    let u = 0;
    if (!r.solved) {
      u = 0.001;
      for (let i = 0; i < N; i++) {
        if (P.clueAt[i] >= 0) continue;
        if (r.state.cell[i] === UNKNOWN) u += 1;
        else if (r.state.cell[i] === LOOP) { let on = 0; for (let d = 0; d < 4; d++) { const x = P.ed[i * 4 + d]; if (x >= 0 && r.state.e[x] === E_ON) on++; } if (on < 2) u += 0.5; }
      }
    }
    return { P, r, u: u + 3 * (theme.violations?.(P) || 0) };
  };
  while (left() && clueDir.size > target) {
    let removed = false;
    for (const c of [...clueDir.keys()].sort(() => rng() - 0.5)) {
      if (clueDir.size <= target || !left()) break;
      if (!canBox(c)) continue;
      const d = clueDir.get(c); clueDir.delete(c);
      const e = evaluate();
      if (e.u === 0) { best = e.P; removed = true; onImprove?.(clueDir.size, checks); } else clueDir.set(c, d);
    }
    if (removed || clueDir.size <= target) continue;
    const saved = new Map(clueDir), cap = clueDir.size - 1;
    const forceable = [...clueDir.keys()].filter((k) => !keep.has(k) && nb(k).filter((j) => isBox(j)).length <= 1 && !nb(k).some((j) => keep.has(j) && isBox(j)));
    if (!forceable.length) break;
    const out = pick(forceable), beside = nb(out).filter(isBox);
    clueDir.delete(out);
    if (!beside.every(turn)) { clueDir = saved; continue; }
    const score = (e) => e.u + 4 * Math.max(0, clueDir.size - cap);
    let cur = evaluate(), curScore = score(cur), ok = false;
    for (let it = 0; it < repairIters && left(); it++) {
      if (cur.u === 0 && clueDir.size <= cap) { ok = true; break; }
      const temp = 1.2 * (1 - it / repairIters) + 0.05;
      const open = []; for (let i = 0; i < N; i++) if (cur.P.clueAt[i] < 0 && cur.r.state.cell[i] === UNKNOWN) open.push(i);
      const t = open.length ? pick(open) : out, tr = (t / cols) | 0, tc = t % cols;
      let near = [];
      for (let radius = 3; radius <= 12 && near.length < 2; radius += 2) near = holes.filter((i) => Math.abs(((i / cols) | 0) - tr) + Math.abs((i % cols) - tc) <= radius);
      if (rng() < 0.35) { const seeing = cur.P.clues.filter((_, k) => cur.P.rays[k].includes(t)).map((c) => c.r * cols + c.c); if (seeing.length) near = seeing; }   // arrows that look at the open cell, however far
      if (!near.length) break;
      const i = pick(near);
      if (keep.has(i)) continue;
      const before = new Map(clueDir);
      if (clueDir.has(i)) {
        if (canBox(i) && rng() < 0.4) clueDir.delete(i);
        else if (rng() < 0.35) { const a = nb(i).filter(isBox); if (!a.length || a.some((j) => keep.has(j))) continue; clueDir.delete(i); if (!a.every(turn)) { clueDir = before; continue; } }
        else { const d = aim(i); if (d < 0 || d === clueDir.get(i)) continue; clueDir.set(i, d); }
      } else {
        if (!turn(i)) continue;
        if (rng() < 0.6) { const c = near.filter((j) => j !== i && clueDir.has(j) && canBox(j)); if (c.length) clueDir.delete(pick(c)); }
      }
      if (clueDir.size > cap + 3) { clueDir = before; continue; }
      const next = evaluate(), s = score(next);
      if (s <= curScore || rng() < Math.exp(-(s - curScore) / temp)) { cur = next; curScore = s; } else clueDir = before;
    }
    if (ok) { best = cur.P; onImprove?.(clueDir.size, checks); } else clueDir = saved;
  }
  return { puzzle: best, checks, ms: Date.now() - t0 };
}

/**
 * One large Beginner puzzle with at most `maxClues` arrows (the squeeze aims for `target`), checked and rated.
 * Returns { puzzle, reason }: puzzle is null when no puzzle came out, or only one with more arrows or outside the theme ('none',
 * 'arrows', 'theme').
 */
export function generateBeginner(rows, cols, rng, { target, maxClues = target, name = 'gen', theme = THEMES.plain, plant = theme.plant ?? PLANT_PER_100, genBudgetMs = 600000, budgetMs = 600000, maxChecks = 400 * rows * cols, onImprove } = {}) {
  const gen = typeof theme.gen === 'function' ? theme.gen(rng) : theme.gen;
  // forced edge arrows point along rows and columns, so a mixed puzzle gets them in proportion to its straight arrows
  const forced = Math.round((plant * (1 - (gen.diagonal || 0)) * rows * cols) / 100);
  const r = generatePuzzle(rows, cols, rng, { name, upto: BEGINNER_UPTO, ...gen, shadeShare: 0.7, tightArrows: forced, budgetMs: genBudgetMs });
  if (!r) return { puzzle: null, reason: 'none' };
  const squeezed = squeeze(r.puzzle, rng, { target, budgetMs, maxChecks, name, onImprove, theme });
  const P = squeezed.puzzle, checks = squeezed.checks;
  if (P.clues.length > maxClues) return { puzzle: null, reason: 'arrows', clues: P.clues.length, checks };
  if (emptyLineArrows(P).length) return { puzzle: null, reason: 'empty line', clues: P.clues.length, checks };       // (an arrow that counts nothing)
  // checked from outside the generator's own path: a valid stored solution that the ordinary rule engine reaches, and only that one
  const sol = decodeSolution(P, P.solution), done = solvedByBeginnerRules(P);
  const shaded = Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0)), edges = Int8Array.from(sol.e, (v) => (v === E_ON ? 1 : 0));
  if (!checkSolved(P, shaded, edges)) throw new Error(`${name}: the stored solution is not valid`);
  const found = solve(P, { limit: 2, maxNodes: 200000, state: done.state });
  if (!done.solved || found.count !== 1 || found.exceeded) throw new Error(`${name}: not proved to have exactly one solution`);
  if (theme.violations?.(P)) return { puzzle: null, reason: 'theme', clues: P.clues.length, checks };   // (the squeeze never got inside the theme)
  ratePuzzle(P);
  if (P.tier !== 'Beginner') throw new Error(`${name}: rated ${P.tier}`);
  return { puzzle: P, reason: 'ok', clues: P.clues.length, checks };
}
