// Rules about where a line's, a region's or two facing clues' boxes can go.
// Part of the human-style solver: the rule table and the solving loop are in ../rating.js.
import { UNKNOWN, SHADED, LOOP, oppositeDir } from '../logic.js';
import { segmentCounts, exitsWith, firing, setCell } from './position.js';

// ---- ranges of cells with a known number of shaded cells

const cellOfClue = (P, cl) => cl.r * P.cols + cl.c;

/** Position of cell i along direction d (grows in the direction the arrow points). */
function posAlong(P, d, i) {
  const r = (i / P.cols) | 0, c = i % P.cols;
  return d === 0 ? -r : d === 1 ? c : d === 2 ? r : d === 3 ? -c : d === 4 || d === 5 ? c : -c;       // (a diagonal grows with its column)
}

const sameLine = (P, d, i, j) => {
  const ri = (i / P.cols) | 0, rj = (j / P.cols) | 0, ci = i % P.cols, cj = j % P.cols;
  return d === 1 || d === 3 ? ri === rj : d === 0 || d === 2 ? ci === cj : d === 4 || d === 6 ? ri + ci === rj + cj : ri - ci === rj - cj;   // (diagonals: up-right/down-left share r + c, the others r - c)
};

export const adjacent = (P, i, j) => (Math.abs(i - j) === 1 && ((i / P.cols) | 0) === ((j / P.cols) | 0)) || Math.abs(i - j) === P.cols;

export const touchesShaded = (P, st, i) => { for (let d = 0; d < 4; d++) { const j = P.nb[i * 4 + d]; if (j >= 0 && st.cell[j] === SHADED) return true; } return false; };

/** Fewest and most shaded cells a range of collinear cells can end up with, given what is known: [min, max]. */
export function rangeBounds(P, st, cells) {
  let mn = 0, extra = 0, run = 0, prev = -1;
  for (const i of cells) {
    if (st.cell[i] === SHADED) mn++;
    const ok = st.cell[i] === UNKNOWN && !touchesShaded(P, st, i);
    if (ok) run = run > 0 && adjacent(P, prev, i) ? run + 1 : (extra += Math.ceil(run / 2), 1);
    else { extra += Math.ceil(run / 2); run = 0; }
    prev = i;
  }
  extra += Math.ceil(run / 2);
  return [mn, mn + extra];
}

/**
 * Every way to put between kmin and kmax shaded cells in `cells` (a range of collinear cells, in order) with no two
 * touching: a cell that is shaded in all of them must be shaded, a cell shaded in none of them is loop.
 * Returns the sets (empty if nothing new, or if no placement exists: that is the contradiction check's business).
 */
