// Rules about whole areas of the board: parity, colour balance and chokepoints.
// Part of the human-style solver: the rule table and the solving loop are in ../rating.js.
import { UNKNOWN, SHADED, LOOP, CLUE, E_UNKNOWN, E_ON, E_OFF, cloneState } from '../logic.js';
import { oddOpenGroup, validEdge, firing, setCell, setEdge, components } from './position.js';
import { touchesShaded, regionPlacements } from './ranges.js';

/**
 * The loop crosses the border of any rectangle of cells an even number of times: every loop cell uses exactly two segments,
 * so the segments leaving the rectangle (counted once per crossing) pair up. When all but one crossing is settled, the last
 * one is forced. Checked for every small rectangle (up to 4x4), every rectangle anchored in a corner of the board, and every
 * full-width or full-height band; each is O(1) with prefix sums.
 */
export function crossingParity(P, st) {
  const { rows, cols } = P;
  const live = (a, b) => P.clueAt[a] < 0 && P.clueAt[b] < 0 && st.cell[a] !== SHADED && st.cell[b] !== SHADED;
  // prefix sums along each row of the down-edges, and along each column of the right-edges: [on, unknown]
  const dOn = new Int16Array(rows * (cols + 1)), dUn = new Int16Array(rows * (cols + 1));
  const rOn = new Int16Array(cols * (rows + 1)), rUn = new Int16Array(cols * (rows + 1));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      let on = 0, un = 0;
      if (r < rows - 1 && live(i, i + cols)) { const v = st.e[2 * i + 1]; if (v === E_ON) on = 1; else if (v === E_UNKNOWN) un = 1; }
      dOn[r * (cols + 1) + c + 1] = dOn[r * (cols + 1) + c] + on; dUn[r * (cols + 1) + c + 1] = dUn[r * (cols + 1) + c] + un;
      on = 0; un = 0;
      if (c < cols - 1 && live(i, i + 1)) { const v = st.e[2 * i]; if (v === E_ON) on = 1; else if (v === E_UNKNOWN) un = 1; }
      rOn[c * (rows + 1) + r + 1] = rOn[c * (rows + 1) + r] + on; rUn[c * (rows + 1) + r + 1] = rUn[c * (rows + 1) + r] + un;
    }
  }
  const found = new Map();
  const check = (r0, c0, r1, c1) => {
    let on = 0, un = 0;
    if (r0 > 0) { const b = (r0 - 1) * (cols + 1); on += dOn[b + c1 + 1] - dOn[b + c0]; un += dUn[b + c1 + 1] - dUn[b + c0]; }
    if (r1 < rows - 1) { const b = r1 * (cols + 1); on += dOn[b + c1 + 1] - dOn[b + c0]; un += dUn[b + c1 + 1] - dUn[b + c0]; }
    if (c0 > 0) { const b = (c0 - 1) * (rows + 1); on += rOn[b + r1 + 1] - rOn[b + r0]; un += rUn[b + r1 + 1] - rUn[b + r0]; }
    if (c1 < cols - 1) { const b = c1 * (rows + 1); on += rOn[b + r1 + 1] - rOn[b + r0]; un += rUn[b + r1 + 1] - rUn[b + r0]; }
    if (un !== 1) return;
    // find the one unknown crossing
    let x = -1;
    if (r0 > 0) for (let c = c0; c <= c1 && x < 0; c++) { const i = (r0 - 1) * cols + c; if (live(i, i + cols) && st.e[2 * i + 1] === E_UNKNOWN) x = 2 * i + 1; }
    if (x < 0 && r1 < rows - 1) for (let c = c0; c <= c1 && x < 0; c++) { const i = r1 * cols + c; if (live(i, i + cols) && st.e[2 * i + 1] === E_UNKNOWN) x = 2 * i + 1; }
    if (x < 0 && c0 > 0) for (let r = r0; r <= r1 && x < 0; r++) { const i = r * cols + c0 - 1; if (live(i, i + 1) && st.e[2 * i] === E_UNKNOWN) x = 2 * i; }
    if (x < 0 && c1 < cols - 1) for (let r = r0; r <= r1 && x < 0; r++) { const i = r * cols + c1; if (live(i, i + 1) && st.e[2 * i] === E_UNKNOWN) x = 2 * i; }
    if (x < 0 || found.has(x)) return;
    found.set(x, { edge: x, value: on % 2 ? E_ON : E_OFF, rect: [r0, c0, r1, c1], crossings: on });
  };
  for (let r0 = 0; r0 < rows; r0++) for (let c0 = 0; c0 < cols; c0++) {
    for (let h = 1; h <= 4 && r0 + h <= rows; h++) for (let w = 1; w <= 4 && c0 + w <= cols; w++) check(r0, c0, r0 + h - 1, c0 + w - 1);
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { // rectangles anchored in each corner
    check(0, 0, r, c); check(0, c, r, cols - 1); check(r, 0, rows - 1, c); check(r, c, rows - 1, cols - 1);
  }
  for (let a = 0; a < rows; a++) for (let b = a; b < rows; b++) check(a, 0, b, cols - 1); // bands
  for (let a = 0; a < cols; a++) for (let b = a; b < cols; b++) check(0, a, rows - 1, b);
  return [...found.values()].map((f) => firing([setEdge(f.edge, f.value)], f));
}

