// Rules that imagine a box or a segment and follow the lines it forces.
// Part of the human-style solver: the rule table and the solving loop are in ../rating.js.
import { UNKNOWN, SHADED, LOOP, CLUE, E_UNKNOWN, E_ON, E_OFF, cloneState } from '../logic.js';
import { onCount, components, validEdge, firing, setCell, setEdge } from './position.js';
import { adjacent, touchesShaded } from './ranges.js';

/**
 * The "lines only" consequences of a position: shaded cells make their neighbours loop, a loop cell with exactly two
 * exits uses both, a cell with two lines has no more. No clue reasoning. Returns the first cell that ends up with
 * three lines or with too few exits, or a cell of a cycle that closes the loop too early (and sets st.closedEarly), or -1. Mutates `st`.
 * Sets st.forced to the number of segments it had to draw. With `cap`, gives up (-1) as soon as it has drawn more than that many: the
 * "short chain" version, which only sees contradictions a person reaches in a few forced steps.
 * `why` (optional, for explanations): pass { off: new Map(), ev: new Map(), events: [] } and it is filled with where everything came from:
 * events[k] = { edges, deps } is a cell that had exactly two ways and so drew `edges`, because of the drawn segments `deps`; ev maps a
 * drawn segment to its event; off maps a segment ruled out by a full cell to the segments that filled it; why.fail = { cell, kind, deps }
 * is the contradiction ('three' lines, or too few 'ways') and the drawn segments it rests on. Following deps back through ev gives just
 * the lines that matter to the contradiction.
 */
export function followLines(P, st, cap = Infinity, why = null) {
  const { N, ed, nb } = P, cols = P.cols;
  // the number of segments on at each cell, kept up to date as segments are added (this used to be recounted from the four edges of a cell
  // and of each neighbour, many times per cell on every pass: the largest cost of the lookahead rules)
  const onc = new Int8Array(N);
  for (let x = 0; x < P.numEdges; x++) if (st.e[x] === E_ON) { const a = x >> 1; onc[a]++; onc[(x & 1) ? a + cols : a + 1]++; }
  let changed = false, forced = 0;
  const start = why ? { cell: Uint8Array.from(st.cell), on: Int8Array.from(onc) } : null;
  const onAt = (c) => { const o = []; for (let d = 0; d < 4; d++) { const x = ed[c * 4 + d]; if (x >= 0 && st.e[x] === E_ON) o.push(x); } return o; };
  const rootLoop = (c) => { if (start.cell[c] === LOOP || start.on[c] > 0) return true; for (let d = 0; d < 4; d++) { const j = nb[c * 4 + d]; if (j >= 0 && start.cell[j] === SHADED) return true; } return false; };
  const excludedDeps = (c) => {                                  // the drawn segments behind each way out that `c` has lost
    const o = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c * 4 + d]; if (x < 0) continue;
      const j = nb[c * 4 + d];
      if (st.e[x] === E_OFF) { const w = why.off.get(x); if (w) o.push(...w); }
      else if (st.cell[j] !== SHADED && st.e[x] !== E_ON && onc[j] >= 2) o.push(...onAt(j));
    }
    return o;
  };
  const done = (v) => { st.forced = forced; return v; };
  const putCell = (idx, v) => { if (st.cell[idx] === 0) { st.cell[idx] = v; changed = true; } };
  const putEdge = (x, v) => {
    if (st.e[x] !== 0) return;
    st.e[x] = v; changed = true;
    if (v === E_ON) { const a = x >> 1; onc[a]++; onc[(x & 1) ? a + cols : a + 1]++; forced++; }
  };
  for (let guard = 0; guard < 500; guard++) {
    changed = false;
    for (let i = 0; i < N; i++) {
      const s = st.cell[i];
      if (s === CLUE) continue;
      if (s === SHADED) {
        for (let d = 0; d < 4; d++) {
          const x = ed[i * 4 + d];
          if (x < 0) continue;
          putEdge(x, E_OFF);
          putCell(nb[i * 4 + d], LOOP);
        }
        continue;
      }
      const on = onc[i];
      if (on > 0 && s === UNKNOWN) putCell(i, LOOP);
      let ex = 0;                                                   // exits(): neighbours it could still connect to
      for (let d = 0; d < 4; d++) {
        const x = ed[i * 4 + d];
        if (x < 0) continue;
        const j = nb[i * 4 + d];
        if (st.e[x] === E_OFF || st.cell[j] === SHADED) continue;
        if (st.e[x] !== E_ON && onc[j] >= 2) continue;              // a full cell takes no more segments
        ex++;
      }
      if ((s === LOOP || on > 0) && (on > 2 || ex < 2)) {
        if (why) why.fail = { cell: i, kind: on > 2 ? 'three' : 'ways', deps: on > 2 ? onAt(i) : [...excludedDeps(i), ...(rootLoop(i) ? [] : onAt(i))] };
        return done(i);
      }
      if (s === LOOP || on > 0) {
        const deps = why && on !== 2 && ex === 2 ? [...excludedDeps(i), ...(rootLoop(i) ? [] : onAt(i))] : null, drawn = [];
        for (let d = 0; d < 4; d++) {
          const x = ed[i * 4 + d];
          if (x < 0 || st.e[x] !== E_UNKNOWN || st.cell[nb[i * 4 + d]] === SHADED) continue;
          if (on === 2) { if (why) why.off.set(x, onAt(i)); putEdge(x, E_OFF); }
          else if (ex === 2 && onc[nb[i * 4 + d]] < 2) { putEdge(x, E_ON); drawn.push(x); } // a full neighbour is not one of the two ways out
        }
        if (why && drawn.length) { for (const x of drawn) why.ev.set(x, why.events.length); why.events.push({ edges: drawn, deps }); }
        if (forced > cap) return done(-1);
      }
    }
    for (let x = 0; x < P.numEdges; x++) {
      if (st.e[x] !== E_ON) continue;
      const a = x >> 1;
      putCell(a, LOOP); putCell((x & 1) ? a + cols : a + 1, LOOP);
    }
    if (!changed) {
      const c = closedEarly(P, st);
      if (c >= 0) { st.closedEarly = true; return done(c); }
      return done(-1);
    }
  }
  return done(-1);
}

