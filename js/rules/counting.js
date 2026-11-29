// Rules about one clue's count and one cell's neighbours: bookkeeping, counting, boxes never touching, dead ends and forced exits.
// Part of the human-style solver: the rule table and the solving loop are in ../rating.js.
import { UNKNOWN, SHADED, LOOP, CLUE, E_UNKNOWN, E_ON, E_OFF } from '../logic.js';
import { exits, onCount, firing, setCell, setEdge } from './position.js';

// ------------------------------------------------------------ the rules (each returns every firing it finds)

export function bookkeepingShadedEdges(P, st) {
  const sets = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== SHADED) continue;
    for (let d = 0; d < 4; d++) { const x = P.ed[i * 4 + d]; if (x >= 0 && st.e[x] === E_UNKNOWN) sets.push(setEdge(x, E_OFF)); }
  }
  return sets.length ? [firing(sets, {})] : [];
}

export function bookkeepingEdgeEnds(P, st) {
  const sets = [];
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_ON) continue;
    { const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1; if (st.cell[a] === UNKNOWN) sets.push(setCell(a, LOOP)); if (st.cell[b] === UNKNOWN) sets.push(setCell(b, LOOP)); }
  }
  return sets.length ? [firing(sets, {})] : [];
}

export function bookkeepingFullCells(P, st) {
  const sets = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] === CLUE || st.cell[i] === SHADED || onCount(P, st, i) !== 2) continue;
    for (let d = 0; d < 4; d++) { const x = P.ed[i * 4 + d]; if (x >= 0 && st.e[x] === E_UNKNOWN) sets.push(setEdge(x, E_OFF)); }
  }
  return sets.length ? [firing(sets, {})] : [];
}

function clueCounts(P, st, k) {
  let s = 0; const unk = [];
  for (const i of P.rays[k]) { if (st.cell[i] === SHADED) s++; else if (st.cell[i] === UNKNOWN) unk.push(i); }
  return { s, unk };
}

export function clueDone(P, st) {
  const out = [];
  P.clues.forEach((cl, k) => {
    if (cl.n < 0) return;
    const { s, unk } = clueCounts(P, st, k);
    if (s === P.hi[k] && unk.length) out.push(firing(unk.map((i) => setCell(i, LOOP)), { clue: k, cells: unk }));
  });
  return out;
}

/** A "not n" clue with one open cell left: that cell may not make the count n. */
export function clueNot(P, st) {
  const out = [];
  P.clues.forEach((cl, k) => {
    if (P.ne[k] < 0) return;
    const { s, unk } = clueCounts(P, st, k);
    if (unk.length === 1 && (s === P.ne[k] || s + 1 === P.ne[k])) out.push(firing([setCell(unk[0], s === P.ne[k] ? SHADED : LOOP)], { clue: k, cells: unk, count: s }));
  });
  return out;
}

export function clueFull(P, st) {
  const out = [];
  P.clues.forEach((cl, k) => {
    if (cl.n < 0) return;
    const { s, unk } = clueCounts(P, st, k);
    if (unk.length && P.lo[k] - s === unk.length) out.push(firing(unk.map((i) => setCell(i, SHADED)), { clue: k, cells: unk }));
  });
  return out;
}

export function shadedNeighbor(P, st) {
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== SHADED) continue;
    const sets = [];
    for (let d = 0; d < 4; d++) { const j = P.nb[i * 4 + d]; if (j >= 0 && st.cell[j] === UNKNOWN) sets.push(setCell(j, LOOP)); }
    if (sets.length) out.push(firing(sets, { cell: i }));
  }
  return out;
}

export function deadEnd(P, st) {
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] === UNKNOWN && exits(P, st, i) < 2) out.push(firing([setCell(i, SHADED)], { cell: i }));
  }
  return out;
}

export function forcedExits(P, st) {
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== LOOP || exits(P, st, i) !== 2) continue;
    const sets = [];
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d];
      if (x < 0 || st.e[x] !== E_UNKNOWN || st.cell[P.nb[i * 4 + d]] === SHADED) continue;
      if (onCount(P, st, P.nb[i * 4 + d]) >= 2) continue; // a full neighbour is not one of the two ways out
      sets.push(setEdge(x, E_ON));
    }
    if (sets.length) out.push(firing(sets, { cell: i, on: onCount(P, st, i) }));
  }
  return out;
}

/**
 * The cell has a neighbour that, because of the board's edge and clue cells alone, has only two cells it could ever connect
 * to (a corner, two clues touching at a corner, a gap between two clues). That neighbour is shaded or uses both, so the
 * cell is loop either way. Noticed at a glance, unlike deadEndNeighbor, which depends on the marks.
 */