/**
 * Chessboard balance (regional puzzles; needs the whole board in mind). Colour the cells like a chessboard: the loop alternates colours, so it
 * visits as many light cells as dark ones, and the boxes (the only cells off the loop) must leave the colours level: light boxes minus
 * dark boxes = (light cells) - (dark cells). With the numbers it goes further: the boxes in numbered regions are known, and an unnumbered
 * region holds between what is already there and all its open cells, so the total number of boxes lies in a range, and with the difference
 * fixed that pins how many boxes sit on each colour. When that number is as low (or high) as it can be, every open cell of the colour is a
 * dot (or a box). Also exported as `colorBalanceFirings` so tools can ask about arrow puzzles (where clue cells are off the loop too, and
 * only the first, loop-only, form applies).
 */
function balanceState(P, st) {
  const { cols, N } = P;
  const kind = [{ cells: [], box: 0, total: 0 }, { cells: [], box: 0, total: 0 }];     // by colour: open cells, boxes so far, cells on the board
  for (let i = 0; i < N; i++) {
    if (st.cell[i] === CLUE) continue;
    const c = kind[(((i / cols) | 0) + (i % cols)) & 1];
    c.total++;
    if (st.cell[i] === SHADED) c.box++; else if (st.cell[i] === UNKNOWN) c.cells.push(i);
  }
  const D = kind[0].total - kind[1].total;                          // light boxes - dark boxes must equal this
  let tLo = 0, tHi = N;                                              // the total number of boxes, as far as the numbers say
  if (P.regional) {
    let numbered = 0, sure = 0, open = 0;
    const has = new Uint8Array(P.regionCells.length);
    P.clues.forEach((cl, k) => { if (!cl.region) return; has[P.regionOf[cl.r * cols + cl.c]] = 1; numbered += cl.n; });
    P.regionCells.forEach((cells, g) => { if (has[g]) return; for (const i of cells) { if (st.cell[i] === SHADED) sure++; else if (st.cell[i] === UNKNOWN) open++; } });
    tLo = numbered + sure; tHi = numbered + sure + open;
  }
  // dark boxes bb: light boxes = bb + D, total = 2 bb + D
  const lo = Math.max(kind[1].box, kind[0].box - D, Math.ceil((tLo - D) / 2));
  const hi = Math.min(kind[1].box + kind[1].cells.length, kind[0].box + kind[0].cells.length - D, Math.floor((tHi - D) / 2));
  return { light: kind[0], dark: kind[1], D, lo, hi };
}

/**
 * Per-region chessboard colour difference (regional puzzles): every region g contributes (light boxes - dark boxes) in
 * [mn, mx] over its valid box placements (numbered or unnumbered), and the sum across all regions must equal D = light - dark
 * cells on the board. When a region's placements are constrained by the remaining regions' bounds, some of its cells may be forced.
 */