/** A cell of a closed cycle of segments when loop cells lie outside it (the loop closed too early), else -1. */
function closedEarly(P, st) {
  const { find, cycleRoot } = components(P, st);
  if (cycleRoot < 0) return -1;
  let outside = false, on = -1;
  for (let i = 0; i < P.N; i++) {
    if (find(i) === cycleRoot) { if (on < 0 && onCount(P, st, i) > 0) on = i; }
    else if (st.cell[i] === LOOP) outside = true;
  }
  return outside ? on : -1;
}

/**
 * Imagine a cell is shaded and add the lines that forces: if some cell gets three lines (or is left stranded), it is loop.
 * `closes`: which kind of contradiction counts (true: the loop closes early; false: three lines or too few ways out; null: either).
 * `cap`: give up on a box whose lines take more than this many forced segments. The firings come shortest chain first (then by cell),
 * so Hint shows the one a person can follow most easily; info.forced is the number of segments the box forces.
 */
function shadeForces(P, st, closes, cap = Infinity) {
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    const st2 = cloneState(st);
    st2.cell[i] = SHADED;
    const bad = followLines(P, st2, cap);
    if (bad >= 0 && (closes === null || !!st2.closedEarly === closes)) out.push(firing([setCell(i, LOOP)], { cell: i, stranded: bad, forced: st2.forced }));
  }
  return out.sort((a, b) => a.info.forced - b.info.forced || a.info.cell - b.info.cell);
}

export const shadeForcesLines = (P, st) => shadeForces(P, st, false);   // a cell ends up with three lines or too few ways out

export const shadeClosesLoop = (P, st) => shadeForces(P, st, true);     // the forced lines close the loop too early

