// Rules about where a line's, a region's or two facing clues' boxes can go.
// Part of the human-style solver: the rule table and the solving loop are in ../rating.js.
import { UNKNOWN, SHADED, LOOP, E_UNKNOWN, E_ON, E_OFF, oppositeDir } from '../logic.js';
import { segmentCounts, exitsWith, firing, setCell, setEdge } from './position.js';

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

export const touchesShaded = (P, st, i) => { const K = P.K; for (let d = 0; d < K; d++) { const j = P.nb[i * K + d]; if (j >= 0 && st.cell[j] === SHADED) return true; } return false; };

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
    const K = P.K;
    for (let h = 0; h < members.length; h++) {
      for (let d = 0; d < K; d++) {
        const j = P.nb[elig[members[h]] * K + d];
        const q = j >= 0 ? at.get(j) : undefined;
        if (q !== undefined && groupOf[q] < 0) { groupOf[q] = g; members.push(q); }
      }
    }
    if (members.length > 30) return [];
    groups.push(members);
  }
  const big = elig.length >= 53, ZERO = big ? 0n : 0, ONE = big ? 1n : 1;
  const counts = (len) => (big ? new Array(len).fill(0n) : new Float64Array(len));
  let nodes = 0;
  const sizes = [], withCell = [];                         // per group: placements by size, and per cell the placements it is in by size
  for (const members of groups) {
    const m = members.length;
    const local = new Map(members.map((q, x) => [elig[q], x]));
    const K = P.K;
    const nbMask = members.map((q) => { let mask = 0; for (let d = 0; d < K; d++) { const x = local.get(P.nb[elig[q] * K + d]); if (x !== undefined) mask |= 1 << x; } return mask; });
    const cnt = counts(m + 1), wc = Array.from({ length: m }, () => counts(m + 1));
    let over = false;
    const rec = (x, chosen, size) => {
      if (over) return;
      if (x === m) {
        if (++nodes > REGION_CAP) { over = true; return; }
        cnt[size] += ONE;
        for (let b = 0; b < m; b++) if (chosen & (1 << b)) wc[b][size] += ONE;
        return;
      }
      rec(x + 1, chosen, size);
      if (!(nbMask[x] & chosen)) rec(x + 1, chosen | (1 << x), size + 1);
    };
    rec(0, 0, 0);
    if (over) return [];
    sizes.push(cnt); withCell.push(wc);
  }
  const times = (a, b) => { const out = counts(a.length + b.length - 1); for (let x = 0; x < a.length; x++) if (a[x]) for (let y = 0; y < b.length; y++) out[x + y] += a[x] * b[y]; return out; };
  const product = (skip) => { let acc = counts(1); acc[0] = ONE; sizes.forEach((c, g) => { if (g !== skip) acc = times(acc, c); }); return acc; };
  const validSum = (poly, shift) => { let t = ZERO; for (let c = lo; c <= hi; c++) { const k = c - shift; if (k >= 0 && k < poly.length) t += poly[k]; } return t; };
  const total = validSum(product(-1), 0);
  if (!total) return [];
  const sets = [];
  groups.forEach((members, g) => {
    const others = product(g);
    members.forEach((q, x) => {
      let w = ZERO;
      for (let size = 1; size < withCell[g][x].length; size++) if (withCell[g][x][size]) w += withCell[g][x][size] * validSum(others, size);
      if (w === total) sets.push(setCell(elig[q], SHADED));
      else if (w === ZERO) sets.push(setCell(elig[q], LOOP));
    });
  });
  return sets;
}

/**
 * Enumerate every valid placement (independent set) of between kmin and kmax shaded cells in `cells` (a region),
 * returning { elig, at, sols (bitmasks over elig), lo, hi, have }, or { empty: true } when no placement exists,
 * or null when the region has too many open cells / placements to list.
 */
const REGION_SOL_CELLS = 20, REGION_SOL_CAP = 4000;