function regionBalance(P, st) {
  const { cols, N } = P;
  const color = (i) => (((i / cols) | 0) + (i % cols)) & 1;         // 0 light, 1 dark
  let D = 0;
  for (let i = 0; i < N; i++) if (st.cell[i] !== CLUE) D += color(i) === 0 ? 1 : -1;
  const clueOf = new Map();
  P.clues.forEach((cl, k) => { if (cl.region) clueOf.set(P.regionOf[cl.r * cols + cl.c], k); });
  const info = [];
  let sumMin = 0, sumMax = 0;
  for (let g = 0; g < P.regionCells.length; g++) {
    const cells = P.regionCells[g], k = clueOf.get(g);
    let fixedDiff = 0;
    for (const i of cells) if (st.cell[i] === SHADED) fixedDiff += color(i) === 0 ? 1 : -1;
    // Unnumbered regions are always satisfiable on a bipartite chessboard: all light eligible cells form an
    // independent set (max = fixedDiff + lOpen), and all dark eligible cells form one (min = fixedDiff - dOpen).
    if (k === undefined) {
      let lOpen = 0, dOpen = 0;
      for (const i of cells) if (st.cell[i] === UNKNOWN && !touchesShaded(P, st, i)) { if (color(i) === 0) lOpen++; else dOpen++; }
      const mn = fixedDiff - dOpen, mx = fixedDiff + lOpen;
      sumMin += mn; sumMax += mx;
      info.push({ g, k, cells, fixedDiff, rs: null, diffs: null, mn, mx });
      continue;
    }
    const rs = regionPlacements(P, st, cells, P.lo[k], P.hi[k]);
    if (rs && rs.empty) return { broken: true, emptyRegion: g, emptyClue: k };
    if (!rs) {
      let lOpen = 0, dOpen = 0;
      for (const i of cells) if (st.cell[i] === UNKNOWN && !touchesShaded(P, st, i)) { if (color(i) === 0) lOpen++; else dOpen++; }
      const mn = fixedDiff - dOpen, mx = fixedDiff + lOpen;
      sumMin += mn; sumMax += mx;
      info.push({ g, k, cells, fixedDiff, rs: null, diffs: null, mn, mx });
      continue;
    }
    let mn = Infinity, mx = -Infinity;
    const diffs = rs.sols.map((s) => {
      let df = fixedDiff;
      for (let q = 0; q < rs.elig.length; q++) if (s & (1 << q)) df += color(rs.elig[q]) === 0 ? 1 : -1;
      if (df < mn) mn = df;
      if (df > mx) mx = df;
      return df;
    });
    sumMin += mn; sumMax += mx;
    info.push({ g, k, cells, fixedDiff, rs, diffs, mn, mx });
  }
  if (D < sumMin || D > sumMax) return { broken: true };
  return { broken: false, D, info, sumMin, sumMax };
}

/** Detailed chessboard-balance failure reason, or null if balance is still possible. */
export function balanceDetail(P, st) {
  const b = balanceState(P, st);
  if (b.lo > b.hi) return { kind: 'global' };
  if (P.regional) {
    const rb = regionBalance(P, st);
    if (rb.broken) {
      if (rb.emptyRegion !== undefined) return { kind: 'emptyRegion', region: rb.emptyRegion, clue: rb.emptyClue };
      return { kind: 'regionBalance', D: rb.D, sumMin: rb.sumMin, sumMax: rb.sumMax };
    }
  }
  return null;
}

/** The chessboard balance cannot be met (a regional puzzle): part of the contradiction check, so trial and error knows it too. */
export const balanceBroken = (P, st) => balanceDetail(P, st) !== null;

/** Global chessboard color balance (counts light vs. dark boxes across the whole board). */
export function globalColorBalance(P, st) {
  const { light, dark, D, lo, hi } = balanceState(P, st);
  if (lo > hi) return [];                                           // no way to balance: the contradiction check's business
  const sets = [];
  const force = (cells, value) => { for (const i of cells) sets.push(setCell(i, value)); };
  if (lo === hi) {
    if (hi === dark.box && dark.cells.length) force(dark.cells, LOOP);
    else if (hi === dark.box + dark.cells.length && dark.cells.length) force(dark.cells, SHADED);
    if (hi + D === light.box && light.cells.length) force(light.cells, LOOP);
    else if (hi + D === light.box + light.cells.length && light.cells.length) force(light.cells, SHADED);
  } else {                                                          // a range: only an end of it can still force a whole color
    if (hi === dark.box && dark.cells.length) force(dark.cells, LOOP);
    if (lo === dark.box + dark.cells.length && dark.cells.length) force(dark.cells, SHADED);
    if (hi + D === light.box && light.cells.length) force(light.cells, LOOP);
    if (lo + D === light.box + light.cells.length && light.cells.length) force(light.cells, SHADED);
  }
  return sets.length
    ? [firing(sets, { cells: sets.map((x) => x[1]), light: [light.box, light.box + light.cells.length], dark: [dark.box, dark.box + dark.cells.length], diff: D, range: [lo, hi] })]
    : [];
}