// ---- how many boxes a line has room for, counting the cells a box would starve
//
// A clue's boxes never touch, and there is one more thing a person sees along a line: if the cell BETWEEN two boxes (one cell apart) is a loop cell
// with fewer than two other ways out, those two boxes cannot both stand. cluePlacements knows only that boxes do not touch, and placementDeadEnd,
// which does see this, lists every placement and gives up on a long line. Here the room is counted in one pass along the line.

/** Ways out a loop cell m would have if the cells in `skip` (boxes) were taken away. */
function exitsSkipping(P, st, m, skip) {
  let n = 0;
  for (let d = 0; d < 4; d++) {
    const x = P.ed[m * 4 + d], j = P.nb[m * 4 + d];
    if (x < 0 || j < 0 || skip.includes(j) || st.e[x] === E_OFF || st.cell[j] === SHADED) continue;
    if (st.e[x] !== E_ON && onCount(P, st, j) >= 2) continue;
    n++;
  }
  return n;
}

/**
 * The most boxes the line of an orthogonal clue can still take, in `st`: the open cells of the line (not touching a box) are lined up and the
 * best choice is counted, where two cells cannot both be boxes when they touch, or when the cell between them would be left with fewer than
 * two ways out, and a cell cannot be a box when it would leave a neighbour on the line with fewer than two. Returns { room, shaded }: the boxes
 * the line can end up with are shaded + room at the most.
 */
function lineModel(P, st, k) {
  const cl = P.clues[k], d = cl.d;
  let shaded = 0;
  const cand = [];
  for (const i of P.rays[k]) {
    if (st.cell[i] === SHADED) { shaded++; continue; }
    if (st.cell[i] !== UNKNOWN || touchesShaded(P, st, i)) continue;
    const back = P.nb[i * 4 + (d + 2) % 4], ahead = P.nb[i * 4 + d];
    if ((back >= 0 && st.cell[back] !== SHADED && exitsSkipping(P, st, back, [i]) < 2) || (ahead >= 0 && st.cell[ahead] !== SHADED && exitsSkipping(P, st, ahead, [i]) < 2)) continue;
    cand.push(i);
  }
  const conflict = (a, b) => {
    if (adjacent(P, a, b)) return true;
    const m = P.nb[a * 4 + d];                                    // one cell apart on the line, with a loop cell between
    return m >= 0 && P.nb[m * 4 + d] === b && st.cell[m] !== SHADED && exitsSkipping(P, st, m, [a, b]) < 2;
  };
  return { shaded, cand, conflict };
}

export function lineRoom(P, st, k) {
  const { shaded, cand, conflict } = lineModel(P, st, k);
  // best[t]: most boxes among the cells so far, t = which of the last two cells are boxes (bit 0: the last one, bit 1: the one before)
  let best = [0, -Infinity, -Infinity, -Infinity];
  for (let p = 0; p < cand.length; p++) {
    const next = [-Infinity, -Infinity, -Infinity, -Infinity];
    for (let t = 0; t < 4; t++) {
      const v = best[t];
      if (v === -Infinity) continue;
      const skip = (t & 1) << 1;                                  // the cell is not a box: the last one becomes "the one before"
      if (v > next[skip]) next[skip] = v;
      const clash = ((t & 1) && p > 0 && conflict(cand[p - 1], cand[p])) || ((t & 2) && p > 1 && conflict(cand[p - 2], cand[p]));
      if (!clash && v + 1 > next[skip | 1]) next[skip | 1] = v + 1;
    }
    best = next;
  }
  return { room: Math.max(...best), shaded };
}

/**
 * The open cells of a clue's line split into groups of cells that pairwise cannot both be boxes (for the hint: "each group holds at most one"),
 * taken from the first cell on. The number of groups is an upper bound on the room; it equals it for the lines the hints are about.
 */
export function roomGroups(P, st, k) {
  const { cand, conflict } = lineModel(P, st, k);
  const groups = [];
  for (const i of cand) {
    const last = groups[groups.length - 1];
    if (last && last.every((j) => conflict(j, i))) last.push(i); else groups.push([i]);
  }
  return groups;
}