export function rangeDeduce(P, st, cells, kmin, kmax) {
  if (!cells.length) return [];
  let s = 0;
  const elig = [];
  for (const i of cells) {
    if (st.cell[i] === SHADED) s++;
    else if (st.cell[i] === UNKNOWN && !touchesShaded(P, st, i)) elig.push(i);
  }
  const n = elig.length;
  const lo = Math.max(0, kmin - s), hi = Math.min(kmax - s, n);
  if (kmax - s < 0 || lo > hi) return [];
  // Count placements instead of listing them (a 35-cell line has millions): f[p][c][t] = ways to choose c of the first
  // p cells with t = "cell p-1 is chosen"; g[p][c][t] = ways to choose c of the cells from p on, given t for cell p-1.
  const K = hi + 1;
  const idx = (p, c, t) => (p * K + c) * 2 + t;
  const touch = (p) => p > 0 && adjacent(P, elig[p - 1], elig[p]); // can cell p be chosen after a chosen p-1? (no, if they touch)
  // A float counts exactly up to 2^53, and n cells have at most 2^n placements: a longer line (only a loaded file has one; our books
  // stop at 36 cells) counts in BigInt, or a rounded count could make a cell look shaded in every placement when it is not.
  const big = n > 53, ZERO = big ? 0n : 0, ONE = big ? 1n : 1;
  const counts = (len) => (big ? new Array(len).fill(0n) : new Float64Array(len));
  const f = counts((n + 1) * K * 2), g = counts((n + 1) * K * 2);
  f[idx(0, 0, 0)] = ONE;
  for (let p = 0; p < n; p++) {
    for (let c = 0; c < K; c++) for (let t = 0; t < 2; t++) {
      const v = f[idx(p, c, t)];
      if (!v) continue;
      f[idx(p + 1, c, 0)] += v;
      if (c + 1 < K && !(t && touch(p))) f[idx(p + 1, c + 1, 1)] += v;
    }
  }
  g[idx(n, 0, 0)] = ONE; g[idx(n, 0, 1)] = ONE;
  for (let p = n - 1; p >= 0; p--) {
    for (let t = 0; t < 2; t++) for (let c = 0; c < K; c++) {
      let v = g[idx(p + 1, c, 0)];
      if (c >= 1 && !(t && touch(p))) v += g[idx(p + 1, c - 1, 1)];
      g[idx(p, c, t)] = v;
    }
  }
  let total = ZERO;
  for (let c = lo; c <= hi; c++) total += f[idx(n, c, 0)] + f[idx(n, c, 1)];
  if (!total) return [];
  const sets = [];
  for (let p = 0; p < n; p++) {
    let with_ = ZERO;
    for (let t = 0; t < 2; t++) {
      if (t && touch(p)) continue;
      for (let c1 = 0; c1 < K; c1++) {
        const v = f[idx(p, c1, t)];
        if (!v) continue;
        for (let c2 = 0; c1 + 1 + c2 <= hi; c2++) {
          if (c1 + 1 + c2 < lo) continue;
          with_ += v * g[idx(p + 1, c2, 1)];
        }
      }
    }
    if (with_ === total) sets.push(setCell(elig[p], SHADED));
    else if (with_ === ZERO) sets.push(setCell(elig[p], LOOP));
  }
  return sets;
}

/**
 * rangeDeduce for any set of cells (a region of a regional puzzle), where the cells touch in two dimensions instead of in a line:
 * every way to put between kmin and kmax shaded cells in `cells`, no two touching, and what is the same in all of them. The cells that
 * can still be shaded split into groups that touch each other; each group's independent sets are listed (regions are small) and counted
 * by size, and the groups are combined by size. Gives up (returns nothing) on a group too big to list.
 */
const REGION_CAP = 400000;

