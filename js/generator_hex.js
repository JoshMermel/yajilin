// Hex puzzle generator (spike). Solver-guided, not rule-guided: the human-style rules in rating.js are square-specific, so uniqueness is decided by
// the exhaustive solver (logic.js solve) and "how hard" is measured by how much of the board plain propagation settles.
//
//   1. findHoles: pick the cells that are not on the loop (an independent set: shaded cells never touch) so that exactly one loop runs through the
//      other cells. Start with no holes (a loop through the whole board always exists) and add holes, keeping at least one loop, until it is unique.
//      This is the necessary condition from the square generator: clues decide which holes are boxes, never how the loop routes.
//   2. Aim arrows at it: turn holes into arrow cells (a direction and the number of boxes along that line), most useful first, until the puzzle
//      (arrows + boxes + loop) has exactly one solution.
//   3. Prune: turn arrows back into boxes while the solution stays unique.
import { compile, initialState, cloneState, propagate, solve, encodeSolution, emptyLineArrows, mergeBlankRegions, SHADED, LOOP, UNKNOWN, E_UNKNOWN, E_ON, E_OFF, hexStep, hexSymmetries } from './logic.js';
import { hexDifficulty } from './hexhint.js';

const shuffle = (arr, rng) => { for (let i = arr.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };

/** Neighbour lists of the cells of a rows x cols hex board. */
export function hexAdjacency(rows, cols) {
  const adj = [];
  for (let i = 0; i < rows * cols; i++) {
    const out = [];
    for (let d = 0; d < 6; d++) {
      const [r, c] = hexStep((i / cols) | 0, i % cols, d);
      if (r >= 0 && c >= 0 && r < rows && c < cols) out.push(r * cols + c);
    }
    adj.push(out);
  }
  return adj;
}

/** How many loops (up to `limit`) run through exactly the cells that are not holes? */
export function loopCount(rows, cols, holes, { limit = 2, maxNodes = 200000 } = {}) {
  const clues = [...holes].map((i) => ({ r: (i / cols) | 0, c: i % cols, d: 0, n: -1 }));
  const P = compile({ name: 'loop', grid: 'hex', rows, cols, clues });
  const st = initialState(P);
  for (let i = 0; i < rows * cols; i++) if (!holes.has(i)) st.cell[i] = LOOP;
  return solve(P, { limit, maxNodes, state: st });
}

/** The cost of a hole set: loop segments still undecided after propagation with every other cell on the loop (Infinity: propagation already finds no loop). */
function holeCost(rows, cols, holes) {
  const N = rows * cols;
  const clues = [...holes].map((i) => ({ r: (i / cols) | 0, c: i % cols, d: 0, n: -1 }));
  const P = compile({ name: 'cost', grid: 'hex', rows, cols, clues });
  const st = initialState(P);
  for (let i = 0; i < N; i++) if (!holes.has(i)) st.cell[i] = LOOP;
  if (!propagate(P, st)) return Infinity;
  let u = 0;
  for (let x = 0; x < P.numEdges; x++) if (P.edgeA[x] >= 0 && st.e[x] === E_UNKNOWN && !holes.has(P.edgeA[x]) && !holes.has(P.edgeB[x])) u++;
  return u;
}

/**
 * A set of holes (no two touching) with exactly one loop through the other cells, or null.
 *
 * Most hole sets have no loop at all and the ones that have one usually have many, so there is little to climb on if loops are counted (counting is
 * also slow, 40 ms a count at 10x10, and the count sits at any cap one sets). What does slope is how much of the loop propagation settles: the
 * cost of a set is the number of loop segments still undecided after propagating "every other cell is on the loop" (holeCost), and a set with cost 0
 * has its loop forced outright. So this is simulated annealing on that cost over add / remove / move-a-hole moves, in rounds that cool and restart
 * from nothing; a set that gets cheap (cost <= CHEAP) and has enough holes is checked exactly (`minHoleShare` of the cells: fewer holes make a
 * puzzle with hardly any boxes). 10x10 takes about a second; the loop-counting climb this replaced found nothing at 10x10 in 150 s.
 */
export function findHoles(rows, cols, rng, { maxNodes = 200000, deadline = Infinity, minHoleShare = 0.2, roundIters = 3000 * rows * cols, t0 = 1.5, cheap = 12 } = {}) {
  const N = rows * cols, adj = hexAdjacency(rows, cols);
  for (let round = 0; Date.now() < deadline; round++) {
    const holes = new Set();
    let cur = holeCost(rows, cols, holes);
    for (let it = 0; it < roundIters; it++) {
      if ((it & 1023) === 0 && Date.now() > deadline) return null;
      const T = t0 * (1 - it / roundIters) + 0.05;
      const move = rng(), g = (rng() * N) | 0;
      let removed = -1, added = -1;
      if (move < 0.4) { if (holes.has(g) || adj[g].some((j) => holes.has(j))) continue; added = g; }                       // add a hole
      else if (move < 0.5) { if (!holes.has(g)) continue; removed = g; }                                                   // remove one
      else {                                                                                                               // move one to another cell
        const to = (rng() * N) | 0;
        if (!holes.has(g) || holes.has(to)) continue;
        removed = g; added = to;
      }
      if (removed >= 0) holes.delete(removed);
      if (added >= 0 && adj[added].some((j) => holes.has(j))) { if (removed >= 0) holes.add(removed); continue; }
      if (added >= 0) holes.add(added);
      const c = holeCost(rows, cols, holes);
      if (c <= cur || (c < Infinity && rng() < Math.exp(-(c - cur) / T))) {
        cur = c;
        if (cur <= cheap && holes.size >= minHoleShare * N) {
          const r = loopCount(rows, cols, holes, { limit: 2, maxNodes });
          if (!r.exceeded && r.count === 1) return holes;
        }
      } else { if (added >= 0) holes.delete(added); if (removed >= 0) holes.add(removed); }
    }
  }
  return null;
}

/** The puzzle with arrow cells `arrows` (Map cell -> direction); every other hole is a box the solver has to find. */
export function hexPuzzle(rows, cols, holes, arrows, name = 'hex') {
  const clues = [];
  for (const [i, d] of arrows) {
    let [r, c] = hexStep((i / cols) | 0, i % cols, d), n = 0;
    while (r >= 0 && c >= 0 && r < rows && c < cols) { const j = r * cols + c; if (holes.has(j) && !arrows.has(j)) n++; [r, c] = hexStep(r, c, d); }
    clues.push({ r: (i / cols) | 0, c: i % cols, d, n });
  }
  return compile({ name, grid: 'hex', rows, cols, clues });
}

/** How much plain propagation leaves open: unknown cells (0 means the puzzle falls to the machine's one-step deductions alone). */
export function undecided(P) {
  const st = initialState(P);
  if (!propagate(P, st)) return Infinity;
  let u = 0;
  for (let i = 0; i < P.N; i++) if (st.cell[i] === UNKNOWN) u++;
  return u;
}

/** Is every cell decided, and every loop segment? (after propagation: the position is the solution) */
function isComplete(P, st) {
  for (let i = 0; i < P.N; i++) if (st.cell[i] === UNKNOWN) return false;
  for (let x = 0; x < P.numEdges; x++) {
    const a = P.edgeA[x];
    if (a >= 0 && st.e[x] === E_UNKNOWN && st.cell[a] !== SHADED && st.cell[a] !== 3 && st.cell[P.edgeB[x]] !== SHADED && st.cell[P.edgeB[x]] !== 3) return false;
  }
  return st.cycle;
}

/**
 * Does a one-step lookahead solve the puzzle? Propagate; then for every undecided cell and segment try each value, propagate, and if one value
 * contradicts take the other; repeat until nothing changes. This is the machine's stand-in for a person's "imagine a box or a dot here" (the
 * contradiction found is a sound deduction, so a puzzle solved this way has exactly one solution and no exhaustive search is involved).
 * Returns 0 if propagation alone solves it, 1 if lookahead was needed, -1 if it is stuck.
 */
export const probeLevel = (P) => probe(P).level;

/** probeLevel, how many lookahead deductions it took, and (when it solves the puzzle) the solved position. */
export function probe(P) {
  let steps = 0, final = null;
  const level = (() => {
  const st = initialState(P);
  if (!propagate(P, st)) return -1;
  if (isComplete(P, st)) { final = st; return 0; }
  for (let progress = true; progress;) {
    progress = false;
    const tryValue = (set, undo) => {                                  // true if `set` (applied to a copy) contradicts
      const t = cloneState(st);
      set(t);
      return !propagate(P, t);
    };
    for (let i = 0; i < P.N; i++) {
      if (st.cell[i] !== UNKNOWN) continue;
      const shadedBad = tryValue((t) => { t.cell[i] = SHADED; });
      const loopBad = tryValue((t) => { t.cell[i] = LOOP; });
      if (shadedBad && loopBad) return -1;
      if (shadedBad || loopBad) { st.cell[i] = shadedBad ? LOOP : SHADED; steps++; if (!propagate(P, st)) return -1; progress = true; if (isComplete(P, st)) { final = st; return 1; } }
    }
    for (let x = 0; x < P.numEdges; x++) {
      const a = P.edgeA[x];
      if (a < 0 || st.e[x] !== E_UNKNOWN || P.clueAt[a] >= 0 || P.clueAt[P.edgeB[x]] >= 0 || st.cell[a] === SHADED || st.cell[P.edgeB[x]] === SHADED) continue;
      const onBad = tryValue((t) => { t.e[x] = E_ON; });
      const offBad = tryValue((t) => { t.e[x] = E_OFF; });
      if (onBad && offBad) return -1;
      if (onBad || offBad) { st.e[x] = onBad ? E_OFF : E_ON; steps++; if (!propagate(P, st)) return -1; progress = true; if (isComplete(P, st)) { final = st; return 1; } }
    }
  }
  if (isComplete(P, st)) { final = st; return 1; }
  return -1;
  })();
  return { level, steps, state: level >= 0 ? final : null };
}

const uniqueSolution = (P, maxNodes) => { const r = solve(P, { limit: 2, maxNodes }); return r.exceeded ? null : r.count === 1 ? r : false; };

/** How many cells lie on the line from cell i in direction d to the edge of the board. */
function lineLength(rows, cols, i, d) {
  let n = 0, [r, c] = hexStep((i / cols) | 0, i % cols, d);
  while (r >= 0 && c >= 0 && r < rows && c < cols) { n++; [r, c] = hexStep(r, c, d); }
  return n;
}

/** For each hole, the direction whose line covers the most cells that no earlier arrow's line covers (ties random): n = 0 arrows still pin cells to the loop. A line of no cells at all is never chosen. */
function coveringDirections(rows, cols, holes, rng) {
  const covered = new Set(), arrows = new Map();
  for (const i of shuffle([...holes], rng)) {
    let best = 0, bestGain = -1;
    for (const d of shuffle([0, 1, 2, 3, 4, 5].filter((q) => lineLength(rows, cols, i, q) > 0), rng)) {
      let [r, c] = hexStep((i / cols) | 0, i % cols, d), gain = 0;
      while (r >= 0 && c >= 0 && r < rows && c < cols) { if (!covered.has(r * cols + c)) gain++; [r, c] = hexStep(r, c, d); }
      if (gain > bestGain) { bestGain = gain; best = d; }
    }
    arrows.set(i, best);
    let [r, c] = hexStep((i / cols) | 0, i % cols, best);
    while (r >= 0 && c >= 0 && r < rows && c < cols) { covered.add(r * cols + c); [r, c] = hexStep(r, c, best); }
  }
  return arrows;
}

/**
 * One hex puzzle: { puzzle (compiled), holes, arrows, boxes, stats } or { fail: reason }.
 * Start with every hole an arrow (the most informative puzzle there is: all its numbers are 0), then take arrows away: an arrow whose cell
 * becomes a box the solver must find is dropped when the puzzle stays unique. A check that runs out of nodes counts as "not provably unique"
 * and keeps the arrow. Then `redirect` rounds try another direction for an arrow and see whether that frees a different one.
 * options: maxNodes (per exhaustive check), pruneNodes (the smaller cap used while taking arrows away: a search that big counts as not unique), budgetMs, restarts (tries at a first unique all-arrow puzzle), redirect (rounds).
 */
export function generateHex(rows, cols, rng, { name = 'hex', maxNodes = 100000, budgetMs = 60000, restarts = 30, redirect = 2, minHoleShare = 0.2, pruneNodes = 20000, mode = 'probe' } = {}) {
  const t0 = Date.now(), deadline = t0 + budgetMs;
  const holes = findHoles(rows, cols, rng, { maxNodes, deadline, minHoleShare });
  if (!holes) return { fail: 'time (finding holes)' };
  const tHoles = Date.now() - t0;
  let arrows = null, checks = 0;
  // what a puzzle must pass to keep an arrow away: 'probe' = solvable by propagation and one-step lookahead (what a person can do), 'unique' = just one solution
  const test = mode === 'unique' ? (P) => !!uniqueSolution(P, pruneNodes) : (P) => probeLevel(P) >= 0;
  for (let k = 0; k < restarts && !arrows; k++) {
    const a = coveringDirections(rows, cols, holes, rng);
    if (k > 0) for (const i of a.keys()) if (rng() < 0.2) { const d = (rng() * 6) | 0; if (lineLength(rows, cols, i, d) > 0) a.set(i, d); }        // a few random turns away from the greedy cover
    checks++;
    if (test(hexPuzzle(rows, cols, holes, a, name))) arrows = a;
  }
  if (!arrows) return { fail: 'no unique all-arrow puzzle' };
  const arrowsBeforePrune = arrows.size;
  const stillUnique = () => { checks++; return test(hexPuzzle(rows, cols, holes, arrows, name)); };
  const prune = () => {
    let removed = 0;
    for (const i of shuffle([...arrows.keys()], rng)) {
      if (Date.now() > deadline) break;
      const d = arrows.get(i);
      arrows.delete(i);
      if (stillUnique()) removed++; else arrows.set(i, d);
    }
    return removed;
  };
  prune();
  for (let round = 0; round < redirect && Date.now() < deadline; round++) {
    let gained = 0;
    for (const i of shuffle([...arrows.keys()], rng)) {
      if (Date.now() > deadline) break;
      if (!arrows.has(i)) continue;
      const d0 = arrows.get(i);
      let freed = false;
      for (const d of shuffle([0, 1, 2, 3, 4, 5].filter((x) => x !== d0 && lineLength(rows, cols, i, x) > 0), rng)) {
        arrows.set(i, d);
        if (!stillUnique()) continue;
        // the new direction keeps it unique: does it let another arrow go?
        for (const j of shuffle([...arrows.keys()].filter((x) => x !== i), rng)) {
          const dj = arrows.get(j);
          arrows.delete(j);
          if (stillUnique()) { freed = true; gained++; break; }
          arrows.set(j, dj);
        }
        if (freed) break;
      }
      if (!freed) arrows.set(i, d0);                    // nothing came of it: back to the direction it had
    }
    if (!gained) break;
  }
  let P = hexPuzzle(rows, cols, holes, arrows, name);
  // An arrow must count something: one whose line holds only other arrows (the line is not empty, but nothing in it can be a box) is turned another way if
  // the puzzle stays solvable, and if none can be, this attempt is given up.
  for (const k of emptyLineArrows(P)) {
    const i = P.clues[k].r * cols + P.clues[k].c, d0 = arrows.get(i);
    for (const d of shuffle([0, 1, 2, 3, 4, 5].filter((x) => x !== d0 && lineLength(rows, cols, i, x) > 0), rng)) { arrows.set(i, d); if (stillUnique()) break; arrows.set(i, d0); }
  }
  P = hexPuzzle(rows, cols, holes, arrows, name);
  if (emptyLineArrows(P).length) return { fail: 'an arrow that counts nothing' };
  // The solution: in 'probe' mode the lookahead has solved the puzzle, which (the deductions are sound) proves it has exactly this one solution, with
  // no exhaustive search (which at 10x10 can hit any node cap). 'unique' mode searches.
  let solved, nodes = 0;
  if (mode === 'unique') {
    const final = solve(P, { limit: 2, maxNodes });
    if (final.exceeded || final.count !== 1) return { fail: 'final check' };
    solved = final.solutions[0]; nodes = final.nodes;
  } else {
    solved = probe(P).state;
    if (!solved) return { fail: 'final check' };
  }
  P.solution = encodeSolution(P, solved);
  return {
    puzzle: P, holes, arrows,
    stats: {
      level: probe(P).level, steps: probe(P).steps, cells: rows * cols, holes: holes.size, arrows: arrows.size, arrowsBeforePrune, boxes: holes.size - arrows.size, undecided: undecided(P), nodes,
      checks, msHoles: tHoles, msTotal: Date.now() - t0,
    },
  };
}

/** The solution of a generated puzzle as a list of the cells that are boxes (for display). */
export const boxCells = (P) => { const out = []; for (let i = 0; i < P.N; i++) if (P.solution[i] === 'x') out.push(i); return out; };

/** Build a compiled hex regional puzzle (with encoded solution) from a loop state, region owner array, and numbered-region flags. */
export function buildHexRegionalPuzzle(rows, cols, holes, loopState, owner, numbered, name = 'hex-reg') {
  const N = rows * cols;
  let R = 0;
  for (const g of owner) if (g + 1 > R) R = g + 1;
  const cells = Array.from({ length: R }, () => []);
  owner.forEach((g, i) => cells[g].push(i));
  const clues = [];
  cells.forEach((list, g) => {
    if (!list.length || !numbered[g]) return;
    const i = list[0];
    clues.push({ r: (i / cols) | 0, c: i % cols, d: 0, n: list.filter((j) => holes.has(j)).length, region: true });
  });
  clues.sort((a, b) => a.r - b.r || a.c - b.c);
  const P = compile({ name, grid: 'hex', rows, cols, clues, regions: Array.from(owner) });
  const st = initialState(P);
  for (let i = 0; i < N; i++) st.cell[i] = holes.has(i) ? SHADED : LOOP;
  for (let x = 0; x < P.numEdges; x++) st.e[x] = loopState.e[x] === E_ON ? E_ON : E_OFF;
  P.solution = encodeSolution(P, st);
  return P;
}

function renumberRegions(owner) {
  const map = new Map(), out = new Int16Array(owner.length);
  owner.forEach((g, i) => { if (!map.has(g)) map.set(g, map.size); out[i] = map.get(g); });
  return out;
}

/** Connected hex regions grown from random seeds (min size 2, max size `maxSize`). */
export function growHexRegions(rows, cols, rng, { avgSize = 3.5, maxSize = 6 } = {}) {
  const N = rows * cols, adj = hexAdjacency(rows, cols), owner = new Int16Array(N).fill(-1);
  const count = Math.max(2, Math.round(N / avgSize)), size = new Int16Array(count);
  const seeds = shuffle([...Array(N).keys()], rng).slice(0, count);
  seeds.forEach((i, g) => { owner[i] = g; size[g] = 1; });
  let active = seeds.map((_, g) => g), left = N - count;
  while (left > 0) {
    if (!active.length) {
      for (let i = 0; i < N; i++) {
        if (owner[i] >= 0) continue;
        const near = adj[i].map((j) => owner[j]).filter((g) => g >= 0);
        if (!near.length) continue;
        const g = near.reduce((a, b) => (size[a] <= size[b] ? a : b));
        owner[i] = g; size[g]++; left--;
      }
      continue;
    }
    const q = (rng() * active.length) | 0, g = active[q], free = [];
    for (let i = 0; i < N; i++) if (owner[i] === g) for (const j of adj[i]) if (owner[j] < 0) free.push(j);
    if (!free.length || size[g] >= maxSize) { active.splice(q, 1); continue; }
    const j = free[(rng() * free.length) | 0];
    owner[j] = g; size[g]++; left--;
  }
  for (let i = 0; i < N; i++) {
    if (size[owner[i]] > 1) continue;
    const near = adj[i].map((j) => owner[j]).filter((g) => g !== owner[i]);
    if (near.length) { const to = near.reduce((a, b) => (size[a] <= size[b] ? a : b)); size[owner[i]]--; owner[i] = to; size[to]++; }
  }
  return renumberRegions(owner);
}

/** Symmetric hex regions paired under hexSymmetries(rows, cols)[1]. */
export function growHexSymmetric(rows, cols, rng, { avgSize = 3.5, maxSize = 6 } = {}) {
  const N = rows * cols, adj = hexAdjacency(rows, cols), owner = new Int16Array(N).fill(-1);
  const sym = hexSymmetries(rows, cols)[1];
  const img = (i) => { const [r, c] = sym.cell((i / cols) | 0, i % cols); return r * cols + c; };
  const size = [], twin = []; let next = 0;
  const addReg = (cells, self) => { const g = next++; size.push(0); twin.push(self ? g : g + 1); for (const i of cells) { owner[i] = g; size[g]++; } return g; };
  const target = Math.max(2, Math.round(avgSize));
  const seedPair = () => {
    const cand = []; for (let i = 0; i < N; i++) if (owner[i] < 0 && img(i) !== i && owner[img(i)] < 0) cand.push(i);
    if (!cand.length) return false;
    const x = cand[(rng() * cand.length) | 0];
    const a = addReg([x], false), b = addReg([img(x)], false); twin[a] = b; twin[b] = a;
    return true;
  };
  for (let k = 0; k < Math.max(1, Math.round(N / (2 * target))); k++) seedPair();
  for (let guard = 0; owner.some((g) => g < 0) && guard < 50000; guard++) {
    const grow = [];
    for (let g = 0; g < next; g++) if (g <= twin[g] && size[g] < (rng() < 0.15 ? maxSize : target + 1)) grow.push(g);
    let moved = false;
    for (const g of shuffle(grow, rng)) {
      const fr = [];
      for (let i = 0; i < N; i++) if (owner[i] === g) for (const j of adj[i]) if (owner[j] < 0 && owner[img(j)] < 0 && j !== img(j)) fr.push(j);
      if (!fr.length) continue;
      const j = fr[(rng() * fr.length) | 0];
      owner[j] = g; size[g]++; owner[img(j)] = twin[g]; size[twin[g]]++;
      moved = true; break;
    }
    if (!moved && !seedPair()) break;
  }
  for (let i = 0; i < N; i++) if (owner[i] < 0) { const j = adj[i].find((x) => owner[x] >= 0); if (j !== undefined) { owner[i] = owner[j]; if (owner[img(i)] < 0) owner[img(i)] = owner[img(j)] >= 0 ? owner[img(j)] : owner[j]; } }
  return renumberRegions(owner);
}

/** Polyhex tiling of a hex board by connected k-hex regions (k = 3 trihexes, k = 4 tetrahexes). */
export function tilePolyhex(rows, cols, rng, k = 3, maxNodes = 80000) {
  const N = rows * cols, adj = hexAdjacency(rows, cols);
  if (N % k) return null;
  for (let attempt = 0; attempt < 25; attempt++) {
    const owner = new Int16Array(N).fill(-1);
    let nodes = 0, next = 0;
    const pieces = (c) => {
      let level = new Map([[String(c), [c]]]);
      for (let size = 1; size < k; size++) {
        const grown = new Map();
        for (const cells of level.values()) for (const i of cells) for (const j of adj[i]) {
          if (owner[j] >= 0 || cells.includes(j)) continue;
          const nc = [...cells, j].sort((a, b) => a - b), key = nc.join(',');
          if (!grown.has(key)) grown.set(key, nc);
        }
        level = grown;
      }
      return [...level.values()];
    };
    const pocketsOk = () => {
      const seen = new Uint8Array(N);
      for (let i = 0; i < N; i++) {
        if (owner[i] >= 0 || seen[i]) continue;
        let sz = 0; const st = [i]; seen[i] = 1;
        while (st.length) { const x = st.pop(); sz++; for (const j of adj[x]) if (owner[j] < 0 && !seen[j]) { seen[j] = 1; st.push(j); } }
        if (sz % k) return false;
      }
      return true;
    };
    const rec = () => {
      let c = 0; while (c < N && owner[c] >= 0) c++;
      if (c === N) return true;
      if (++nodes > maxNodes) return false;
      for (const cells of shuffle(pieces(c), rng)) {
        for (const i of cells) owner[i] = next;
        next++;
        if (pocketsOk() && rec()) return true;
        next--;
        for (const i of cells) owner[i] = -1;
        if (nodes > maxNodes) return false;
      }
      return false;
    };
    if (rec()) return renumberRegions(owner);
  }
  return null;
}

const HEX_TIER_ORDER = { Beginner: 0, Medium: 1, Hard: 2, Expert: 3 };

/**
 * Generate one Hex Regional puzzle: find a unique-routing hex loop (findHoles), lay regions over it until hexDifficulty solves it
 * (proving uniqueness and human/hint solvability), then prune region numbers while it stays solvable (and <= maxTier if set).
 * kind: 'blobs' | 'symmetric' | 'trihex' | 'tetrahex'. Returns { puzzle, difficulty, stats } or null.
 */
export function generateHexRegional(rows, cols, rng, { name = 'hex-reg', kind = 'blobs', avgSize = 3.5, maxSize = 6, minHoleShare = 0.24, keep = 0, minTier = null, maxTier = null, mergeBlanks = true, budgetMs = 30000, layoutTries = 24 } = {}) {
  const t0 = Date.now(), deadline = t0 + budgetMs;
  const minRank = minTier ? (HEX_TIER_ORDER[minTier] ?? 0) : 0;
  const maxRank = maxTier ? (HEX_TIER_ORDER[maxTier] ?? 3) : 3;
  const tierOk = (d) => !!d && (HEX_TIER_ORDER[d.tier] ?? 99) <= maxRank;
  const makeLayout = () => (kind === 'trihex' ? tilePolyhex(rows, cols, rng, 3) : kind === 'tetrahex' ? tilePolyhex(rows, cols, rng, 4) : kind === 'symmetric' ? growHexSymmetric(rows, cols, rng, { avgSize, maxSize }) : growHexRegions(rows, cols, rng, { avgSize, maxSize }));
  while (Date.now() < deadline) {
    const holes = findHoles(rows, cols, rng, { minHoleShare, deadline: Math.min(deadline, Date.now() + 8000) });
    if (!holes) return null;
    const lr = loopCount(rows, cols, holes, { limit: 1 });
    if (lr.count !== 1) continue;
    const loopState = lr.solutions[0];
    for (let lt = 0; lt < layoutTries && Date.now() < deadline; lt++) {
      const owner = makeLayout();
      if (!owner) break;
      const nReg = Math.max(...owner) + 1;
      const numbered = new Uint8Array(nReg).fill(1);
      let P = buildHexRegionalPuzzle(rows, cols, holes, loopState, owner, numbered, name);
      let diff = hexDifficulty(P);
      if (!tierOk(diff)) continue;
      // prune region numbers while hexDifficulty still solves it within maxTier
      let left = nReg;
      for (const g of shuffle([...Array(nReg).keys()], rng)) {
        if (Date.now() > deadline || left - 1 < keep * nReg) break;
        numbered[g] = 0;
        const Q = buildHexRegionalPuzzle(rows, cols, holes, loopState, owner, numbered, name);
        const dq = hexDifficulty(Q);
        if (tierOk(dq)) { P = Q; diff = dq; left--; } else numbered[g] = 1;
      }
      if (mergeBlanks && kind === 'blobs') {
        const m = mergeBlankRegions(rows, cols, owner, (g) => !!numbered[g], true);
        if (m.merged) {
          const owner2 = Int16Array.from(m.regions), num2 = new Uint8Array(Math.max(...owner2) + 1);
          numbered.forEach((v, g) => { if (v) num2[m.idOf(g)] = 1; });
          const Q = buildHexRegionalPuzzle(rows, cols, holes, loopState, owner2, num2, name);
          const dq = hexDifficulty(Q);
          if (tierOk(dq)) { P = Q; diff = dq; }
        }
      }
      if ((HEX_TIER_ORDER[diff.tier] ?? 0) < minRank) continue;
      P.rules = 'hex-regional'; P.tier = diff.tier; P.score = diff.score;
      return { puzzle: P, difficulty: diff, stats: { kind, regions: P.regionCells.length, numbered: P.clues.length, boxes: holes.size, ms: Date.now() - t0 } };
    }
  }
  return null;
}

export { SHADED, E_ON };
