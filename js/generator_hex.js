// Hex puzzle generator (spike). Solver-guided, not rule-guided: the human-style rules in rating.js are square-specific, so uniqueness is decided by
// the exhaustive solver (logic.js solve) and "how hard" is measured by how much of the board plain propagation settles.
//
//   1. findHoles: pick the cells that are not on the loop (an independent set for regional hex, or allowing touching pairs for arrow hex so
//      arrows can touch while boxes stay independent) so that exactly one loop runs through the other cells.
//      Start with no holes (a loop through the whole board always exists) and add holes, keeping at least one loop, until it is unique.
//      This is the necessary condition from the square generator: clues decide which holes are boxes, never how the loop routes.
//   2. Aim arrows at it: turn holes into arrow cells (a direction and the number of boxes along that line), most useful first, until the puzzle
//      (arrows + boxes + loop) has exactly one solution.
//   3. Prune: turn arrows back into boxes while no two boxes touch and the solution stays unique.
import { compile, initialState, cloneState, propagate, solve, encodeSolution, emptyLineArrows, mergeBlankRegions, SHADED, LOOP, UNKNOWN, E_UNKNOWN, E_ON, E_OFF, hexStep, hexDistance, hexSymmetries, hexPolygonVoids, hexPolygonSymmetries } from './logic.js';
import { hexDifficulty } from './hexhint.js';