export function regionPlacements(P, st, cells, kmin, kmax, maxCells = P.hex ? 18 : REGION_SOL_CELLS) {
  let have = 0;
  const elig = [];
  for (const i of cells) {
    if (st.cell[i] === SHADED) have++;
    else if (st.cell[i] === UNKNOWN && !touchesShaded(P, st, i)) elig.push(i);
  }
  const lo = Math.max(0, kmin - have), hi = Math.min(kmax - have, elig.length);
  if (kmax - have < 0 || lo > hi) return { empty: true };
  if (!elig.length) return lo === 0 ? { elig, at: new Map(), sols: [0], lo, hi, have } : { empty: true };
  if (elig.length > maxCells) return null;
  const at = new Map(elig.map((i, q) => [i, q]));
  const K = P.K;
  const nbMask = elig.map((i) => {
    let m = 0;
    for (let d = 0; d < K; d++) { const q = at.get(P.nb[i * K + d]); if (q !== undefined) m |= 1 << q; }
    return m;
  });
  const sols = [];
  let over = false;
  const rec = (x, chosen, c) => {
    if (over || c > hi) return;
    if (x === elig.length) {
      if (c >= lo) {
        if (sols.length >= REGION_SOL_CAP) { over = true; return; }
        sols.push(chosen);
      }
      return;
    }
    if (c + (elig.length - x) < lo) return;
    rec(x + 1, chosen, c);
    if (!(nbMask[x] & chosen)) rec(x + 1, chosen | (1 << x), c + 1);
  };
  rec(0, 0, 0);
  if (over) return null;
  if (!sols.length) return { empty: true };
  return { elig, at, sols, lo, hi, have };
}

/**
 * Beginner (regional puzzles): the regional counterpart of clueTight. A small numbered region still needs at least 2 boxes
 * and its open cells (not touching a box) have a unique non-touching placement that settles every open cell (e.g. a 3-cell
 * tromino needing 2, a T-tetromino needing 3, a 5-cell path or Y-pentomino needing 3, an X-pentomino needing 4).
 */
export function regionTight(P, st) {
  if (!P.regional && !P.koburin) return [];
  const out = [];
  P.clues.forEach((cl, k) => {
    if (cl.n < 0 || (!cl.region && !cl.koburin)) return;
    const rs = regionPlacements(P, st, P.rays[k], P.lo[k], P.hi[k]);
    if (!rs || rs.empty || rs.lo < 2 || rs.elig.length > 12 || rs.sols.length !== 1) return;
    const sol = rs.sols[0];
    if (sol === (1 << rs.elig.length) - 1) return;                  // every open cell is a box: clueFull's business
    const sets = rs.elig.map((i, q) => setCell(i, (sol & (1 << q)) ? SHADED : LOOP));
    out.push(firing(sets, { clue: k, cells: rs.elig, need: rs.lo }));
  });
  return out;
}

/** Fast O(|ray|) check for a 2-open-cell need=1 pair (avoids enumerating larger regions inside Beginner domino rules). */
function simplePairPlacements(P, st, cells, kmin, kmax) {
  let have = 0;
  const elig = [];
  for (const i of cells) {
    if (st.cell[i] === SHADED) have++;
    else if (st.cell[i] === UNKNOWN && !touchesShaded(P, st, i)) {
      if (elig.length >= 2) return null;
      elig.push(i);
    }
  }
  const lo = Math.max(0, kmin - have), hi = Math.min(kmax - have, elig.length);
  if (elig.length !== 2 || lo !== 1 || hi !== 1) return null;
  const at = new Map([[elig[0], 0], [elig[1], 1]]);
  return { elig, at, sols: [1, 2], lo: 1, hi: 1, have };
}

/**
 * Medium (regional and Koburin puzzles): a cell outside a numbered region/neighborhood touches at least one box in every valid placement
 * of that clue (e.g. an outside cell touching both open cells of a 1-region, or a diagonal cell touching two open neighbors of a Koburin 2),
 * so it cannot be a box and must be a dot.
 */