export function regionDeduce(P, st, cells, kmin, kmax) {
  let s = 0;
  const elig = [];
  for (const i of cells) {
    if (st.cell[i] === SHADED) s++;
    else if (st.cell[i] === UNKNOWN && !touchesShaded(P, st, i)) elig.push(i);
  }
  const lo = Math.max(0, kmin - s), hi = Math.min(kmax - s, elig.length);
  if (kmax - s < 0 || lo > hi || !elig.length) return [];
  // groups of eligible cells that touch each other
  const at = new Map(elig.map((i, q) => [i, q]));
  const groupOf = new Int32Array(elig.length).fill(-1);
  const groups = [];
  for (let q0 = 0; q0 < elig.length; q0++) {
    if (groupOf[q0] >= 0) continue;
    const g = groups.length, members = [q0];
    groupOf[q0] = g;
    for (let h = 0; h < members.length; h++) {
      for (let d = 0; d < 4; d++) {
        const j = P.nb[elig[members[h]] * 4 + d];
        const q = j >= 0 ? at.get(j) : undefined;
        if (q !== undefined && groupOf[q] < 0) { groupOf[q] = g; members.push(q); }
      }
    }
    if (members.length > 30) return [];
    groups.push(members);
  }
  let nodes = 0;
  const sizes = [], withCell = [];                         // per group: placements by size, and per cell the placements it is in by size
  for (const members of groups) {
    const m = members.length;
    const local = new Map(members.map((q, x) => [elig[q], x]));
    const nbMask = members.map((q) => { let mask = 0; for (let d = 0; d < 4; d++) { const x = local.get(P.nb[elig[q] * 4 + d]); if (x !== undefined) mask |= 1 << x; } return mask; });
    const cnt = new Float64Array(m + 1), wc = Array.from({ length: m }, () => new Float64Array(m + 1));
    let over = false;
    const rec = (x, chosen, size) => {
      if (over) return;
      if (x === m) {
        if (++nodes > REGION_CAP) { over = true; return; }
        cnt[size]++;
        for (let b = 0; b < m; b++) if (chosen & (1 << b)) wc[b][size]++;
        return;
      }
      rec(x + 1, chosen, size);
      if (!(nbMask[x] & chosen)) rec(x + 1, chosen | (1 << x), size + 1);
    };
    rec(0, 0, 0);
    if (over) return [];
    sizes.push(cnt); withCell.push(wc);
  }
  const times = (a, b) => { const out = new Float64Array(a.length + b.length - 1); for (let x = 0; x < a.length; x++) if (a[x]) for (let y = 0; y < b.length; y++) out[x + y] += a[x] * b[y]; return out; };
  const product = (skip) => { let acc = Float64Array.of(1); sizes.forEach((c, g) => { if (g !== skip) acc = times(acc, c); }); return acc; };
  const validSum = (poly, shift) => { let t = 0; for (let c = lo; c <= hi; c++) { const k = c - shift; if (k >= 0 && k < poly.length) t += poly[k]; } return t; };
  const total = validSum(product(-1), 0);
  if (!total) return [];
  const sets = [];
  groups.forEach((members, g) => {
    const others = product(g);
    members.forEach((q, x) => {
      let w = 0;
      for (let size = 1; size < withCell[g][x].length; size++) if (withCell[g][x][size]) w += withCell[g][x][size] * validSum(others, size);
      if (w === total) sets.push(setCell(elig[q], SHADED));
      else if (w === 0) sets.push(setCell(elig[q], LOOP));
    });
  });
  return sets;
}

/**
 * The special case of cluePlacements a person sees at a glance: a clue that still needs r >= 2 boxes whose open cells (not touching a box,
 * not a dot or a clue) form runs that can hold exactly r boxes between them, every run an odd length 2m-1 (it holds m boxes only on its
 * every other cell). Boxes cannot touch, so each run's boxes sit on its 1st, 3rd, ... cell and the cells between them are dots. With one run
 * this is a k-arrow with just enough room (Nikoli's setters love them); with several, the dots and clues between the runs fix the room.
 */
export function clueTight(P, st) {
  const out = [];
  P.clues.forEach((cl, k) => {
    if (P.lo[k] < 2 || cl.region) return;                 // (also skips voids; a region is not a line, so it has no runs)
    let boxes = 0, run = [];
    const runs = [];
    for (const i of P.rays[k]) {
      if (st.cell[i] === SHADED) boxes++;
      if (st.cell[i] === UNKNOWN && !touchesShaded(P, st, i)) {
        if (run.length && !adjacent(P, run[run.length - 1], i)) { runs.push(run); run = []; }   // rays skip other clue cells: a gap
        run.push(i);
      } else { if (run.length) runs.push(run); run = []; }
    }
    if (run.length) runs.push(run);
    const need = P.lo[k] - boxes;
    if (need < 2 || !runs.length || runs.some((r) => r.length % 2 === 0)) return;
    if (runs.reduce((a, r) => a + (r.length + 1) / 2, 0) !== need) return;
    out.push(firing(runs.flatMap((r) => r.map((i, q) => (q % 2 === 0 ? setCell(i, SHADED) : setCell(i, LOOP)))), { clue: k, cells: runs.flat(), need, runs: runs.length }));
  });
  return out;
}

/** Every way to place the clue's shaded cells without two touching includes (or excludes) a cell. */
export function cluePlacements(P, st) {
  const out = [];
  P.clues.forEach((cl, k) => {
    if (cl.n < 0) return;
    if (P.lo[k] === 0 && P.hi[k] >= P.rays[k].length) return;       // "not n" says nothing about where
    const sets = (cl.region ? regionDeduce : rangeDeduce)(P, st, P.rays[k], P.lo[k], P.hi[k]);
    if (sets.length) out.push(firing(sets, { clue: k, cells: P.rays[k] }));
  });
  return out;
}