export function tightCell(P, st) {
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    for (let d = 0; d < 4; d++) {
      const n = P.nb[i * 4 + d];
      if (n < 0 || st.cell[n] === SHADED) continue;
      let deg = 0;
      for (let e = 0; e < 4; e++) if (P.nb[n * 4 + e] >= 0) deg++;
      if (deg === 2) { out.push(firing([setCell(i, LOOP)], { cell: i, neighbor: n })); break; }
    }
  }
  return out;
}

export function deadEndNeighbor(P, st) {
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    for (let d = 0; d < 4; d++) {
      const n = P.nb[i * 4 + d];
      if (n < 0 || st.cell[n] === SHADED) continue;
      if (exits(P, st, n, i) < 2) { out.push(firing([setCell(i, LOOP)], { cell: i, neighbor: n })); break; }
    }
  }
  return out;
}

/**
 * Imagine a box at a cell: boxes never touch, so its open neighbours would be dots. If that takes so many open cells out of a clue's
 * line that it could no longer reach its number (the boxes it has plus the open cells it has left are fewer than it needs), the cell
 * is a dot. Seen at a glance next to a clue: "a box here leaves the clue no room". With `withLines`, a neighbour of the box that is left
 * with exactly two ways out (a dot on the edge, a box on its other side) uses both, so the cells at the ends of those lines are dots too.
 */
function boxStarves(P, st, withLines) {
  const cluesAt = Array.from({ length: P.N }, () => []);         // the clues whose line (or region) holds each cell
  const have = new Int16Array(P.clues.length), open = new Int16Array(P.clues.length);
  P.clues.forEach((cl, k) => {
    if (cl.n < 0) return;
    for (const i of P.rays[k]) {
      cluesAt[i].push(k);
      if (st.cell[i] === SHADED) have[k]++; else if (st.cell[i] === UNKNOWN) open[k]++;
    }
  });
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    const touched = [i];                                         // the cell and the open neighbours that would turn into dots
    const forced = [];                                 // cells whose line is then forced (a dot left with exactly two ways out uses both), and the dots that force them
    const viaOf = new Map();
    for (let d = 0; d < 4; d++) {
      const j = P.nb[i * 4 + d];
      if (j < 0 || st.cell[j] === SHADED) continue;
      if (st.cell[j] === UNKNOWN) touched.push(j);
      const outs = [];                                           // j's ways out once i is a box
      for (let e = 0; e < 4; e++) {
        const x = P.ed[j * 4 + e], m = P.nb[j * 4 + e];
        if (x < 0 || m === i || st.e[x] === E_OFF || st.cell[m] === SHADED) continue;
        if (st.e[x] !== E_ON && onCount(P, st, m) >= 2) continue;
        outs.push(m);
      }
      if (withLines && outs.length === 2) for (const m of outs) if (st.cell[m] === UNKNOWN) { if (!viaOf.has(m)) { viaOf.set(m, []); forced.push(m); } viaOf.get(m).push(j); }
    }
    touched.push(...forced);
    const lost = new Map();                                      // clue -> how many of its open cells the box takes away
    for (const j of touched) for (const k of cluesAt[j]) lost.set(k, (lost.get(k) || 0) + 1);
    for (const [k, gone] of lost) {
      const boxes = have[k] + (cluesAt[i].includes(k) ? 1 : 0), room = open[k] - gone;
      if (boxes + room >= P.lo[k]) continue;
      const dots = touched.slice(1).filter((j) => cluesAt[j].includes(k)).sort((a, b) => a - b);
      const chain = dots.filter((j) => forced.includes(j));        // the dots that come from a neighbour's forced line, not from touching the box
      const through = [...new Set(chain.flatMap((j) => viaOf.get(j)))].sort((a, b) => a - b);
      out.push(firing([setCell(i, LOOP)], { cell: i, clue: k, dots, most: boxes + room, ...(chain.length ? { chain, through } : {}) }));
      break;
    }
  }
  return out;
}

/** Medium: a box's open neighbours are dots (boxes never touch), and that alone leaves a clue short of room. */
export const boxStarvesClue = (P, st) => boxStarves(P, st, false);

/**
 * Hard: the same, but the dots come further: a neighbour of the box left with exactly two ways out must use both, and the cells at the far
 * ends of those lines are dots too. Only the cells the plain rule (boxStarvesClue) misses; info.chain/through say how the lines lead there.
 */
export const boxStarvesClueByLines = (P, st) => {
  const plain = new Set(boxStarves(P, st, false).map((f) => f.info.cell));
  return boxStarves(P, st, true).filter((f) => !plain.has(f.info.cell));
};