const orthogonalClues = (P) => P._orthoClues || (P._orthoClues = P.clues.map((cl, k) => (cl.n >= 0 && !cl.region && !cl.koburin && cl.d < 4 ? k : -1)).filter((k) => k >= 0));

/**
 * Hard: imagine a box at a cell and follow only the lines it forces (the neighbours' dots, the cells left with two ways out, as in
 * shadeForcesLines). If some clue's line is then left without room for the boxes it still needs, counting the room with lineRoom, the cell is a
 * dot. The lines themselves are not contradictory here (that is shadeForcesLines): it is the clue that cannot place its boxes.
 * info: { cell, clue, need, room, probe } where probe is the position after the box and its forced lines.
 */
export function boxStarvesClueByPlacements(P, st) {
  const clues = orthogonalClues(P);
  if (!clues.length) return [];
  const out = [];
  const near = new Uint8Array(P.N);
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    const probe = cloneState(st);
    probe.cell[i] = SHADED;
    if (followLines(P, probe) >= 0) continue;                    // a contradiction of the lines alone: shadeForcesLines' business
    // the clues whose line the probe changed, or whose line lies right next to a change (a cell's ways out depend on its neighbours)
    near.fill(0);
    for (let j = 0; j < P.N; j++) {
      let changed = probe.cell[j] !== st.cell[j];
      for (let d = 0; d < 4 && !changed; d++) { const x = P.ed[j * 4 + d]; if (x >= 0 && probe.e[x] !== st.e[x]) changed = true; }
      if (!changed) continue;
      near[j] = 1;
      for (let d = 0; d < 4; d++) { const m = P.nb[j * 4 + d]; if (m >= 0) near[m] = 1; }
    }
    for (const k of clues) {
      if (!P.rays[k].some((j) => near[j])) continue;
      const { room, shaded } = lineRoom(P, probe, k), need = P.lo[k] - shaded;
      if (need > room) { out.push(firing([setCell(i, LOOP)], { cell: i, clue: k, need, room })); break; }
    }
  }
  return out;
}

/**
 * The lines that matter when a box leads to a contradiction (for the explanation, and the cost of shadeShortChain): follow the forced
 * lines (followLines with its provenance) back from the contradiction and keep only the segments it depends on. A cell that had exactly
 * two ways out draws both, but a person only needs the one that feeds the contradiction, so its partner is not counted. Returns
 *   { edges, bad, three, cells, s2 }: `edges` the segments that matter (as edge indexes, none of them drawn yet), `s2` the position after
 *   the box and everything it forces, `bad` the cell followLines found stranded. `three` is true when the picture is "some cells end up
 *   with three lines" (`cells`): `bad` itself gets three, or it has just two ways out, both forced, and one leads into a cell the forced
 *   lines already filled (the line into that cell is counted too: it is the third). Otherwise `three` is false and `cells` is empty.
 * Null when there is no contradiction, or the loop closes early. `cap`: give up on a box whose lines take more than this many segments.
 */
export function boxProof(P, st, box, cap = Infinity) {
  return hypothesisProof(P, st, [setCell(box, SHADED)], cap);
}