/**
 * cluePlacements that also throws out the placements a person sees fail at a glance: one that boxes in a neighbour so it is left with
 * fewer than two ways out (for example a 2-arrow down the right edge with room in rows 12, 14 and 20: boxes in rows 12 and 14 would
 * leave the edge cell in row 13 with just one way out, so one box must go in row 20). Boxes in the placements are tried against the
 * dots they create: the neighbours of every box must keep two exits. Gives up on a line with too many placements to look through.
 */
const PLACEMENT_CAP = 3000;

export function placementDeadEnd(P, st) {
  const out = [];
  const onc = segmentCounts(P, st);                         // the boxes tried below are only cells: the segments stay as they are
  // A placement is rejected when some neighbour of one of its boxes is left with fewer than two exits. That is kept up to date as boxes
  // are put down and taken back (adjCnt: how many chosen boxes touch a cell; viol: it is such a neighbour and has too few exits; bad: how
  // many cells violate), so a leaf of the search is judged in constant time instead of re-checking every box (the search itself, the leaves
  // it visits and the node cap are exactly as before). The boxes are marked on `st` while the search is below them.
  const adjCnt = new Int8Array(P.N), viol = new Uint8Array(P.N);
  let bad = 0;
  const refresh = (u) => {
    const v = adjCnt[u] > 0 && st.cell[u] !== SHADED && exitsWith(P, st, u, onc) < 2 ? 1 : 0;
    if (v !== viol[u]) { bad += v - viol[u]; viol[u] = v; }
  };
  const mark = (i, on) => {
    st.cell[i] = on ? SHADED : UNKNOWN;
    for (let d = 0; d < 4; d++) { const j = P.nb[i * 4 + d]; if (j >= 0) adjCnt[j] += on ? 1 : -1; }
    refresh(i);
    for (let d = 0; d < 4; d++) { const j = P.nb[i * 4 + d]; if (j >= 0) refresh(j); }
  };
  P.clues.forEach((cl, k) => {
    if (cl.n < 0) return;
    const ray = P.rays[k];
    let have = 0;
    const elig = [];
    for (const i of ray) {
      if (st.cell[i] === SHADED) have++;
      else if (st.cell[i] === UNKNOWN && !touchesShaded(P, st, i)) elig.push(i);
    }
    const need = cl.n - have;
    if (need < 1 || elig.length < need) return;
    const chosen = [];
    const hits = new Map(elig.map((i) => [i, 0]));          // in how many surviving placements each cell is a box
    let total = 0, nodes = 0, gaveUp = false;
    const go = (from) => {
      if (gaveUp) return;
      if (chosen.length === need) {
        if (bad === 0) { total++; for (const i of chosen) hits.set(i, hits.get(i) + 1); }
        return;
      }
      if (++nodes > PLACEMENT_CAP) { gaveUp = true; return; }
      for (let q = from; q < elig.length; q++) {
        if (elig.length - q < need - chosen.length) break;
        if (chosen.length && (cl.region ? touchesShaded(P, st, elig[q]) : adjacent(P, chosen[chosen.length - 1], elig[q]))) continue;   // (the chosen boxes are marked on st)
        chosen.push(elig[q]); mark(elig[q], true);
        go(q + 1);
        mark(elig[q], false); chosen.pop();
      }
    };
    go(0);
    if (gaveUp || !total) return;                          // no placement left is the contradiction check's business
    const sets = [];
    for (const i of elig) { const h = hits.get(i); if (h === total) sets.push(setCell(i, SHADED)); else if (h === 0) sets.push(setCell(i, LOOP)); }
    if (sets.length) out.push(firing(sets, { clue: k, cells: ray }));
  });
  return out;
}

/**
 * Two clues in one line pointing the same way: the second one's cells are part of the first one's line, so the cells
 * between them hold exactly (first number - second number) shaded cells.
 */