function regionBlocksFiltered(P, st, onlyPair) {
  if (!P.regional && !P.koburin) return [];
  const out = [];
  P.clues.forEach((cl, k) => {
    if (cl.n < 0 || (!cl.region && !cl.koburin)) return;
    const rs = onlyPair === true
      ? simplePairPlacements(P, st, P.rays[k], P.lo[k], P.hi[k])
      : regionPlacements(P, st, P.rays[k], P.lo[k], P.hi[k]);
    if (!rs || rs.empty || rs.lo < 1) return;
    const isSimplePair = rs.elig.length === 2 && rs.lo === 1 && rs.hi === 1;
    if (onlyPair !== null && isSimplePair !== onlyPair) return;
    const { elig, at, sols } = rs;
    const K = P.K;
    const inClue = new Set(P.rays[k]);
    const cands = new Set();
    for (const i of elig) {
      for (let d = 0; d < K; d++) {
        const j = P.nb[i * K + d];
        if (j >= 0 && st.cell[j] === UNKNOWN && !inClue.has(j)) cands.add(j);
      }
    }
    for (const j of [...cands].sort((a, b) => a - b)) {
      let mask = 0;
      const touch = [];
      for (let d = 0; d < K; d++) {
        const v = P.nb[j * K + d], q = at.get(v);
        if (q !== undefined) { mask |= 1 << q; touch.push(v); }
      }
      if (touch.length >= 2 && sols.every((s) => (s & mask) !== 0)) {
        out.push(firing([setCell(j, LOOP)], { clue: k, cell: j, touch: touch.sort((a, b) => a - b), need: rs.lo, simplePair: isSimplePair }));
      }
    }
  });
  return out;
}
export const dominoBlocks = (P, st) => regionBlocksFiltered(P, st, true);
export const regionBlocks = (P, st) => regionBlocksFiltered(P, st, false);

/**
 * Inside a numbered region/neighborhood, if leaving an open cell u unshaded forces one or more of its neighbours in the clue to be boxes
 * (e.g. a 1-domino, a 2x2 with 2 boxes, a 1x4 with 2 boxes, or a Minesweeper ring), the loop can never use those edges from u.
 * Split into `dominoExit` (Beginner: trivial 2-open-cell need=1 pair) and `regionExit` (Medium: larger/multi-box regions).
 */
function regionExitFiltered(P, st, onlyPair) {
  if (!P.regional && !P.koburin) return [];
  const out = [];
  const onc = segmentCounts(P, st);
  P.clues.forEach((cl, k) => {
    if (cl.n < 0 || (!cl.region && !cl.koburin)) return;
    const rs = onlyPair === true
      ? simplePairPlacements(P, st, P.rays[k], P.lo[k], P.hi[k])
      : regionPlacements(P, st, P.rays[k], P.lo[k], P.hi[k]);
    if (!rs || rs.empty || rs.lo < 1 || rs.sols.length < 2) return;
    const isSimplePair = rs.elig.length === 2 && rs.lo === 1 && rs.hi === 1;
    if (onlyPair !== null && isSimplePair !== onlyPair) return;
    const { elig, at, sols } = rs;
    const K = P.K;
    for (let q = 0; q < elig.length; q++) {
      const u = elig[q], uBit = 1 << q;
      const unshaded = sols.filter((s) => !(s & uBit));
      if (!unshaded.length) continue;
      const forcedNb = [];
      for (let d = 0; d < K; d++) {
        const v = P.nb[u * K + d], q2 = at.get(v);
        if (q2 === undefined) continue;
        const vBit = 1 << q2;
        if (unshaded.every((s) => (s & vBit) !== 0)) forcedNb.push(v);
      }
      if (!forcedNb.length) continue;
      const rem = [];
      for (let d = 0; d < K; d++) {
        const x = P.ed[u * K + d], v = P.nb[u * K + d];
        if (x < 0 || v < 0 || forcedNb.includes(v) || st.e[x] === E_OFF || st.cell[v] === SHADED) continue;
        if (st.e[x] !== E_ON && onc[v] >= 2) continue;
        rem.push(v);
      }
      if (rem.length < 2) {
        out.push(firing([setCell(u, SHADED)], { clue: k, cell: u, forcedNb: forcedNb.sort((a, b) => a - b), rem, simplePair: isSimplePair }));
      } else if (rem.length === 2) {
        const sets = rem.filter((v) => st.cell[v] === UNKNOWN).map((v) => setCell(v, LOOP));
        if (sets.length) out.push(firing(sets, { clue: k, cell: u, forcedNb: forcedNb.sort((a, b) => a - b), rem: rem.sort((a, b) => a - b), simplePair: isSimplePair }));
      }
    }
  });
  return out;
}
export const dominoExit = (P, st) => regionExitFiltered(P, st, true);
export const regionExit = (P, st) => regionExitFiltered(P, st, false);