/** Per-region chessboard balance: constrains a region using the min/max (light - dark) range of all other regions.
 *  `activeRegions` counts only unconstrained regions (mn < mx), since fixed-diff regions are just a constant offset. */
export function regionBalanceFirings(P, st) {
  if (!P.regional) return [];
  const { light, dark, D, lo, hi } = balanceState(P, st);
  if (lo > hi) return [];
  const rb = regionBalance(P, st);
  if (rb.broken) return [];
  const activeRegions = rb.info.filter((y) => y.mn < y.mx).length;
  const color = (i) => (((i / P.cols) | 0) + (i % P.cols)) & 1;
  const out = [];
  for (const x of rb.info) {
    const reqMin = rb.D - (rb.sumMax - x.mx), reqMax = rb.D - (rb.sumMin - x.mn);
    if (reqMin <= x.mn && reqMax >= x.mx) continue;
    let rs = x.rs, diffs = x.diffs;
    if (!rs && x.k === undefined) {
      rs = regionPlacements(P, st, x.cells, 0, x.cells.length);
      if (rs && !rs.empty && rs.elig.length) {
        diffs = rs.sols.map((s) => {
          let df = x.fixedDiff;
          for (let q = 0; q < rs.elig.length; q++) if (s & (1 << q)) df += color(rs.elig[q]) === 0 ? 1 : -1;
          return df;
        });
      }
    }
    if (!rs || rs.empty || !rs.elig.length) continue;
    const valid = rs.sols.filter((_, idx) => diffs[idx] >= reqMin && diffs[idx] <= reqMax);
    if (!valid.length) continue;
    const rsets = [];
    for (let q = 0; q < rs.elig.length; q++) {
      const bit = 1 << q;
      let cnt = 0;
      for (const s of valid) if (s & bit) cnt++;
      if (cnt === valid.length) rsets.push(setCell(rs.elig[q], SHADED));
      else if (cnt === 0) rsets.push(setCell(rs.elig[q], LOOP));
    }
    if (rsets.length) out.push(firing(rsets, {
      cells: rsets.map((s) => s[1]),
      region: x.g, clue: x.k, req: [reqMin, reqMax], activeRegions,
      light: [light.box, light.box + light.cells.length], dark: [dark.box, dark.box + dark.cells.length], diff: D, range: [lo, hi],
    }));
  }
  return out;
}

export function colorBalanceFirings(P, st) {
  const g = globalColorBalance(P, st);
  return g.length ? g : regionBalanceFirings(P, st);
}

export const colorBalance = (P, st) => globalColorBalance(P, st);

/**
 * A move that cuts off a region with an odd number of open ends is impossible: imagine the cell shaded (or the segment
 * missing, or drawn) and look at the groups of cells that can still be joined; an odd group cannot be completed.
 */
export function parityForces(P, st) {
  const out = [];
  const st2 = cloneState(st);
  const savedEdges = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    st2.cell[i] = SHADED;
    savedEdges.length = 0;
    for (let d = 0; d < 4; d++) { const x = P.ed[i * 4 + d]; if (x >= 0 && st2.e[x] === E_UNKNOWN) { st2.e[x] = E_OFF; savedEdges.push(x); } }
    const g = oddOpenGroup(P, st2);
    st2.cell[i] = UNKNOWN;
    for (const x of savedEdges) st2.e[x] = E_UNKNOWN;
    if (g) out.push(firing([setCell(i, LOOP)], { cell: i, assumed: 'shaded', ends: g.ends, area: g.area, cells: g.cells }));
  }
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_UNKNOWN || !validEdge(P, x)) continue;
    const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
    if (st.cell[a] === SHADED || st.cell[b] === SHADED) continue;
    st2.e[x] = E_OFF;
    const gOff = oddOpenGroup(P, st2);
    if (gOff) { st2.e[x] = E_UNKNOWN; out.push(firing([setEdge(x, E_ON)], { edge: x, assumed: 'off', ends: gOff.ends, area: gOff.area, cells: gOff.cells })); continue; }
    const ca = st2.cell[a], cb = st2.cell[b];
    st2.e[x] = E_ON; st2.cell[a] = LOOP; st2.cell[b] = LOOP;
    const gOn = oddOpenGroup(P, st2);
    st2.e[x] = E_UNKNOWN; st2.cell[a] = ca; st2.cell[b] = cb;
    if (gOn) out.push(firing([setEdge(x, E_OFF)], { edge: x, assumed: 'on', ends: gOn.ends, area: gOn.area, cells: gOn.cells }));
  }
  // smallest areas first: the easiest to see
  return out.sort((p, q) => p.info.ends.length - q.info.ends.length || p.info.area - q.info.area);
}