function sameDirection(P, st, one) {
  const out = [];
  for (const { a, b, count, between } of arrowPairs(P).same) {
    if ((between.length === 1) !== one) continue;
    const sets = rangeDeduce(P, st, between, count, count);
    if (sets.length) out.push(firing(sets, { clue: a, other: b, count, cells: between }));
  }
  return out;
}

/**
 * The pairs of arrows the two line rules below look at. They depend only on the puzzle, so they are worked out once and remembered on it
 * (the rules run on every step of every rating, and used to redo this for every pair of clues each time: 15% of rating a 20x36 board).
 *   same: B is further along A's line and points the same way (A's number is at least B's); between = A's cells before B
 *   face: B is further along A's line and points back at A; M between them, R beyond B in A's line, L beyond A in B's line
 * Both lists keep the order the nested loops over the clues used to produce.
 */
function arrowPairs(P) {
  if (P._arrowPairs) return P._arrowPairs;
  const same = [], face = [];
  P.clues.forEach((A, a) => {
    P.clues.forEach((B, b) => {
      if (a === b || A.n < 0 || B.n < 0 || A.region || B.region) return;
      const sameWay = A.d === B.d, facing = B.d === oppositeDir(A.d);
      if (!sameWay && !facing) return;
      const ia = cellOfClue(P, A), ib = cellOfClue(P, B);
      if (!sameLine(P, A.d, ia, ib) || posAlong(P, A.d, ib) <= posAlong(P, A.d, ia)) return;
      if (sameWay) {
        const count = A.n - B.n;
        if (count < 0) return;
        same.push({ a, b, count, between: P.rays[a].filter((i) => posAlong(P, A.d, i) < posAlong(P, A.d, ib)) });
      } else {
        const pa = posAlong(P, A.d, ia), pb = posAlong(P, A.d, ib);
        face.push({ a, b, A, B,
          M: P.rays[a].filter((i) => posAlong(P, A.d, i) < pb),
          R: P.rays[a].filter((i) => posAlong(P, A.d, i) > pb),
          L: P.rays[b].filter((i) => posAlong(P, A.d, i) < pa) });
      }
    });
  });
  return (P._arrowPairs = { same, face });
}

export const rangeSameOne = (P, st) => sameDirection(P, st, true);     // a single cell between them: box or dot by the difference of the numbers

export const rangeSame = (P, st) => sameDirection(P, st, false);

/**
 * Two clues in one line pointing at each other split the line into three parts: M, the cells between them (seen by both),
 * R, the cells beyond the second (seen only by the first) and L, the cells beyond the first (seen only by the second).
 * first = M + R and second = M + L. How many shaded cells each part can hold (rangeBounds) pins down the other two.
 *   rangeFacingKnown   some part already holds an exact number (filled in, or no room for more): the other two follow
 *   rangeFacing        no part is exact, only the room each has: the bounds still pin the counts
 * Each firing goes to exactly one of the two rules.
 */
function facing(P, st, known) {
  const out = [];
  for (const { a, b, A, B, M, R, L } of arrowPairs(P).face) {
    const [mnM, mxM] = rangeBounds(P, st, M), [mnR, mxR] = rangeBounds(P, st, R), [mnL, mxL] = rangeBounds(P, st, L);
    const lo = Math.max(mnM, A.n - mxR, B.n - mxL), hi = Math.min(mxM, A.n - mnR, B.n - mnL);
    if (lo > hi) continue;
    const exact = ['R', 'L', 'M'].find((k) => ({ M: mnM === mxM, R: mnR === mxR, L: mnL === mxL })[k]);
    const isKnown = exact !== undefined && lo === hi;
    if (isKnown !== known) continue;
    const sets = [
      ...rangeDeduce(P, st, M, lo, hi),
      ...rangeDeduce(P, st, R, A.n - hi, A.n - lo),
      ...rangeDeduce(P, st, L, B.n - hi, B.n - lo),
    ];
    if (!sets.length) continue;
    const info = { clue: a, other: b, between: [lo, hi], cells: [...M, ...R, ...L], bounds: { M: [mnM, mxM], R: [mnR, mxR], L: [mnL, mxL] } };
    if (isKnown) { info.known = exact; info.counts = { M: lo, R: A.n - lo, L: B.n - lo }; }
    out.push(firing(sets, info));
  }
  return out;
}