const shuffle = (arr, rng) => { for (let i = arr.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };

/** Exact 3-coloring (0, 1, 2) of the odd-r hex lattice: neighbours always have distinct colors. */
export function hexColor3(r, c) {
  const q = c - ((r - (r & 1)) >> 1);
  return ((q - r) % 3 + 3) % 3;
}

/**
 * Pick interior void cells (strictly inside a regular hexagon of radius R, i.e. hexDistance <= R - 1) to break 3-coloring crystal lock
 * in Hex Regional puzzles. Ensures multi-color coverage when >= 2 voids and verifies no playable cell is trapped with < 2 playable neighbours.
 * style: 'none' | 'center' | 'pair' | 'center-pair' | 'sym4' | 'scattered2' | 'scattered3' | 'scattered4'.
 */
export function pickInteriorVoids(radius, style, rng) {
  if (!style || style === 'none') return [];
  const side = 2 * radius + 1, outer = hexPolygonVoids(radius), adj = hexAdjacency(side, side);
  const center = radius * side + radius;
  const interior = [];
  for (let r = 0; r < side; r++) for (let c = 0; c < side; c++) {
    if (hexDistance(r, c, radius, radius) <= radius - 1) interior.push(r * side + c);
  }
  const okVoids = (list) => {
    const blocked = new Set([...outer, ...list]);
    for (let i = 0; i < side * side; i++) {
      if (blocked.has(i)) continue;
      let deg = 0;
      for (const j of adj[i]) if (!blocked.has(j)) deg++;
      if (deg < 2) return false;
    }
    return true;
  };
  if (style === 'center') return [center];
  if (style === 'pair' || style === 'center-pair') {
    const maxD = Math.min(2, radius - 1);
    const d = (rng() * 3) | 0, dist = 1 + ((rng() * maxD) | 0);
    let r1 = radius, c1 = radius, r2 = radius, c2 = radius;
    for (let s = 0; s < dist; s++) { [r1, c1] = hexStep(r1, c1, d); [r2, c2] = hexStep(r2, c2, d + 3); }
    const out = [r1 * side + c1, r2 * side + c2];
    if (style === 'center-pair') out.push(center);
    return out;
  }
  if (style === 'sym4') {
    const axes = shuffle([0, 1, 2], rng).slice(0, 2);
    for (let t = 0; t < 20; t++) {
      const out = [];
      for (const d of axes) {
        const dist = 1 + ((rng() * Math.min(2, radius - 1)) | 0);
        let r1 = radius, c1 = radius, r2 = radius, c2 = radius;
        for (let s = 0; s < dist; s++) { [r1, c1] = hexStep(r1, c1, d); [r2, c2] = hexStep(r2, c2, d + 3); }
        out.push(r1 * side + c1, r2 * side + c2);
      }
      const uniq = [...new Set(out)];
      if (uniq.length === 4 && okVoids(uniq)) return uniq;
    }
    return pickInteriorVoids(radius, 'center-pair', rng);
  }
  const m = /^scattered(\d+)$/.exec(style);
  const k = m ? +m[1] : 3;
  for (let t = 0; t < 60; t++) {
    const pick = shuffle([...interior], rng).slice(0, k);
    const colors = new Set(pick.map((i) => hexColor3((i / side) | 0, i % side)));
    if (k >= 2 && colors.size < 2) continue;
    if (okVoids(pick)) return pick;
  }
  return [center];
}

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

/** How many loops (up to `limit`) run through exactly the playable cells that are not holes? */
export function loopCount(rows, cols, holes, { limit = 2, maxNodes = 200000, voids = null } = {}) {
  const clues = [];
  if (voids) for (const i of voids) clues.push({ r: (i / cols) | 0, c: i % cols, d: 0, n: -1 });
  for (const i of holes) clues.push({ r: (i / cols) | 0, c: i % cols, d: 0, n: -1 });
  const P = compile({ name: 'loop', grid: 'hex', rows, cols, clues });
  const st = initialState(P);
  for (let i = 0; i < rows * cols; i++) if (!holes.has(i) && !(voids && voids.has(i))) st.cell[i] = LOOP;
  return solve(P, { limit, maxNodes, state: st });
}

/** The cost of a hole set: loop segments still undecided after propagation with every other playable cell on the loop (Infinity: propagation already finds no loop). */
function holeCost(rows, cols, holes, voids = null) {
  const N = rows * cols;
  const clues = [];
  if (voids) for (const i of voids) clues.push({ r: (i / cols) | 0, c: i % cols, d: 0, n: -1 });
  for (const i of holes) clues.push({ r: (i / cols) | 0, c: i % cols, d: 0, n: -1 });
  const P = compile({ name: 'cost', grid: 'hex', rows, cols, clues });
  const st = initialState(P);
  for (let i = 0; i < N; i++) if (!holes.has(i) && !(voids && voids.has(i))) st.cell[i] = LOOP;
  if (!propagate(P, st)) return Infinity;
  let u = 0;
  for (let x = 0; x < P.numEdges; x++) {
    const a = P.edgeA[x], b = P.edgeB[x];
    if (a >= 0 && st.e[x] === E_UNKNOWN && !holes.has(a) && !holes.has(b) && !(voids && (voids.has(a) || voids.has(b)))) u++;
  }
  return u;
}

/** Connected-component size of `holes ∪ {g}` (stopped once it exceeds `cap`). */
function clumpSizeIfAdded(adj, holes, g, cap) {
  const seen = new Set([g]), stack = [g];
  while (stack.length) {
    const u = stack.pop();
    for (const v of adj[u]) {
      if (holes.has(v) && !seen.has(v)) {
        seen.add(v);
        if (seen.size > cap) return seen.size;
        stack.push(v);
      }
    }
  }
  return seen.size;
}

/**
 * A set of holes with exactly one loop through the other playable cells, or null.
 * When `independent` is true (default, required when all holes are boxes as in hex-regional), no two holes touch.
 * When `independent` is false (used for arrow hex, where touching arrows are legal as long as boxes stay independent), holes may form
 * connected clusters up to `maxClump` cells (default 3 = isolated holes, pairs and trios), weighted by `clump` and capped at `maxHoleShare` of playable cells.
 * Optional `voids` (Set of cell indices) fixes off-board or interior void cells before annealing.
 */
export function findHoles(rows, cols, rng, { maxNodes = 200000, deadline = Infinity, minHoleShare = 0.2, maxHoleShare = 0.37, independent = true, clump = 0.7, maxClump = 3, voids = null, roundIters = 3000 * rows * cols, t0 = 1.5, cheap = 12 } = {}) {
  const N = rows * cols, adj = hexAdjacency(rows, cols);
  const playable = [];
  for (let i = 0; i < N; i++) if (!voids || !voids.has(i)) playable.push(i);
  const M = playable.length;
  const maxHoles = independent ? M : Math.floor(maxHoleShare * M);
  const canAdd = (holes, g) => {
    const touches = adj[g].some((j) => holes.has(j));
    if (touches) {
      if (independent) return false;
      if (maxClump > 0 && clumpSizeIfAdded(adj, holes, g, maxClump) > maxClump) return false;
      if (clump < 1 && rng() >= clump) return false;
    }
    return true;
  };
  for (let round = 0; Date.now() < deadline; round++) {
    const holes = new Set();
    let cur = holeCost(rows, cols, holes, voids);
    for (let it = 0; it < roundIters; it++) {
      if ((it & 1023) === 0 && Date.now() > deadline) return null;
      const T = t0 * (1 - it / roundIters) + 0.05;
      const move = rng(), g = playable[(rng() * M) | 0];
      let removed = -1, added = -1;
      if (move < 0.4) { if (holes.has(g) || holes.size >= maxHoles) continue; added = g; }                                  // add a hole
      else if (move < 0.5) { if (!holes.has(g)) continue; removed = g; }                                                   // remove one
      else {                                                                                                               // move one to another cell
        const to = playable[(rng() * M) | 0];
        if (!holes.has(g) || holes.has(to)) continue;
        removed = g; added = to;
      }
      if (removed >= 0) holes.delete(removed);
      if (added >= 0 && !canAdd(holes, added)) { if (removed >= 0) holes.add(removed); continue; }
      if (added >= 0) holes.add(added);
      const c = holeCost(rows, cols, holes, voids);
      if (c <= cur || (c < Infinity && rng() < Math.exp(-(c - cur) / T))) {
        cur = c;
        if (cur <= cheap && holes.size >= minHoleShare * M) {
          const r = loopCount(rows, cols, holes, { limit: 2, maxNodes, voids });
          if (!r.exceeded && r.count === 1) return holes;
        }
      } else { if (added >= 0) holes.delete(added); if (removed >= 0) holes.add(removed); }
    }
  }
  return null;
}

/** The puzzle with arrow cells `arrows` (Map cell -> direction) and optional fixed `voids`; every other hole is a box the solver has to find. */
export function hexPuzzle(rows, cols, holes, arrows, name = 'hex', voids = null) {
  const clues = [];
  if (voids) for (const i of voids) clues.push({ r: (i / cols) | 0, c: i % cols, d: 0, n: -1 });
  for (const [i, d] of arrows) {
    let [r, c] = hexStep((i / cols) | 0, i % cols, d), n = 0;
    while (r >= 0 && c >= 0 && r < rows && c < cols) { const j = r * cols + c; if (!(voids && voids.has(j)) && holes.has(j) && !arrows.has(j)) n++; [r, c] = hexStep(r, c, d); }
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

/** How many playable cells lie on the line from cell i in direction d to the edge of the board. */
function lineLength(rows, cols, i, d, voids = null) {
  let n = 0, [r, c] = hexStep((i / cols) | 0, i % cols, d);
  while (r >= 0 && c >= 0 && r < rows && c < cols) { if (!(voids && voids.has(r * cols + c))) n++; [r, c] = hexStep(r, c, d); }
  return n;
}

/** For each hole, the direction whose line covers the most playable cells that no earlier arrow's line covers (ties random): n = 0 arrows still pin cells to the loop. A line of no playable cells at all is never chosen. */
function coveringDirections(rows, cols, holes, rng, voids = null) {
  const covered = new Set(), arrows = new Map();
  for (const i of shuffle([...holes], rng)) {
    let best = 0, bestGain = -1;
    for (const d of shuffle([0, 1, 2, 3, 4, 5].filter((q) => lineLength(rows, cols, i, q, voids) > 0), rng)) {
      let [r, c] = hexStep((i / cols) | 0, i % cols, d), gain = 0;
      while (r >= 0 && c >= 0 && r < rows && c < cols) { const j = r * cols + c; if (!(voids && voids.has(j)) && !covered.has(j)) gain++; [r, c] = hexStep(r, c, d); }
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
 * becomes a box the solver must find is dropped when the puzzle stays unique (and no two boxes touch). A check that runs out of nodes counts
 * as "not provably unique" and keeps the arrow. Then `redirect` rounds try another direction for an arrow and see whether that frees a different one.
 * Pass `radius` (e.g. 2, 3, 4, 5) to generate on a regular hexagon of side length radius+1 (rows = cols = 2*radius+1 with outer corner voids).
 */
export function generateHex(rows, cols, rng, { name = 'hex', maxNodes = 100000, budgetMs = 60000, restarts = 30, redirect = 2, minHoleShare = 0.2, maxHoleShare = 0.37, independent = false, clump = 0.7, maxClump = 3, radius = null, voids = null, keepArrows = 0, pruneNodes = 20000, mode = 'probe' } = {}) {
  if (radius != null) { rows = cols = 2 * radius + 1; voids = voids ? new Set([...hexPolygonVoids(radius), ...voids]) : hexPolygonVoids(radius); }
  const t0 = Date.now(), deadline = t0 + budgetMs;
  const holes = findHoles(rows, cols, rng, { maxNodes, deadline, minHoleShare, maxHoleShare, independent, clump, maxClump, voids });
  if (!holes) return { fail: 'time (finding holes)' };
  const tHoles = Date.now() - t0;
  const adj = hexAdjacency(rows, cols);
  let arrows = null, checks = 0;
  // what a puzzle must pass to keep an arrow away: 'probe' = solvable by propagation and one-step lookahead (what a person can do), 'unique' = just one solution
  const test = mode === 'unique' ? (P) => !!uniqueSolution(P, pruneNodes) : (P) => probeLevel(P) >= 0;
  for (let k = 0; k < restarts && !arrows; k++) {
    const a = coveringDirections(rows, cols, holes, rng, voids);
    if (k > 0) for (const i of a.keys()) if (rng() < 0.2) { const d = (rng() * 6) | 0; if (lineLength(rows, cols, i, d, voids) > 0) a.set(i, d); }        // a few random turns away from the greedy cover
    checks++;
    if (test(hexPuzzle(rows, cols, holes, a, name, voids))) arrows = a;
  }
  if (!arrows) return { fail: 'no unique all-arrow puzzle' };
  const arrowsBeforePrune = arrows.size;
  const canBeBox = (i) => !adj[i].some((j) => holes.has(j) && !arrows.has(j));
  const stillUnique = () => { checks++; return test(hexPuzzle(rows, cols, holes, arrows, name, voids)); };
  const minArrowCount = Math.ceil(keepArrows * arrowsBeforePrune);
  const prune = () => {
    let removed = 0;
    for (const i of shuffle([...arrows.keys()], rng)) {
      if (Date.now() > deadline || arrows.size <= minArrowCount) break;
      if (!canBeBox(i)) continue;
      const d = arrows.get(i);
      arrows.delete(i);
      if (stillUnique()) removed++; else arrows.set(i, d);
    }
    return removed;
  };
  prune();
  for (let round = 0; round < redirect && arrows.size > minArrowCount && Date.now() < deadline; round++) {
    let gained = 0;
    for (const i of shuffle([...arrows.keys()], rng)) {
      if (Date.now() > deadline) break;
      if (!arrows.has(i)) continue;
      const d0 = arrows.get(i);
      let freed = false;
      for (const d of shuffle([0, 1, 2, 3, 4, 5].filter((x) => x !== d0 && lineLength(rows, cols, i, x, voids) > 0), rng)) {
        arrows.set(i, d);
        if (!stillUnique()) continue;
        // the new direction keeps it unique: does it let another arrow go?
        for (const j of shuffle([...arrows.keys()].filter((x) => x !== i), rng)) {
          if (!canBeBox(j)) continue;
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
  let P = hexPuzzle(rows, cols, holes, arrows, name, voids);
  // An arrow must count something: one whose line holds only other arrows (the line is not empty, but nothing in it can be a box) is turned another way if
  // the puzzle stays solvable, and if none can be, this attempt is given up.
  for (const k of emptyLineArrows(P)) {
    const i = P.clues[k].r * cols + P.clues[k].c, d0 = arrows.get(i);
    for (const d of shuffle([0, 1, 2, 3, 4, 5].filter((x) => x !== d0 && lineLength(rows, cols, i, x, voids) > 0), rng)) { arrows.set(i, d); if (stillUnique()) break; arrows.set(i, d0); }
  }
  P = hexPuzzle(rows, cols, holes, arrows, name, voids);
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
      level: probe(P).level, steps: probe(P).steps, cells: rows * cols - (voids ? voids.size : 0), holes: holes.size, arrows: arrows.size, arrowsBeforePrune, boxes: holes.size - arrows.size, undecided: undecided(P), nodes,
      checks, msHoles: tHoles, msTotal: Date.now() - t0,
    },
  };
}

/** The solution of a generated puzzle as a list of the cells that are boxes (for display). */
export const boxCells = (P) => { const out = []; for (let i = 0; i < P.N; i++) if (P.solution[i] === 'x') out.push(i); return out; };

/** Build a compiled hex regional puzzle (with encoded solution) from a loop state, region owner array, numbered-region flags, and optional fixed voids. */
export function buildHexRegionalPuzzle(rows, cols, holes, loopState, owner, numbered, name = 'hex-reg', voids = null) {
  const N = rows * cols;
  let R = 0;
  for (const g of owner) if (g + 1 > R) R = g + 1;
  const cells = Array.from({ length: R }, () => []);
  owner.forEach((g, i) => cells[g].push(i));
  const clues = [];
  if (voids) for (const i of voids) clues.push({ r: (i / cols) | 0, c: i % cols, d: 0, n: -1 });
  cells.forEach((list, g) => {
    const playable = voids ? list.filter((j) => !voids.has(j)) : list;
    if (!playable.length || !numbered[g]) return;
    const i = playable[0];
    clues.push({ r: (i / cols) | 0, c: i % cols, d: 0, n: playable.filter((j) => holes.has(j)).length, region: true });
  });
  clues.sort((a, b) => a.r - b.r || a.c - b.c);
  const P = compile({ name, grid: 'hex', rows, cols, clues, regions: Array.from(owner) });
  const st = initialState(P);
  for (let i = 0; i < N; i++) if (P.clueAt[i] < 0) st.cell[i] = holes.has(i) ? SHADED : LOOP;
  for (let x = 0; x < P.numEdges; x++) st.e[x] = loopState.e[x] === E_ON ? E_ON : E_OFF;
  P.solution = encodeSolution(P, st);
  return P;
}

function renumberRegions(owner) {
  const map = new Map(), out = new Int16Array(owner.length);
  owner.forEach((g, i) => { if (!map.has(g)) map.set(g, map.size); out[i] = map.get(g); });
  return out;
}

/** Assign each void cell its own 1-cell region id (after playable regions) and renumber contiguously. */
function finalizeOwnerWithVoids(owner, voids) {
  if (!voids || !voids.size) return renumberRegions(owner);
  let next = 0;
  for (const g of owner) if (g + 1 > next) next = g + 1;
  for (const i of voids) owner[i] = next++;
  return renumberRegions(owner);
}

/** Connected hex regions grown from random seeds over playable cells (min size 2, max size `maxSize`). */
export function growHexRegions(rows, cols, rng, { avgSize = 3.5, maxSize = 6, voids = null } = {}) {
  const N = rows * cols, adj = hexAdjacency(rows, cols), owner = new Int16Array(N).fill(-1);
  const playable = [];
  for (let i = 0; i < N; i++) if (!voids || !voids.has(i)) playable.push(i);
  const M = playable.length;
  const count = Math.max(2, Math.round(M / avgSize)), size = new Int16Array(count);
  const seeds = shuffle([...playable], rng).slice(0, count);
  seeds.forEach((i, g) => { owner[i] = g; size[g] = 1; });
  let active = seeds.map((_, g) => g), left = M - count;
  while (left > 0) {
    if (!active.length) {
      let moved = false;
      for (const i of playable) {
        if (owner[i] >= 0) continue;
        const near = adj[i].map((j) => owner[j]).filter((g) => g >= 0);
        if (!near.length) continue;
        const g = near.reduce((a, b) => (size[a] <= size[b] ? a : b));
        owner[i] = g; size[g]++; left--; moved = true;
      }
      if (!moved) break;
      continue;
    }
    const q = (rng() * active.length) | 0, g = active[q], free = [];
    for (const i of playable) if (owner[i] === g) for (const j of adj[i]) if ((!voids || !voids.has(j)) && owner[j] < 0) free.push(j);
    if (!free.length || size[g] >= maxSize) { active.splice(q, 1); continue; }
    const j = free[(rng() * free.length) | 0];
    owner[j] = g; size[g]++; left--;
  }
  for (const i of playable) {
    if (owner[i] < 0 || size[owner[i]] > 1) continue;
    const near = adj[i].map((j) => owner[j]).filter((g) => g >= 0 && g !== owner[i]);
    if (near.length) { const to = near.reduce((a, b) => (size[a] <= size[b] ? a : b)); size[owner[i]]--; owner[i] = to; size[to]++; }
  }
  return finalizeOwnerWithVoids(owner, voids);
}

/** Symmetric hex regions paired under a 2-fold symmetry (on regular hexagons, picks a random involution preserving `voids`). */
export function growHexSymmetric(rows, cols, rng, { avgSize = 3.5, maxSize = 6, voids = null } = {}) {
  const N = rows * cols, adj = hexAdjacency(rows, cols), owner = new Int16Array(N).fill(-1);
  const isVoid = (i) => !!(voids && voids.has(i));
  const playable = [];
  for (let i = 0; i < N; i++) if (!isVoid(i)) playable.push(i);
  let sym = hexSymmetries(rows, cols)[1];
  if (voids && rows === cols && (rows & 1) === 1 && rows >= 5) {
    const R = (rows - 1) >> 1;
    const outer = hexPolygonVoids(R);
    let isPoly = true;
    for (const i of outer) if (!voids.has(i)) { isPoly = false; break; }
    if (isPoly) {
      // Pick any non-identity involution in D6 (rot180 or one of 6 mirrors) that maps voids onto voids.
      const invs = hexPolygonSymmetries(R).slice(1).filter((t) => {
        for (const i of playable) {
          const [r1, c1] = t.cell((i / cols) | 0, i % cols);
          if (r1 < 0 || c1 < 0 || r1 >= rows || c1 >= cols) return false;
          const j = r1 * cols + c1;
          if (isVoid(j)) return false;
          const [r2, c2] = t.cell(r1, c1);
          if (r2 * cols + c2 !== i) return false;
        }
        return true;
      });
      if (invs.length) sym = invs[(rng() * invs.length) | 0];
    }
  }
  const img = (i) => { const [r, c] = sym.cell((i / cols) | 0, i % cols); return r * cols + c; };
  const size = [], twin = []; let next = 0;
  const addReg = (cells, self) => { const g = next++; size.push(0); twin.push(self ? g : g + 1); for (const i of cells) { owner[i] = g; size[g]++; } return g; };
  const target = Math.max(2, Math.round(avgSize));
  const seedPair = () => {
    const cand = []; for (const i of playable) if (owner[i] < 0 && img(i) !== i && owner[img(i)] < 0) cand.push(i);
    if (!cand.length) return false;
    const x = cand[(rng() * cand.length) | 0];
    const a = addReg([x], false), b = addReg([img(x)], false); twin[a] = b; twin[b] = a;
    return true;
  };
  for (let k = 0; k < Math.max(1, Math.round(playable.length / (2 * target))); k++) seedPair();
  for (let guard = 0; playable.some((i) => owner[i] < 0) && guard < 50000; guard++) {
    const grow = [];
    for (let g = 0; g < next; g++) if (g <= twin[g] && size[g] < (rng() < 0.15 ? maxSize : target + 1)) grow.push(g);
    let moved = false;
    for (const g of shuffle(grow, rng)) {
      const fr = [];
      for (const i of playable) if (owner[i] === g) for (const j of adj[i]) if (!isVoid(j) && owner[j] < 0 && owner[img(j)] < 0 && j !== img(j)) fr.push(j);
      if (!fr.length) continue;
      const j = fr[(rng() * fr.length) | 0];
      owner[j] = g; size[g]++; owner[img(j)] = twin[g]; size[twin[g]]++;
      moved = true; break;
    }
    if (!moved && !seedPair()) break;
  }
  for (let pass = 0; pass < 8 && playable.some((i) => owner[i] < 0); pass++) {
    for (const i of playable) {
      if (owner[i] >= 0) continue;
      const j = adj[i].find((x) => !isVoid(x) && owner[x] >= 0);
      if (j === undefined) continue;
      owner[i] = owner[j];
      const mi = img(i), mj = img(j);
      if (owner[mi] < 0 && !isVoid(mi) && owner[mj] >= 0) owner[mi] = owner[mj];
    }
  }
  return finalizeOwnerWithVoids(owner, voids);
}

/** Polyhex tiling of playable cells on a hex board by connected k-hex regions (k = 3 trihexes, k = 4 tetrahexes). */
export function tilePolyhex(rows, cols, rng, k = 3, maxNodes = 80000, voids = null) {
  const N = rows * cols, adj = hexAdjacency(rows, cols);
  const isVoid = (i) => !!(voids && voids.has(i));
  const M = N - (voids ? voids.size : 0);
  if (M % k) return null;
  for (let attempt = 0; attempt < 25; attempt++) {
    const owner = new Int16Array(N).fill(-1);
    if (voids) for (const i of voids) owner[i] = -2;
    let nodes = 0, next = 0;
    const pieces = (c) => {
      let level = new Map([[String(c), [c]]]);
      for (let size = 1; size < k; size++) {
        const grown = new Map();
        for (const cells of level.values()) for (const i of cells) for (const j of adj[i]) {
          if (owner[j] !== -1 || cells.includes(j)) continue;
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
        if (owner[i] !== -1 || seen[i]) continue;
        let sz = 0; const st = [i]; seen[i] = 1;
        while (st.length) { const x = st.pop(); sz++; for (const j of adj[x]) if (owner[j] === -1 && !seen[j]) { seen[j] = 1; st.push(j); } }
        if (sz % k) return false;
      }
      return true;
    };
    const rec = () => {
      let c = 0; while (c < N && owner[c] !== -1) c++;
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
    if (rec()) return finalizeOwnerWithVoids(owner, voids);
  }
  return null;
}

const HEX_TIER_ORDER = { Beginner: 0, Medium: 1, Hard: 2, Expert: 3 };

/**
 * Generate one Hex Regional puzzle: find a unique-routing hex loop (findHoles), lay regions over it until hexDifficulty solves it
 * (proving uniqueness and human/hint solvability), then prune region numbers while it stays solvable (and <= maxTier if set).
 * kind: 'blobs' | 'symmetric' | 'trihex' | 'tetrahex'.
 * Pass `radius` (e.g. 3 or 4) and `voidStyle` ('center' | 'pair' | 'center-pair' | 'sym4' | 'scattered2' | 'scattered3' | 'scattered4')
 * to generate on a regular hexagon with interior defect voids. Returns { puzzle, difficulty, stats } or null.
 */
export function generateHexRegional(rows, cols, rng, { name = 'hex-reg', kind = 'blobs', avgSize = 3.5, maxSize = 6, minHoleShare = 0.2, keep = 0, minTier = null, maxTier = null, mergeBlanks = true, radius = null, voids = null, voidStyle = null, budgetMs = 30000, layoutTries = 24 } = {}) {
  const t0 = Date.now(), deadline = t0 + budgetMs;
  const minRank = minTier ? (HEX_TIER_ORDER[minTier] ?? 0) : 0;
  const maxRank = maxTier ? (HEX_TIER_ORDER[maxTier] ?? 3) : 3;
  const tierOk = (d) => !!d && (HEX_TIER_ORDER[d.tier] ?? 99) <= maxRank;
  if (radius != null) rows = cols = 2 * radius + 1;
  while (Date.now() < deadline) {
    let curVoids = voids;
    if (radius != null) {
      const inner = pickInteriorVoids(radius, voidStyle || 'center', rng);
      curVoids = new Set([...hexPolygonVoids(radius), ...inner, ...(voids || [])]);
    }
    const holes = findHoles(rows, cols, rng, { minHoleShare, voids: curVoids, deadline: Math.min(deadline, Date.now() + 8000) });
    if (!holes) return null;
    const lr = loopCount(rows, cols, holes, { limit: 1, voids: curVoids });
    if (lr.count !== 1) continue;
    const loopState = lr.solutions[0];
    const makeLayout = () => (kind === 'trihex' ? tilePolyhex(rows, cols, rng, 3, 80000, curVoids) : kind === 'tetrahex' ? tilePolyhex(rows, cols, rng, 4, 80000, curVoids) : kind === 'symmetric' ? growHexSymmetric(rows, cols, rng, { avgSize, maxSize, voids: curVoids }) : growHexRegions(rows, cols, rng, { avgSize, maxSize, voids: curVoids }));
    for (let lt = 0; lt < layoutTries && Date.now() < deadline; lt++) {
      const owner = makeLayout();
      if (!owner) break;
      const nReg = Math.max(...owner) + 1;
      const voidRegs = new Set();
      if (curVoids) for (const i of curVoids) voidRegs.add(owner[i]);
      const playRegs = [];
      for (let g = 0; g < nReg; g++) if (!voidRegs.has(g)) playRegs.push(g);
      const numbered = new Uint8Array(nReg);
      for (const g of playRegs) numbered[g] = 1;
      let P = buildHexRegionalPuzzle(rows, cols, holes, loopState, owner, numbered, name, curVoids);
      let diff = hexDifficulty(P);
      if (!tierOk(diff)) continue;
      // prune region numbers while hexDifficulty still solves it within maxTier
      let left = playRegs.length;
      for (const g of shuffle([...playRegs], rng)) {
        if (Date.now() > deadline || left - 1 < keep * playRegs.length) break;
        numbered[g] = 0;
        const Q = buildHexRegionalPuzzle(rows, cols, holes, loopState, owner, numbered, name, curVoids);
        const dq = hexDifficulty(Q);
        if (tierOk(dq)) { P = Q; diff = dq; left--; } else numbered[g] = 1;
      }
      if (mergeBlanks && kind === 'blobs') {
        const m = mergeBlankRegions(rows, cols, owner, (g) => !!numbered[g] || voidRegs.has(g), true);
        if (m.merged) {
          const owner2 = Int16Array.from(m.regions), num2 = new Uint8Array(Math.max(...owner2) + 1);
          numbered.forEach((v, g) => { if (v) num2[m.idOf(g)] = 1; });
          const Q = buildHexRegionalPuzzle(rows, cols, holes, loopState, owner2, num2, name, curVoids);
          const dq = hexDifficulty(Q);
          if (tierOk(dq)) { P = Q; diff = dq; }
        }
      }
      if ((HEX_TIER_ORDER[diff.tier] ?? 0) < minRank) continue;
      P.rules = diff.rules || 'hex-regional'; P.tier = diff.tier; P.score = diff.score;
      return { puzzle: P, difficulty: diff, stats: { kind, voidStyle, regions: playRegs.length, numbered: P.clues.filter((c) => c.region).length, boxes: holes.size, ms: Date.now() - t0 } };
    }
  }
  return null;
}

export { SHADED, E_ON };