/** parityForces when the area cut off is a small pocket: at most POCKET_ENDS open ends and POCKET_AREA cells. */
export const POCKET_ENDS = 3, POCKET_AREA = 9;

export const parityPocket = (P, st) => parityForces(P, st).filter((f) => f.info.ends.length <= POCKET_ENDS && f.info.area <= POCKET_AREA);

// ---- chokepoints (Josh's "two gates" idea, 2026-11-21)
//
// The loop is one cycle, so it passes through any cell once: it can never go into a part of the board through a single cell and come back
// out through the same cell. So if one cell is the only way between two parts of the board that both hold loop cells, the position is
// impossible (in graph terms: a cycle lies inside one block, and that cell is a cut vertex). The rules imagine a move (a segment ruled out,
// a box) and look for that. Like the other "imagine" rules they are split by size: chokepoint when the part cut off is small enough to see
// (at most CHOKE_AREA cells), chokepointArea otherwise.

/**
 * Is there a cut cell between loop cells, or are the loop cells not even connected? Returns null when the position is fine, else
 * { cut, part }: `cut` the cell that is the only way in (-1 when there is no way at all), `part` the cells of the smaller side (the cells that
 * can still be on the loop, other than the cut). Cells that can still be on the loop: not clues, not boxes; a step between two of them is
 * possible unless the segment is ruled out or one of them already has two segments (and this is not one of them).
 */