/** boxProof for any imagined move (`sets`, as in a firing: a box, a dot, a segment drawn or ruled out). */
export function hypothesisProof(P, st, sets, cap = Infinity) {
  const s2 = cloneState(st);
  for (const [kind, idx, v] of sets) (kind === 'c' ? s2.cell : s2.e)[idx] = v;
  const why = { off: new Map(), ev: new Map(), events: [] };
  const bad = followLines(P, s2, cap, why);
  if (bad < 0 || s2.closedEarly || !why.fail) return null;
  const need = new Set(), stack = [...why.fail.deps];
  while (stack.length) {
    const x = stack.pop(), id = why.ev.get(x);
    if (id === undefined || need.has(x)) continue;
    need.add(x);
    stack.push(...why.events[id].deps);
  }
  const out = { edges: [], bad, three: false, cells: [], s2 };
  if (why.fail.kind === 'three') { out.three = true; out.cells = [bad]; }
  else {
    const ways = [];                                             // everywhere `bad` could go, if the box's lines did not fill cells
    for (let d = 0; d < 4; d++) {
      const x = P.ed[bad * 4 + d]; if (x < 0) continue;
      const j = P.nb[bad * 4 + d];
      if (st.e[x] === E_OFF || s2.cell[j] === SHADED || s2.cell[j] === CLUE) continue;
      if (st.e[x] !== E_ON && onCount(P, st, j) >= 2) continue;       // already full before the box: not a way out anyway
      ways.push([x, j]);
    }
    const full = ways.filter(([x, j]) => s2.e[x] !== E_ON && onCount(P, s2, j) >= 2);
    if (ways.length === 2 && full.length) {
      for (const [x] of full) need.add(x);
      out.three = true; out.cells = full.map(([, j]) => j);
    }
  }
  out.edges = [...need].filter((x) => st.e[x] === E_UNKNOWN).sort((a, b) => a - b);
  return out;
}

/** DRAFT: the most segments a contradiction may need (see boxProof) for shadeShortChain: two lines you can see at once. */
export const SHORT_CHAIN = 2;

const SHORT_SEARCH = 8;                       // the most segments followLines draws (needed or not) before shadeShortChain gives up on a box
const GIVE_UP = 24;                           // the quick first look stops after this many

/**
 * A box makes some cell end up with three lines, and only a couple of lines are needed to get there (SHORT_CHAIN). The firings come
 * fewest lines first; the cell is a dot. A contradiction of another kind (a cell left stranded, the loop closing) is left to the
 * unlimited rules, shadeForcesLines and shadeClosesLoop, which are Hard.
 */
export function shadeShortChain(P, st) {
  const { N, ed, nb, cols } = P, out = [];
  const cell = Uint8Array.from(st.cell), e = Int8Array.from(st.e), onc = new Int8Array(N);
  for (let x = 0; x < P.numEdges; x++) if (e[x] === E_ON) { const a = x >> 1; onc[a]++; onc[(x & 1) ? a + cols : a + 1]++; }
  const queue = [], queued = new Uint8Array(N), setCells = [], setEdges = [];
  let forced = 0;
  const push = (c) => { if (c >= 0 && !queued[c]) { queued[c] = 1; queue.push(c); } };
  const around = (c) => { push(c); for (let d = 0; d < 4; d++) push(nb[c * 4 + d]); };
  const putCell = (c, v) => { if (cell[c] === UNKNOWN) { cell[c] = v; setCells.push(c); around(c); } };
  const putEdge = (x, v) => {
    if (e[x] !== E_UNKNOWN) return;
    e[x] = v; setEdges.push(x);
    const a = x >> 1, b = (x & 1) ? a + cols : a + 1;
    if (v === E_ON) { onc[a]++; onc[b]++; forced++; around(a); around(b); putCell(a, LOOP); putCell(b, LOOP); } else { push(a); push(b); }
  };
  const breaks = (box) => {
    cell[box] = SHADED; setCells.push(box); around(box);
    for (let head = 0; head < queue.length; head++) {
      const i = queue[head]; queued[i] = 0;
      const s = cell[i];
      if (s === CLUE) continue;
      if (s === SHADED) { for (let d = 0; d < 4; d++) { const x = ed[i * 4 + d]; if (x < 0) continue; putEdge(x, E_OFF); putCell(nb[i * 4 + d], LOOP); } continue; }
      const on = onc[i];
      if (on > 0 && s === UNKNOWN) putCell(i, LOOP);
      if (s !== LOOP && !on) continue;
      let ex = 0;
      for (let d = 0; d < 4; d++) { const x = ed[i * 4 + d]; if (x < 0) continue; const j = nb[i * 4 + d]; if (e[x] === E_OFF || cell[j] === SHADED || (e[x] !== E_ON && onc[j] >= 2)) continue; ex++; }
      if (on > 2 || ex < 2) return true;
      for (let d = 0; d < 4; d++) {
        const x = ed[i * 4 + d];
        if (x < 0 || e[x] !== E_UNKNOWN || cell[nb[i * 4 + d]] === SHADED) continue;
        if (on === 2) putEdge(x, E_OFF); else if (ex === 2 && onc[nb[i * 4 + d]] < 2) putEdge(x, E_ON);
      }
      if (forced > GIVE_UP) return false;
    }
    return false;
  };
  const undo = () => {
    for (const x of setEdges) { if (e[x] === E_ON) { const a = x >> 1; onc[a]--; onc[(x & 1) ? a + cols : a + 1]--; } e[x] = E_UNKNOWN; }
    for (const c of setCells) cell[c] = UNKNOWN;
    for (const c of queue) queued[c] = 0;
    setEdges.length = 0; setCells.length = 0; queue.length = 0; forced = 0;
  };
  for (let i = 0; i < N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    const hit = breaks(i); undo();
    if (!hit) continue;
    const probe = cloneState(st); probe.cell[i] = SHADED;
    if (followLines(P, probe, SHORT_SEARCH) < 0) continue;
    const pr = boxProof(P, st, i, SHORT_SEARCH);
    if (pr && pr.three && pr.edges.length <= SHORT_CHAIN) out.push(firing([setCell(i, LOOP)], { cell: i, stranded: pr.bad, forced: pr.edges.length }));
  }
  return out.sort((a, b) => a.info.forced - b.info.forced || a.info.cell - b.info.cell);
}