export const rangeFacingKnown = (P, st) => facing(P, st, true);

export const rangeFacing = (P, st) => facing(P, st, false);

/**
 * Two neighbouring numbered regions at once (regional puzzles). Boxes cannot touch, so a box on one side of a border rules out boxes on the
 * other, and a region's own placements may look fine alone while the pair has fewer ways: list every way to put the two numbers of boxes
 * in the two regions' open cells, none touching, and a cell that is a box in all of them (or in none) is decided. Pairs whose open cells
 * are too many to list are skipped.
 */
const PAIR_CAP = 200000, PAIR_CELLS = 26;

export function regionPairs(P, st) {
  if (!P.regional) return [];
  const out = [];
  const clueOf = new Map(P.clues.map((cl, k) => [P.regionOf[cl.r * P.cols + cl.c], k]));
  const pairs = new Set();
  for (let i = 0; i < P.N; i++) {
    const a = P.regionOf[i];
    if (!clueOf.has(a)) continue;
    for (const j of [i + 1, i + P.cols]) {
      if (j >= P.N || (j === i + 1 && j % P.cols === 0)) continue;
      const b = P.regionOf[j];
      if (a !== b && clueOf.has(b)) pairs.add(a < b ? `${a},${b}` : `${b},${a}`);
    }
  }
  for (const key of pairs) {
    const [a, b] = key.split(',').map(Number);
    const need = [P.clues[clueOf.get(a)].n, P.clues[clueOf.get(b)].n], have = [0, 0];
    const elig = [], reg = [];
    [a, b].forEach((g, q) => {
      for (const i of P.regionCells[g]) {
        if (st.cell[i] === SHADED) have[q]++;
        else if (st.cell[i] === UNKNOWN && !touchesShaded(P, st, i)) { elig.push(i); reg.push(q); }
      }
    });
    const want = [need[0] - have[0], need[1] - have[1]];
    if (want[0] < 0 || want[1] < 0 || elig.length > PAIR_CELLS || want[0] + want[1] === 0 && !elig.length) continue;
    if (want[0] > elig.filter((_, q) => reg[q] === 0).length || want[1] > elig.filter((_, q) => reg[q] === 1).length) continue;
    const m = elig.length, at = new Map(elig.map((i, q) => [i, q]));
    const nbMask = elig.map((i) => { let mask = 0; for (let d = 0; d < 4; d++) { const q = at.get(P.nb[i * 4 + d]); if (q !== undefined) mask |= 1 << q; } return mask; });
    const hits = new Float64Array(m); let total = 0, nodes = 0, over = false;
    const rec = (x, chosen, c0, c1) => {
      if (over) return;
      if (c0 > want[0] || c1 > want[1]) return;
      if (x === m) {
        if (c0 !== want[0] || c1 !== want[1]) return;
        if (++nodes > PAIR_CAP) { over = true; return; }
        total++; for (let q = 0; q < m; q++) if (chosen & (1 << q)) hits[q]++;
        return;
      }
      if (++nodes > PAIR_CAP) { over = true; return; }
      rec(x + 1, chosen, c0, c1);
      if (!(nbMask[x] & chosen)) rec(x + 1, chosen | (1 << x), c0 + (reg[x] === 0 ? 1 : 0), c1 + (reg[x] === 1 ? 1 : 0));
    };
    rec(0, 0, 0, 0);
    if (over || !total) continue;
    const sets = [];
    for (let q = 0; q < m; q++) { if (hits[q] === total) sets.push(setCell(elig[q], SHADED)); else if (hits[q] === 0) sets.push(setCell(elig[q], LOOP)); }
    if (sets.length) out.push(firing(sets, { clue: clueOf.get(a), other: clueOf.get(b), cells: elig }));
  }
  return out;
}