export function chokepointCheck(P, st) {
  const N = P.N, onc = new Int8Array(N);
  for (let x = 0; x < P.numEdges; x++) if (st.e[x] === E_ON) { const a = x >> 1; onc[a]++; onc[(x & 1) ? a + P.cols : a + 1]++; }
  const live = (i) => st.cell[i] !== CLUE && st.cell[i] !== SHADED;
  const isLoop = (i) => st.cell[i] === LOOP || onc[i] > 0;
  const step = (i, d) => {
    const x = P.ed[i * 4 + d], j = P.nb[i * 4 + d];
    if (x < 0 || j < 0 || !live(j) || st.e[x] === E_OFF) return -1;
    if (st.e[x] !== E_ON && (onc[i] >= 2 || onc[j] >= 2)) return -1;
    return j;
  };
  let total = 0, root = -1;
  for (let i = 0; i < N; i++) if (live(i) && isLoop(i)) { total++; if (root < 0) root = i; }
  if (total < 2) return null;
  // iterative DFS (Tarjan): discovery time, low link, loop cells in each subtree, and the order of discovery (a subtree is a run of it)
  const disc = new Int32Array(N).fill(-1), low = new Int32Array(N), sub = new Int32Array(N), size = new Int32Array(N), parent = new Int32Array(N).fill(-1), it = new Int8Array(N);
  const order = [];
  let t = 0;
  const visit = (j, par) => { parent[j] = par; disc[j] = low[j] = t++; sub[j] = isLoop(j) ? 1 : 0; size[j] = 1; order.push(j); };
  visit(root, -1);
  const stack = [root];
  let found = null, rootLoopKids = [];
  while (stack.length && !found) {
    const v = stack[stack.length - 1];
    if (it[v] < 4) {
      const j = step(v, it[v]++);
      if (j < 0) continue;
      if (disc[j] < 0) { visit(j, v); stack.push(j); } else if (j !== parent[v]) low[v] = Math.min(low[v], disc[j]);
      continue;
    }
    stack.pop();
    const u = parent[v];
    if (u < 0) continue;
    low[u] = Math.min(low[u], low[v]);
    if (low[v] >= disc[u] && sub[v] > 0) {                       // u is the only way into v's subtree, which holds loop cells
      if (u === root) rootLoopKids.push(v);
      else if (total - sub[v] - (isLoop(u) ? 1 : 0) > 0) found = { cut: u, inside: v };
    }
    sub[u] += sub[v]; size[u] += size[v];
  }
  const annotate = (cut, part) => {
    let samePath = null, trapEnds = [];
    if (cut >= 0) {
      const partEnds = part.filter((i) => onc[i] === 1);
      if (partEnds.length) {
        const { find } = components(P, st);
        if (onc[cut] === 1) {
          const rCut = find(cut);
          const mate = partEnds.find((i) => find(i) === rCut);
          if (mate !== undefined) { samePath = 'cutEnd'; trapEnds = [mate]; }
        }
        if (!samePath && partEnds.length >= 2) {
          const byRoot = new Map();
          for (const i of partEnds) {
            const r = find(i);
            if (byRoot.has(r)) { samePath = 'bothInPart'; trapEnds = [byRoot.get(r), i]; break; }
            byRoot.set(r, i);
          }
        }
        if (!samePath) trapEnds = partEnds;
      }
    }
    return { cut, part, samePath, trapEnds };
  };
  const subtree = (v) => order.slice(disc[v], disc[v] + size[v]);
  if (found) {
    const inside = subtree(found.inside);
    // the other side: everything the root can reach without the cut. (The DFS stopped when it found the cut, so `order` holds only part
    // of it: comparing against that picked a sliver of the root's side as the "smaller part".)
    const outside = [root], seen = new Set([root, found.cut]);
    for (let q = 0; q < outside.length; q++) for (let d = 0; d < 4; d++) { const j = step(outside[q], d); if (j >= 0 && !seen.has(j)) { seen.add(j); outside.push(j); } }
    return annotate(found.cut, inside.length <= outside.length ? inside : outside);
  }
  if (rootLoopKids.length >= 2) {                                 // the root itself is the cut: its smallest loop-holding branch
    const parts = rootLoopKids.map(subtree).sort((a, b) => a.length - b.length);
    return annotate(root, parts[0]);
  }
  if (sub[root] < total) {                                        // some loop cells cannot be reached at all: no way in
    const reached = new Set(order);
    let start = -1;
    for (let i = 0; i < N; i++) if (live(i) && isLoop(i) && !reached.has(i)) { start = i; break; }
    const other = [start], seen = new Set([start]);
    for (let h = 0; h < other.length; h++) { const v = other[h]; for (let d = 0; d < 4; d++) { const j = step(v, d); if (j >= 0 && !seen.has(j)) { seen.add(j); other.push(j); } } }
    return annotate(-1, other.length <= order.length ? other : order);
  }
  return null;
}

export const CHOKE_AREA = 12;

function chokepoints(P, st) {
  const out = [];
  const t = cloneState(st);
  const savedEdges = [];
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_UNKNOWN || !validEdge(P, x)) continue;
    const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
    if (st.cell[a] === SHADED || st.cell[b] === SHADED) continue;
    t.e[x] = E_OFF;
    const c = chokepointCheck(P, t);
    t.e[x] = E_UNKNOWN;
    if (c) out.push(firing([setEdge(x, E_ON)], { edge: x, assumed: 'off', cut: c.cut, part: c.part, area: c.part.length, samePath: c.samePath, trapEnds: c.trapEnds }));
  }
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    t.cell[i] = SHADED;
    savedEdges.length = 0;
    for (let d = 0; d < 4; d++) { const x = P.ed[i * 4 + d]; if (x >= 0 && t.e[x] === E_UNKNOWN) { t.e[x] = E_OFF; savedEdges.push(x); } }
    const c = chokepointCheck(P, t);
    t.cell[i] = UNKNOWN;
    for (const x of savedEdges) t.e[x] = E_UNKNOWN;
    if (c) out.push(firing([setCell(i, LOOP)], { cell: i, assumed: 'shaded', cut: c.cut, part: c.part, area: c.part.length, samePath: c.samePath, trapEnds: c.trapEnds }));
  }
  return out.sort((p, q) => p.info.area - q.info.area);
}

export const chokepoint = (P, st) => chokepoints(P, st).filter((f) => f.info.area <= CHOKE_AREA);

export const chokepointArea = (P, st) => chokepoints(P, st).filter((f) => f.info.area > CHOKE_AREA);