/**
 * Like shadeForcesLines, for a segment: imagine it missing (or drawn) next to a loop cell, add the lines that forces, and if
 * some cell ends up with three lines or too few ways out, the segment is there (or is not). A loop cell with three ways out
 * that cannot skip one of them without a contradiction must use it.
 */
function segmentForces(P, st, closes) {
  const out = [];
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_UNKNOWN || !validEdge(P, x)) continue;
    const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
    if (st.cell[a] === SHADED || st.cell[b] === SHADED) continue;
    if (st.cell[a] !== LOOP && st.cell[b] !== LOOP && !onCount(P, st, a) && !onCount(P, st, b)) continue; // next to the known loop only
    for (const v of [E_OFF, E_ON]) {
      const st2 = cloneState(st);
      st2.e[x] = v;
      const bad = followLines(P, st2);
      if (bad >= 0) {
        if (!!st2.closedEarly === closes) out.push(firing([setEdge(x, v === E_OFF ? E_ON : E_OFF)], { edge: x, assumed: v === E_OFF ? 'off' : 'on', stranded: bad, forced: st2.forced }));
        break;
      }
    }
  }
  return out;
}

export const segmentForcesLines = (P, st) => segmentForces(P, st, false);

export const segmentClosesLoop = (P, st) => segmentForces(P, st, true);

// ---- splits by size: the easy cases of the forced-lines and parity rules are Medium (see the table)

/** The most forced lines the Medium splits allowed: the score of shadeForcesLines charges extra past it. */
export const FEW_LINES = 3;

/** The lines a segment hypothesis needs to reach its contradiction (hypothesisProof), or Infinity. */
export function segmentNeeded(P, st, info) {
  const pr = hypothesisProof(P, st, [setEdge(info.edge, info.assumed === 'off' ? E_OFF : E_ON)]);
  return pr ? pr.edges.length : Infinity;
}

// ---- imagine a segment, and a clue runs out of room

/** Cells that changed between `st` and `probe` (a cell or one of its segments), and their neighbours: 1 in the returned array. */
function nearChanges(P, st, probe) {
  const near = new Uint8Array(P.N);
  for (let j = 0; j < P.N; j++) {
    let changed = probe.cell[j] !== st.cell[j];
    for (let d = 0; d < 4 && !changed; d++) { const x = P.ed[j * 4 + d]; if (x >= 0 && probe.e[x] !== st.e[x]) changed = true; }
    if (!changed) continue;
    near[j] = 1;
    for (let d = 0; d < 4; d++) { const m = P.nb[j * 4 + d]; if (m >= 0) near[m] = 1; }
  }
  return near;
}