/**
 * Medium (regional puzzles): a loop cell u has two or more undecided exits into a numbered region, and every valid
 * placement of that region puts boxes on some of them so u can use at most maxInR of them. When its other undecided exits
 * plus maxInR just equal the lines u still needs, u must use every exit outside that set.
 */
export function regionLoopExit(P, st) {
  if (!P.regional && !P.koburin) return [];
  const out = [];
  const onc = segmentCounts(P, st);
  P.clues.forEach((cl, k) => {
    if (cl.n < 0 || (!cl.region && !cl.koburin)) return;
    const rs = regionPlacements(P, st, P.rays[k], P.lo[k], P.hi[k]);
    if (!rs || rs.empty || rs.lo < 1) return;
    const { elig, at, sols } = rs;
    const K = P.K;
    const cands = new Set();
    for (const i of elig) {
      for (let d = 0; d < K; d++) {
        const j = P.nb[i * K + d];
        if (j >= 0 && st.cell[j] === LOOP && onc[j] < 2) cands.add(j);
      }
    }
    for (const u of [...cands].sort((a, b) => a - b)) {
      const needLines = 2 - onc[u];
      const inR = [], outR = [];
      for (let d = 0; d < K; d++) {
        const x = P.ed[u * K + d], v = P.nb[u * K + d];
        if (x < 0 || v < 0 || st.e[x] !== E_UNKNOWN || st.cell[v] === SHADED || onc[v] >= 2) continue;
        const q = at.get(v);
        if (q !== undefined) inR.push({ x, v, bit: 1 << q });
        else outR.push({ x, v });
      }
      if (inR.length < 2 || !outR.length) continue;
      let maxInR = 0;
      for (const s of sols) {
        let avail = 0;
        for (const e of inR) if (!(s & e.bit)) avail++;
        if (avail > maxInR) maxInR = avail;
      }
      if (maxInR < inR.length && outR.length + maxInR === needLines) {
        out.push(firing(outR.map((e) => setEdge(e.x, E_ON)), {
          clue: k, cell: u,
          inR: inR.map((e) => e.v).sort((a, b) => a - b),
          outR: outR.map((e) => e.v).sort((a, b) => a - b),
          maxInR,
        }));
      }
    }
  });
  return out;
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
    if (P.lo[k] < 2 || cl.region || cl.koburin) return;                 // (also skips voids; regions and Koburin clues are 2D, not lines)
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
    const sets = (cl.region || cl.koburin ? regionDeduce : rangeDeduce)(P, st, P.rays[k], P.lo[k], P.hi[k]);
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
        if (chosen.length && (cl.region || cl.koburin ? touchesShaded(P, st, elig[q]) : adjacent(P, chosen[chosen.length - 1], elig[q]))) continue;   // (the chosen boxes are marked on st)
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
      if (a === b || A.n < 0 || B.n < 0 || A.region || B.region || A.koburin || B.koburin) return;
      const sameWay = A.d === B.d, facing = B.d === oppositeDir(A.d);
      if (!sameWay && !facing) return;
      const ia = cellOfClue(P, A), ib = cellOfClue(P, B);
      if (!sameLine(P, A.d, ia, ib) || posAlong(P, A.d, ib) <= posAlong(P, A.d, ia)) return;
      if (sameWay) {
        const count = A.n - B.n;
        if (count < 0) return;
        same.push({ a, b, count, between: P.rays[a].filter((i) => posAlong(P, A.d, i) < posAlong(P, A.d, ib)) });
      } else if (a < b) {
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

/**
 * Medium (Koburin puzzles): 2-clue overlap / subset subtraction (classic Minesweeper 1-1 and 1-2 logic).
 * For two overlapping Koburin clues A and B with eligible open cells E_A, E_B and remaining box counts needA, needB:
 *   - If needA - needB === |E_A \ E_B|, then every cell in E_A \ E_B must be a box and every cell in E_B \ E_A must be a dot.
 *   - Symmetrically if needB - needA === |E_B \ E_A|.
 * Leaves full 2D non-touching joint enumeration to `regionPairs` (Hard).
 */
export function koburinDiff(P, st) {
  if (!P.koburin) return [];
  const elig = [], need = [];
  const owners = Array.from({ length: P.N }, () => []);
  P.clues.forEach((cl, k) => {
    if (!cl.koburin || cl.n < 0) { elig.push(null); need.push(-1); return; }
    let have = 0;
    const es = [];
    for (const i of P.rays[k]) {
      if (st.cell[i] === SHADED) have++;
      else if (st.cell[i] === UNKNOWN && !touchesShaded(P, st, i)) es.push(i);
    }
    const nd = cl.n - have;
    if (nd < 1 || nd > es.length) { elig.push(null); need.push(-1); return; }
    const set = new Set(es);
    elig.push(set); need.push(nd);
    for (const i of es) owners[i].push(k);
  });
  const seen = new Set(), out = [];
  for (let i = 0; i < P.N; i++) {
    const os = owners[i];
    for (let p = 0; p < os.length; p++) {
      for (let q = p + 1; q < os.length; q++) {
        const ka = Math.min(os[p], os[q]), kb = Math.max(os[p], os[q]);
        const key = `${ka},${kb}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const ea = elig[ka], eb = elig[kb];
        const onlyA = [], onlyB = [];
        for (const c of ea) if (!eb.has(c)) onlyA.push(c);
        for (const c of eb) if (!ea.has(c)) onlyB.push(c);
        if (!onlyA.length && !onlyB.length) continue;
        let hi = -1, lo = -1, boxes = null, dots = null;
        if (need[ka] - need[kb] === onlyA.length) { hi = ka; lo = kb; boxes = onlyA; dots = onlyB; }
        else if (need[kb] - need[ka] === onlyB.length) { hi = kb; lo = ka; boxes = onlyB; dots = onlyA; }
        if (hi < 0) continue;
        const sets = [...boxes.map((c) => setCell(c, SHADED)), ...dots.map((c) => setCell(c, LOOP))];
        if (sets.length) {
          const cells = [...new Set([...ea, ...eb])];
          out.push(firing(sets, { clue: hi, other: lo, boxes, dots, diff: need[hi] - need[lo], cells }));
        }
      }
    }
  }
  return out;
}

function cachedRegionPairs(P) {
  if (P._regionPairs) return P._regionPairs;
  const cluePairs = [];
  const seen = new Set();
  const addPair = (ka, kb) => {
    if (ka === kb) return;
    const lo = Math.min(ka, kb), hi = Math.max(ka, kb), key = `${lo},${hi}`;
    if (!seen.has(key)) { seen.add(key); cluePairs.push([lo, hi]); }
  };
  if (P.regional) {
    const clueOf = new Map(P.clues.map((cl, k) => (cl.region ? [P.regionOf[cl.r * P.cols + cl.c], k] : null)).filter(Boolean));
    for (let i = 0; i < P.N; i++) {
      const a = P.regionOf[i];
      if (!clueOf.has(a)) continue;
      for (const j of [i + 1, i + P.cols]) {
        if (j >= P.N || (j === i + 1 && j % P.cols === 0)) continue;
        const b = P.regionOf[j];
        if (a !== b && clueOf.has(b)) addPair(clueOf.get(a), clueOf.get(b));
      }
    }
  }
  if (P.koburin) {
    const owners = Array.from({ length: P.N }, () => []);
    P.clues.forEach((cl, k) => { if (cl.koburin) for (const i of P.rays[k]) owners[i].push(k); });
    for (let i = 0; i < P.N; i++) {
      const os = owners[i];
      for (let p = 0; p < os.length; p++) for (let q = p + 1; q < os.length; q++) addPair(os[p], os[q]);
      for (const j of [i + 1, i + P.cols]) {
        if (j >= P.N || (j === i + 1 && j % P.cols === 0)) continue;
        for (const a of os) for (const b of owners[j]) addPair(a, b);
      }
    }
  }
  return (P._regionPairs = cluePairs);
}

export function regionPairs(P, st) {
  if (!P.regional && !P.koburin) return [];
  const out = [];
  const cluePairs = cachedRegionPairs(P);
  for (const [ka, kb] of cluePairs) {
    const need = [P.clues[ka].n, P.clues[kb].n], have = [0, 0];
    const eligMap = new Map();                                          // cell -> bitmask: 1 in ka, 2 in kb, 3 in both
    [ka, kb].forEach((k, q) => {
      for (const i of P.rays[k]) {
        if (st.cell[i] === SHADED) have[q]++;
        else if (st.cell[i] === UNKNOWN && !touchesShaded(P, st, i)) eligMap.set(i, (eligMap.get(i) || 0) | (1 << q));
      }
    });
    const elig = [...eligMap.keys()], mem = elig.map((i) => eligMap.get(i));
    const want = [need[0] - have[0], need[1] - have[1]];
    if (want[0] < 0 || want[1] < 0 || elig.length > PAIR_CELLS || (want[0] + want[1] === 0 && !elig.length)) continue;
    const m = elig.length;
    const rem0 = new Int8Array(m + 1), rem1 = new Int8Array(m + 1);
    for (let x = m - 1; x >= 0; x--) { rem0[x] = rem0[x + 1] + ((mem[x] & 1) ? 1 : 0); rem1[x] = rem1[x + 1] + ((mem[x] & 2) ? 1 : 0); }
    if (want[0] > rem0[0] || want[1] > rem1[0]) continue;
    const at = new Map(elig.map((i, q) => [i, q]));
    const nbMask = elig.map((i) => { let mask = 0; for (let d = 0; d < 4; d++) { const q = at.get(P.nb[i * 4 + d]); if (q !== undefined) mask |= 1 << q; } return mask; });
    const hits = new Float64Array(m); let total = 0, nodes = 0, over = false;
    const rec = (x, chosen, c0, c1) => {
      if (over) return;
      if (c0 > want[0] || c1 > want[1] || c0 + rem0[x] < want[0] || c1 + rem1[x] < want[1]) return;
      if (x === m) {
        if (++nodes > PAIR_CAP) { over = true; return; }
        total++; for (let q = 0; q < m; q++) if (chosen & (1 << q)) hits[q]++;
        return;
      }
      if (++nodes > PAIR_CAP) { over = true; return; }
      rec(x + 1, chosen, c0, c1);
      if (!(nbMask[x] & chosen)) rec(x + 1, chosen | (1 << x), c0 + ((mem[x] & 1) ? 1 : 0), c1 + ((mem[x] & 2) ? 1 : 0));
    };
    rec(0, 0, 0, 0);
    if (over || !total) continue;
    const sets = [];
    for (let q = 0; q < m; q++) { if (hits[q] === total) sets.push(setCell(elig[q], SHADED)); else if (hits[q] === 0) sets.push(setCell(elig[q], LOOP)); }
    if (sets.length) out.push(firing(sets, { clue: ka, other: kb, cells: elig }));
  }
  return out;
}
