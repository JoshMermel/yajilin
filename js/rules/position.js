// What the rules ask about a position (ways out, paths, open ends), and how a rule says what it found.
// Part of the human-style solver: the rule table and the solving loop are in ../rating.js.
import { SHADED, CLUE, E_UNKNOWN, E_ON, E_OFF } from '../logic.js';

// ------------------------------------------------------------ helpers

/** Number of exits of cell i: neighbours it could connect to (not off, not shaded). `ignore` is treated as shaded. */
export function exits(P, st, i, ignore = -1) {
  let n = 0;
  for (let d = 0; d < 4; d++) {
    const x = P.ed[i * 4 + d];
    if (x < 0) continue;
    const j = P.nb[i * 4 + d];
    if (j === ignore || st.e[x] === E_OFF || st.cell[j] === SHADED) continue;
    if (st.e[x] !== E_ON && onCount(P, st, j) >= 2) continue; // a full cell takes no more segments
    n++;
  }
  return n;
}

/** Segments on at every cell, as an array (for the rules that ask about many cells while the segments stay as they are). */
export function segmentCounts(P, st) {
  const onc = new Int8Array(P.N);
  for (let x = 0; x < P.numEdges; x++) if (st.e[x] === E_ON) { const a = x >> 1; onc[a]++; onc[(x & 1) ? a + P.cols : a + 1]++; }
  return onc;
}

/** exits() with the segment counts handed in (`onc` from segmentCounts: valid while no segment is added or removed). */
export function exitsWith(P, st, i, onc) {
  let n = 0;
  for (let d = 0; d < 4; d++) {
    const x = P.ed[i * 4 + d];
    if (x < 0) continue;
    const j = P.nb[i * 4 + d];
    if (st.e[x] === E_OFF || st.cell[j] === SHADED) continue;
    if (st.e[x] !== E_ON && onc[j] >= 2) continue;          // a full cell takes no more segments
    n++;
  }
  return n;
}

export function onCount(P, st, i) {
  let n = 0;
  for (let d = 0; d < 4; d++) { const x = P.ed[i * 4 + d]; if (x >= 0 && st.e[x] === E_ON) n++; }
  return n;
}

/** Union-find over segments that are on. Returns { find, hasCycle, cycleRoot }. */
export function components(P, st) {
  const parent = new Int16Array(P.N);
  for (let i = 0; i < P.N; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  let cycleRoot = -1;
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_ON) continue;
    const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
    const ra = find(a), rb = find(b);
    if (ra === rb) cycleRoot = ra; else parent[ra] = rb;
  }
  return { find, cycleRoot: cycleRoot >= 0 ? find(cycleRoot) : -1 };
}

/** Apply [['c'|'e', index, value], ...]. Returns false if one disagrees with what is already known. */
export function applySets(st, sets) {
  for (const [kind, idx, v] of sets) {
    const arr = kind === 'c' ? st.cell : st.e;
    if (arr[idx] === v) continue;
    if (arr[idx] !== 0) return false;
    arr[idx] = v;
  }
  return true;
}

/**
 * Parity of open ends. A cell "needs" segments if it is not a clue or shaded and has fewer than two. Join two needy cells
 * that an undecided segment could connect; every segment still to be drawn adds one end to each of two cells in the same
 * group, so each group must hold an even number of open ends (cells with one segment that still need their second).
 * Returns the open ends of the smallest group with an odd number, or null if every group is even.
 */
export function openEndGroups(P, st) {
  const { N } = P;
  const needy = new Uint8Array(N);
  const ends = [];
  for (let i = 0; i < N; i++) {
    if (st.cell[i] === CLUE || st.cell[i] === SHADED) continue;
    const on = onCount(P, st, i);
    if (on < 2) needy[i] = 1;
    if (on === 1) ends.push(i);
  }
  if (!ends.length) return null;
  const parent = new Int32Array(N);
  for (let i = 0; i < N; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_UNKNOWN || !validEdge(P, x)) continue;
    const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
    if (needy[a] && needy[b]) { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; }
  }
  return { find, ends, needy };
}

export function oddOpenEnds(P, st) {
  const g = openEndGroups(P, st);
  if (!g) return null;
  const { find, ends } = g;
  const count = new Map();
  for (const i of ends) { const r = find(i); count.set(r, (count.get(r) || 0) + 1); }
  // Odd groups come in pairs (the total number of open ends is always even). Report the smallest: the enclosed region.
  let best = null;
  for (const [r, c] of count) if (c % 2 && (!best || c < best[1])) best = [r, c];
  return best ? ends.filter((i) => find(i) === best[0]) : null;
}

/** oddOpenEnds with the size of the area: { ends, area } (area = the cells of that group, the cells that still need lines), or null. */
export function oddOpenGroup(P, st) {
  const g = openEndGroups(P, st);
  if (!g) return null;
  const { find, ends, needy } = g;
  const count = new Map();
  for (const i of ends) { const r = find(i); count.set(r, (count.get(r) || 0) + 1); }
  let best = null;
  for (const [r, c] of count) if (c % 2 && (!best || c < best[1])) best = [r, c];
  if (!best) return null;
  let area = 0; const cells = [];
  for (let i = 0; i < P.N; i++) if (needy[i] && find(i) === best[0]) { area++; cells.push(i); }
  return { ends: ends.filter((i) => find(i) === best[0]), area, cells };
}

/** Does edge index x join two real, non-clue cells? (Edge indexes also cover off-board "edges" past the last column/row.) */
export function validEdge(P, x) {
  const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
  if (b >= P.N || (!(x & 1) && b % P.cols === 0)) return false;
  return P.clueAt[a] < 0 && P.clueAt[b] < 0;
}

export const firing = (sets, info) => ({ sets, info });

export const setCell = (i, v) => ['c', i, v];

export const setEdge = (x, v) => ['e', x, v];