/**
 * boxStarvesClueByPlacements for a segment: imagine it drawn (or ruled out) next to the known loop and follow the lines it forces. If the lines
 * themselves are fine (no three lines, no stranded cell, the loop not closed: that is segmentForcesLines) but some clue's line is then left
 * without room for the boxes it still needs (lineRoom), the segment is the other way. info: { edge, assumed, clue, need, room }.
 */
/**
 * Corner pinch (2x2 shared-corner squeeze): if a box at `i` leaves both orthogonal neighbours `a` and `b` (sharing opposite corner `corner`)
 * with only two remaining exits each, both would have to connect to `corner`. When `corner` already has a line leaving the 2x2, that would
 * give `corner` three lines — so `i` must be a dot. Symmetric and purely local (no chain-order ambiguity).
 */
export function cornerPinch(P, st) {
  const { rows, cols, N } = P;
  const out = [];
  const exitsWithout = (u, skip) => {
    let n = 0;
    for (let d = 0; d < 4; d++) {
      const x = P.ed[u * 4 + d];
      if (x < 0) continue;
      const j = P.nb[u * 4 + d];
      if (j === skip || st.e[x] === E_OFF || st.cell[j] === SHADED) continue;
      if (st.e[x] !== E_ON && onCount(P, st, j) >= 2) continue;
      n++;
    }
    return n;
  };
  for (let i = 0; i < N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    const r = (i / cols) | 0, c = i % cols;
    for (const [dr, dc] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
      const a = (r + dr) * cols + c;
      const b = r * cols + (c + dc);
      const corner = nr * cols + nc;
      if (st.cell[a] === CLUE || st.cell[a] === SHADED) continue;
      if (st.cell[b] === CLUE || st.cell[b] === SHADED) continue;
      if (st.cell[corner] === CLUE || st.cell[corner] === SHADED) continue;
      if (onCount(P, st, corner) !== 1 || onCount(P, st, a) >= 2 || onCount(P, st, b) >= 2) continue;
      const eac = 2 * Math.min(a, corner);           // a and corner share row nr
      const ebc = 2 * Math.min(b, corner) + 1;       // b and corner share col nc
      if (st.e[eac] !== E_UNKNOWN || st.e[ebc] !== E_UNKNOWN) continue;
      if (exitsWithout(a, i) === 2 && exitsWithout(b, i) === 2) {
        out.push(firing([setCell(i, LOOP)], { cell: i, a, b, corner, edges: [eac, ebc] }));
        break;
      }
    }
  }
  return out;
}

export function segmentStarvesClue(P, st) {
  const out = [];
  const clues = orthogonalClues(P);
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_UNKNOWN || !validEdge(P, x)) continue;
    const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
    if (st.cell[a] === SHADED || st.cell[b] === SHADED) continue;
    if (st.cell[a] !== LOOP && st.cell[b] !== LOOP && !onCount(P, st, a) && !onCount(P, st, b)) continue;    // next to the known loop only
    for (const v of [E_OFF, E_ON]) {
      const probe = cloneState(st); probe.e[x] = v;
      if (followLines(P, probe) >= 0) continue;                  // a contradiction of the lines alone: segmentForcesLines' business
      let hit = null;
      const near = nearChanges(P, st, probe);
      for (const k of clues) {
        if (!P.rays[k].some((j) => near[j])) continue;          // only the clues whose line the segment changed, or lies next to a change
        const { room, shaded } = lineRoom(P, probe, k), need = P.lo[k] - shaded;
        if (need > room) { hit = { clue: k, need, room }; break; }
      }
      if (hit) { out.push(firing([setEdge(x, v === E_OFF ? E_ON : E_OFF)], { edge: x, assumed: v === E_OFF ? 'off' : 'on', ...hit })); break; }
    }
  }
  return out;
}
