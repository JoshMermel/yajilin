// Ultra-sparse Regional Yajilin generator (pure logic, no DOM).
//
// Builds puzzles with just a handful of compact numbered polyomino "islands" floating in an open unnumbered sea
// (e.g. 1-2 clues on 6x6, 2-3 clues on 8x8, 3-5 clues on 10x10):
//   1. Start from a unique independent-box loop (randomLoop + loopIsUnique on small boards, tightLoop on larger ones).
//   2. Repeatedly grow a tight box-cluster region covering undecided boxes left by the rules (or cells where two
//      solutions disagree), picking the candidate island that eliminates the most undecided cells.
//   3. Sparsify and polish: drop redundant regions, merge nearby pairs when compact, and trim non-articulation cells
//      to push both region count and outlined area down while keeping exact uniqueness and human solvability.
import { solve, decodeSolution, checkSolved, UNKNOWN, SHADED } from './logic.js';
import { randomLoop, tightLoop, loopIsUnique, buildRegionalPuzzle } from './generator.js';
import { exactSymmetricLoop, symmetrySpec, verifyExactClueSymmetry, isSwastikaCenter } from './generator_regional_symmetry.js';
import { rate, solvedByGeneratorRules, solvedByBeginnerRules, BEGINNER_UPTO, FIRST_LOOKAHEAD, RULES } from './rating.js';

const MEDIUM_UPTO = RULES.findIndex((r) => r.band === 'Hard');
const SOUND_RULES = new Set(RULES.filter((r) => !r.assumesUnique).map((r) => r.id));

/** True if `r` (a `rate(P)` result) solved the puzzle using ONLY sound rules (proving uniqueness without backtracking). */
function provedUniqueByRating(r) {
  return !!(r && r.solved && r.tier !== 'Unsolved' && r.steps.every((s) => SOUND_RULES.has(s.rule)));
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function neighbors(rows, cols, u) {
  const r = (u / cols) | 0, c = u % cols, out = [];
  if (r > 0) out.push(u - cols);
  if (r + 1 < rows) out.push(u + cols);
  if (c > 0) out.push(u - 1);
  if (c + 1 < cols) out.push(u + 1);
  return out;
}

/** True iff `cells` (a Set of cell indices) remains 4-connected after removing `skip` (optional). */
function isConnected(rows, cols, cells, skip = -1) {
  let start = -1, target = 0;
  for (const u of cells) {
    if (u === skip) continue;
    if (start < 0) start = u;
    target++;
  }
  if (target <= 1) return true;
  const seen = new Set([start]);
  const q = [start];
  while (q.length) {
    const u = q.shift();
    for (const v of neighbors(rows, cols, u)) {
      if (v === skip || !cells.has(v) || seen.has(v)) continue;
      seen.add(v);
      q.push(v);
    }
  }
  return seen.size === target;
}

/** Shortest 4-connected path from `src` to `dst` avoiding `blocked` (randomized tie-breaking). */
function shortestPath(rows, cols, src, dst, blocked, rng) {
  const prev = new Int32Array(rows * cols).fill(-1);
  prev[src] = src;
  const q = [src];
  while (q.length) {
    const u = q.shift();
    if (u === dst) break;
    const nbs = shuffle(neighbors(rows, cols, u), rng);
    for (const v of nbs) {
      if (prev[v] >= 0 || (blocked.has(v) && v !== dst)) continue;
      prev[v] = u;
      q.push(v);
    }
  }
  if (prev[dst] < 0) return null;
  const path = [];
  for (let cur = dst; cur !== src; cur = prev[cur]) path.push(cur);
  path.push(src);
  return path;
}

/** Build a regional puzzle from a list of numbered region Sets (all remaining cells form unnumbered sea components). */
export function buildSparseRegional(rows, cols, loop, groups, name = 'gen') {
  const N = rows * cols;
  const owner = new Int32Array(N).fill(-1);
  let gid = 0;
  for (const reg of groups) {
    for (const u of reg) owner[u] = gid;
    gid++;
  }
  const numberedCount = gid;
  for (let i = 0; i < N; i++) {
    if (owner[i] >= 0) continue;
    const g = gid++;
    owner[i] = g;
    const q = [i];
    while (q.length) {
      const u = q.shift();
      for (const v of neighbors(rows, cols, u)) {
        if (owner[v] < 0) { owner[v] = g; q.push(v); }
      }
    }
  }
  const numbered = new Uint8Array(gid);
  for (let g = 0; g < numberedCount; g++) numbered[g] = 1;
  return buildRegionalPuzzle(rows, cols, loop, owner, numbered, name);
}

/**
 * Grow a compact connected island starting at `seed` that wraps up to `targetBoxes` nearby boxes (preferring
 * `preferred` undecided boxes), staying disjoint from `blocked` and within `maxSize` cells.
 */
function growIsland(rows, cols, seed, boxCells, preferred, targetBoxes, maxSize, blocked, rng, tightOnly = false) {
  const reg = new Set([seed]);
  let boxesIn = 1;
  const avail = boxCells.filter((u) => !blocked.has(u) && u !== seed);
  while (boxesIn < targetBoxes && reg.size < maxSize) {
    const cands = [];
    for (const u of avail) {
      if (reg.has(u)) continue;
      const r1 = (u / cols) | 0, c1 = u % cols;
      let d = 99;
      for (const w of reg) {
        const dist = Math.abs(r1 - ((w / cols) | 0)) + Math.abs(c1 - (w % cols));
        if (dist < d) d = dist;
      }
      if (tightOnly && d > 2) continue;
      // Prefer nearby boxes, with a strong bonus for boxes that are still undecided
      const score = d - (preferred && preferred.has(u) ? 1.2 : 0) + rng() * 0.6;
      cands.push({ u, d, score });
    }
    if (!cands.length) break;
    cands.sort((a, b) => a.score - b.score);
    let added = false;
    for (const cand of cands.slice(0, 4)) {
      let bestPath = null;
      for (const w of reg) {
        const p = shortestPath(rows, cols, w, cand.u, blocked, rng);
        if (p && (!bestPath || p.length < bestPath.length)) bestPath = p;
      }
      if (!bestPath) continue;
      let newCells = 0;
      for (const x of bestPath) if (!reg.has(x)) newCells++;
      if (reg.size + newCells > maxSize) continue;
      if (tightOnly && newCells > 2) continue;
      for (const x of bestPath) reg.add(x);
      boxesIn++;
      added = true;
      break;
    }
    if (!added) break;
  }
  if (!tightOnly) {
    const minSize = targetBoxes >= 2 ? Math.min(maxSize, 3) : 2;
    while (reg.size < minSize) {
      const front = [];
      for (const u of reg) {
        for (const v of neighbors(rows, cols, u)) {
          if (!reg.has(v) && !blocked.has(v)) front.push(v);
        }
      }
      if (!front.length) break;
      reg.add(front[(rng() * front.length) | 0]);
    }
  }
  return reg;
}

/** Count cells left UNKNOWN by `solvedByGeneratorRules(P, upto)` (or `solvedByBeginnerRules` when `upto === BEGINNER_UPTO`). */
function ruleProbe(P, upto) {
  const res = upto === BEGINNER_UPTO ? solvedByBeginnerRules(P) : solvedByGeneratorRules(P, upto);
  let unk = 0;
  for (let i = 0; i < P.N; i++) if (res.state.cell[i] === UNKNOWN) unk++;
  return { solved: res.solved, unk, state: res.state };
}

/** Exact uniqueness check (used when polishing for Hard/Expert beyond fast generator rules). */
function isUniqueExact(P, maxNodes = 25000) {
  const res = solve(P, { limit: 2, maxNodes });
  return !res.exceeded && res.count === 1;
}

/**
 * Default sparsity targets by board size:
 *   6x6  -> 1-2 regions, max 9 cells per region, max 15 outlined cells
 *   8x8  -> 2-3 regions, max 9 cells per region, max 24 outlined cells
 *   10x10 -> 3-5 regions, max 9 cells per region, max 36 outlined cells
 */
export function sparseDefaults(rows, cols) {
  const N = rows * cols;
  if (N <= 40) return { maxClues: 2, idealClues: 1, maxRegionSize: 9, maxArea: 15, boxesRange: [2, 4] };
  if (N <= 70) return { maxClues: 3, idealClues: 2, maxRegionSize: 9, maxArea: 24, boxesRange: [2, 4] };
  return { maxClues: 5, idealClues: 4, maxRegionSize: 9, maxArea: 36, boxesRange: [2, 4] };
}

/**
 * Generate one ultra-sparse Regional Yajilin puzzle.
 *
 * Options:
 *   name           puzzle name
 *   targetTier     optional 'Beginner' | 'Medium' | 'Hard' | 'Expert' (guides rule limit & deep polish)
 *   maxClues       maximum number of numbered regions allowed (default from sparseDefaults)
 *   maxRegionSize  maximum cells in any single numbered region (default 9; keeps regionDeduce fast)
 *   maxArea        maximum total cells across all numbered regions (default from sparseDefaults)
 *   minWork        minimum rated work steps required (default 0)
 *   budgetMs       time budget in ms (default 12000)
 *   polishDeep     when true (default for Hard/Expert), allow exact-solver sparsifying (pushing past cheap rules into Hard/Expert)
 *
 * Returns { puzzle, rating, stats: { clues, area, ms, tries } } or null if budget expires.
 */
export function generateSparseRegional(rows, cols, rng, opts = {}) {
  const defs = sparseDefaults(rows, cols);
  const {
    name = 'gen',
    targetTier = null,
    acceptTiers = null,
    maxClues = defs.maxClues,
    maxRegionSize = defs.maxRegionSize,
    maxArea = defs.maxArea,
    minWork = 0,
    minWorkByTier = null,
    budgetMs = 12000,
    polishDeep = targetTier === 'Expert',
    maxSolveNodes = rows * cols <= 40 ? 25000 : rows * cols <= 70 ? 12000 : 8000,
  } = opts;

  const t0 = Date.now(), deadline = t0 + budgetMs;
  const N = rows * cols;
  const buildUpto = targetTier === 'Beginner' ? BEGINNER_UPTO
    : targetTier === 'Medium' ? MEDIUM_UPTO
      : FIRST_LOOKAHEAD;
  const tightOnly = targetTier === 'Beginner';
  const boxMin = targetTier === 'Beginner' ? 2 : defs.boxesRange[0];
  const boxMax = targetTier === 'Beginner' ? 3 : defs.boxesRange[1];
  const maxRateUnk = N <= 40 ? 28 : N <= 70 ? 24 : 28;

  let tries = 0;
  const areaOf = (gs) => gs.reduce((a, g) => a + g.size, 0);

  while (Date.now() < deadline) {
    tries++;
    // 1. Sample a unique independent-box loop
    let loop = null;
    const density = N <= 40 ? 0.17 + rng() * 0.10 : N <= 70 ? 0.19 + rng() * 0.08 : 0.20 + rng() * 0.07;
    if (N <= 49) {
      for (let a = 0; a < 40 && !loop && Date.now() < deadline; a++) {
        const cand = randomLoop(rows, cols, rng, { density, clump: 1, independent: true });
        if (cand && loopIsUnique(rows, cols, cand.holes, 60000)) loop = cand;
      }
    }
    if (!loop) {
      loop = tightLoop(rows, cols, rng, {
        startDensity: density,
        independent: true,
        clump: 1,
        budgetMs: Math.min(1200, Math.max(200, deadline - Date.now())),
        maxIters: 6 * N + 150,
      });
    }
    if (!loop) continue;

    const boxCells = [];
    for (let i = 0; i < N; i++) if (loop.holes[i]) boxCells.push(i);
    if (boxCells.length < 3) continue;

    // 2. Greedy stuck-guided island planting (allow overshooting maxClues by +2 since polish drops/merges regions)
    const groups = [];
    const blocked = new Set();
    let solved = false;
    const growLimit = maxClues + 2;

    let curP = buildSparseRegional(rows, cols, loop, groups, name);
    let curProbe = ruleProbe(curP, buildUpto);

    while (!curProbe.solved && groups.length < growLimit && Date.now() < deadline) {
      const undecidedBoxes = boxCells.filter((u) => !blocked.has(u) && curProbe.state.cell[u] === UNKNOWN);
      const freeBoxes = undecidedBoxes.length ? undecidedBoxes : boxCells.filter((u) => !blocked.has(u));
      if (!freeBoxes.length) break;
      const prefSet = new Set(undecidedBoxes);

      let bestCand = null;
      const nCands = Math.min(6, Math.max(3, freeBoxes.length));
      for (let c = 0; c < nCands && Date.now() < deadline; c++) {
        const seed = freeBoxes[(rng() * freeBoxes.length) | 0];
        const targetBoxes = boxMin + ((rng() * (boxMax - boxMin + 1)) | 0);
        const reg = growIsland(rows, cols, seed, boxCells, prefSet, targetBoxes, maxRegionSize, blocked, rng, tightOnly);
        if (reg.size < 2) continue;
        const trialGroups = [...groups, reg];
        const trialP = buildSparseRegional(rows, cols, loop, trialGroups, name);
        const pr = ruleProbe(trialP, buildUpto);
        const score = (pr.solved ? -1000 : pr.unk * 10) + reg.size;
        if (!bestCand || score < bestCand.score) {
          bestCand = { reg, P: trialP, pr, score };
          if (pr.solved) break;
        }
      }
      if (!bestCand) break;
      groups.push(bestCand.reg);
      for (const u of bestCand.reg) blocked.add(u);
      curP = bestCand.P;
      curProbe = bestCand.pr;
      if (curProbe.solved) { solved = true; break; }
    }

    // For Expert (or Hard/Any when close): check if full human rating (imagine / imagineLong / imagineDeep / tryCell) finishes it!
    let cachedRate = null;
    const tryDeep = (Q) => {
      const pr = ruleProbe(Q, FIRST_LOOKAHEAD);
      if (pr.solved) return { ok: true, P: Q, rating: null };
      if (pr.unk > maxRateUnk) return { ok: false };
      const r = rate(Q);
      if (provedUniqueByRating(r)) return { ok: true, P: Q, rating: r };
      if (r.solved && r.tier !== 'Unsolved' && isUniqueExact(Q, maxSolveNodes)) return { ok: true, P: Q, rating: r };
      return { ok: false };
    };

    if (!solved) {
      if (!polishDeep || groups.length > maxClues + 1 || Date.now() >= deadline) continue;
      const d = tryDeep(curP);
      if (!d.ok) continue;
      cachedRate = d.rating;
    }

    const accepts = (gs, allowDeep) => {
      const Q = buildSparseRegional(rows, cols, loop, gs, name);
      if (ruleProbe(Q, buildUpto).solved) return { ok: true, P: Q, rating: null };
      if (allowDeep) return tryDeep(Q);
      return { ok: false };
    };

    // 3. Sparsify pass A: drop whole redundant regions
    const dropPass = (allowDeep) => {
      for (let changed = true; changed && groups.length > 1 && Date.now() < deadline;) {
        changed = false;
        const order = shuffle([...Array(groups.length).keys()], rng);
        for (const idx of order) {
          if (Date.now() >= deadline) break;
          const next = groups.filter((_, k) => k !== idx);
          const chk = accepts(next, allowDeep);
          if (chk.ok) {
            groups.splice(idx, 1);
            curP = chk.P;
            cachedRate = chk.rating;
            changed = true;
            break;
          }
        }
      }
    };

    dropPass(false);

    // 4. Sparsify pass B: merge close pairs of regions into one compact island (reduces clue count by 1!)
    const mergePass = (allowDeep) => {
      for (let changed = true; changed && groups.length > 1 && Date.now() < deadline;) {
        changed = false;
        outer: for (let a = 0; a < groups.length; a++) {
          for (let b = a + 1; b < groups.length; b++) {
            if (groups[a].size + groups[b].size > maxRegionSize) continue;
            const otherBlocked = new Set();
            groups.forEach((g, k) => { if (k !== a && k !== b) for (const u of g) otherBlocked.add(u); });
            let bestBridge = null;
            for (const u of groups[a]) {
              for (const v of groups[b]) {
                const dist = Math.abs(((u / cols) | 0) - ((v / cols) | 0)) + Math.abs((u % cols) - (v % cols));
                if (dist > 3) continue;
                const path = shortestPath(rows, cols, u, v, otherBlocked, rng);
                if (path && (!bestBridge || path.length < bestBridge.length)) bestBridge = path;
              }
            }
            if (!bestBridge) continue;
            const merged = new Set([...groups[a], ...groups[b], ...bestBridge]);
            if (merged.size > maxRegionSize) continue;
            const next = groups.filter((_, k) => k !== a && k !== b);
            next.push(merged);
            const chk = accepts(next, allowDeep);
            if (chk.ok) {
              groups.length = 0;
              groups.push(...next);
              curP = chk.P;
              cachedRate = chk.rating;
              changed = true;
              break outer;
            }
          }
        }
      }
    };

    mergePass(false);

    // 5. Trim pass: peel non-articulation cells off regions to tighten area
    const trimPass = (allowDeep, maxDeepTries = Infinity) => {
      let deepTries = 0;
      for (let changed = true; changed && Date.now() < deadline;) {
        changed = false;
        const gOrder = shuffle([...Array(groups.length).keys()], rng);
        for (const gi of gOrder) {
          const reg = groups[gi];
          if (reg.size <= 3) continue;
          const cells = shuffle([...reg], rng);
          for (const u of cells) {
            if (Date.now() >= deadline) break;
            if (allowDeep && deepTries >= maxDeepTries) return;
            if (!isConnected(rows, cols, reg, u)) continue;
            let boxesLeft = 0;
            for (const x of reg) if (x !== u && loop.holes[x]) boxesLeft++;
            if (boxesLeft === 0 && reg.size <= 4) continue;
            const smaller = new Set(reg);
            smaller.delete(u);
            const next = groups.map((g, k) => (k === gi ? smaller : g));
            if (allowDeep) deepTries++;
            const chk = accepts(next, allowDeep);
            if (chk.ok) {
              groups[gi] = smaller;
              curP = chk.P;
              cachedRate = chk.rating;
              changed = true;
              break;
            }
          }
          if (changed) break;
        }
      }
    };

    trimPass(false);

    // Deep polish via full human rating (imagineLong/imagineDeep/tryCell):
    // - For Expert: try dropping a region (if <= maxRateUnk), trimming a cell, OR diluting +1 non-box cell
    //   specifically targeting candidates where FIRST_LOOKAHEAD leaves 1..maxRateUnk cells undecided!
    // - For Hard/Any: allow dropping an excess region (or pushing 6x6 from 2->1 clues!) via full human rating!
    if (polishDeep && Date.now() < deadline) {
      dropPass(true);
      if (groups.length > maxClues) mergePass(true);
      if (groups.length <= maxClues) {
        let curR = cachedRate || rate(curP);
        cachedRate = curR;
        if (curR.solved && curR.tier !== 'Expert') {
          // Try trimming 1 cell OR diluting 1 non-box cell; filter strictly to pr.unk in [1, maxRateUnk] so rate() only runs on genuine Hard/Expert candidates!
          let deepTries = 0;
          const maxDeep = N <= 40 ? 14 : 16;
          const rank = (t) => ({ Beginner: 0, Medium: 1, Hard: 2, Expert: 3 }[t] ?? -1);
          const tryCandidate = (gi, candSet) => {
            const next = groups.map((g, k) => (k === gi ? candSet : g));
            const Q = buildSparseRegional(rows, cols, loop, next, name);
            const pr = ruleProbe(Q, FIRST_LOOKAHEAD);
            if (pr.unk === 0 || pr.unk > maxRateUnk) return false;
            deepTries++;
            const r2 = rate(Q);
            if (!r2.solved || r2.tier === 'Unsolved') return false;
            if (!provedUniqueByRating(r2) && !isUniqueExact(Q, maxSolveNodes)) return false;
            if (rank(r2.tier) > rank(curR.tier) || (r2.tier === curR.tier && r2.score > curR.score)) {
              groups[gi] = candSet;
              curP = Q;
              curR = r2;
              cachedRate = r2;
              return true;
            }
            return false;
          };
          outerExp: for (let pass = 0; pass < 2 && curR.tier !== 'Expert' && deepTries < maxDeep && Date.now() < deadline; pass++) {
            const occupied = new Set();
            for (const g of groups) for (const u of g) occupied.add(u);
            const gOrder = shuffle([...Array(groups.length).keys()], rng);
            // Pass A: try peeling 1 cell (shrinks area AND weakens clue!)
            for (const gi of gOrder) {
              const reg = groups[gi];
              if (reg.size <= 3) continue;
              for (const u of shuffle([...reg], rng)) {
                if (deepTries >= maxDeep || Date.now() >= deadline) break outerExp;
                if (!isConnected(rows, cols, reg, u)) continue;
                let boxesLeft = 0;
                for (const x of reg) if (x !== u && loop.holes[x]) boxesLeft++;
                if (boxesLeft === 0 && reg.size <= 4) continue;
                const smaller = new Set(reg); smaller.delete(u);
                if (tryCandidate(gi, smaller)) {
                  if (curR.tier === 'Expert') break outerExp;
                  break;
                }
              }
            }
            if (curR.tier === 'Expert') break;
            // Pass B: try diluting +1 non-box frontier cell (weakens tight packing into Expert!)
            for (const gi of gOrder) {
              const reg = groups[gi];
              if (reg.size >= maxRegionSize || areaOf(groups) >= maxArea) continue;
              const front = new Set();
              for (const u of reg) for (const v of neighbors(rows, cols, u)) if (!occupied.has(v) && !loop.holes[v]) front.add(v);
              for (const v of shuffle([...front], rng)) {
                if (deepTries >= maxDeep || Date.now() >= deadline) break outerExp;
                const bigger = new Set(reg); bigger.add(v);
                if (tryCandidate(gi, bigger)) {
                  if (curR.tier === 'Expert') break outerExp;
                  break;
                }
              }
            }
          }
        }
      }
    } else if ((targetTier === 'Hard' || targetTier === null) && (groups.length > maxClues || (N <= 40 && groups.length > 1)) && Date.now() < deadline) {
      dropPass(true);
    }

    const totalArea = areaOf(groups);
    if (groups.length > maxClues || totalArea > maxArea) continue;

    // 6. Final verification: full human rating + sound uniqueness + checkSolved
    const r = cachedRate || rate(curP);
    if (!r.solved || r.tier === 'Unsolved') continue;
    const reqWork = minWorkByTier ? (minWorkByTier[r.tier] ?? 0) : minWork;
    if (r.work < reqWork) continue;
    if (acceptTiers ? !acceptTiers.has(r.tier) : (targetTier && r.tier !== targetTier)) continue;
    if (!provedUniqueByRating(r) && !isUniqueExact(curP, maxSolveNodes * 2)) continue;

    const sol = decodeSolution(curP, curP.solution);
    if (!checkSolved(curP, Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0)), sol.e)) continue;

    curP.rules = r.rules;
    curP.tier = r.tier;
    curP.score = r.score;

    return {
      puzzle: curP,
      rating: r,
      stats: {
        clues: groups.length,
        area: totalArea,
        ms: Date.now() - t0,
        tries,
      },
    };
  }
  return null;
}

/** Connected 4-neighbor components of a Set of cell indices. */
function connectedComps(rows, cols, cellSet) {
  const seen = new Set(), out = [];
  for (const s of cellSet) {
    if (seen.has(s)) continue;
    const comp = new Set([s]);
    seen.add(s);
    const q = [s];
    while (q.length) {
      const u = q.shift();
      for (const v of neighbors(rows, cols, u)) {
        if (cellSet.has(v) && !seen.has(v)) { seen.add(v); comp.add(v); q.push(v); }
      }
    }
    out.push(comp);
  }
  return out;
}

/**
 * Verify exact symmetry of a sparse regional puzzle under `(sym, tile)`:
 *   - For point symmetries (`tile === 'none'`), delegates directly to `verifyExactClueSymmetry`.
 *   - For translation tilings (`vsplit` / `hsplit`), the unnumbered open sea is allowed to merge across the midline
 *     (avoiding pointless blank-vs-blank walls), while every numbered island and its number must map bijectively
 *     onto an identical numbered island in every translation copy.
 */
export function verifySparseExactSymmetry(puzzle, sym, tile = 'none') {
  if (tile === 'none') return verifyExactClueSymmetry(puzzle, sym, 'none');
  const { rows, cols, regions, clues } = puzzle;
  if (!regions || !clues || !clues.length) return false;
  const { subR, subC, copies, ops } = symmetrySpec(rows, cols, sym, tile);
  const clueByReg = new Map();
  for (const cl of clues) clueByReg.set(regions[cl.r * cols + cl.c], cl.n);
  for (let ci = 1; ci < copies.length; ci++) {
    const [dr, dc] = copies[ci];
    const map0ToK = new Map(), mapKTo0 = new Map();
    for (let r = 0; r < subR; r++) {
      for (let c = 0; c < subC; c++) {
        const g0 = regions[r * cols + c];
        const gk = regions[(r + dr) * cols + (c + dc)];
        const n0 = clueByReg.has(g0), nk = clueByReg.has(gk);
        if (n0 !== nk) return false;
        if (!n0) continue; // unnumbered sea cells may share one merged open sea across the midline
        if (g0 === gk) return false;
        if (clueByReg.get(g0) !== clueByReg.get(gk)) return false;
        if (map0ToK.has(g0) && map0ToK.get(g0) !== gk) return false;
        if (mapKTo0.has(gk) && mapKTo0.get(gk) !== g0) return false;
        map0ToK.set(g0, gk); mapKTo0.set(gk, g0);
      }
    }
  }
  // Point symmetry inside copy 0 for numbered islands
  for (const op of ops) {
    const map = new Map();
    for (let i = 0; i < subR * subC; i++) {
      const a = regions[((i / subC) | 0) * cols + (i % subC)];
      const j = op[i];
      const b = regions[((j / subC) | 0) * cols + (j % subC)];
      const na = clueByReg.has(a), nb = clueByReg.has(b);
      if (na !== nb) return false;
      if (!na) continue;
      if (clueByReg.get(a) !== clueByReg.get(b)) return false;
      if (map.has(a) && map.get(a) !== b) return false;
      map.set(a, b);
    }
  }
  return true;
}

/** True if a rot90 sparse puzzle actually has a swastika-like wall/island at its center (ignoring an empty open sea at the center). */
export function isSparseSwastikaCenter(puzzle) {
  const { rows, cols, regions, clues } = puzzle;
  if (rows !== cols || rows < 4 || !regions) return false;
  const m = rows >> 1;
  const g0 = regions[(m - 1) * cols + (m - 1)];
  const numbered = new Set(clues.map((c) => regions[c.r * cols + c.c]));
  const shared = rows % 2 === 0
    && regions[(m - 1) * cols + m] === g0
    && regions[m * cols + (m - 1)] === g0
    && regions[m * cols + m] === g0;
  // An open unnumbered sea spanning the 2x2 center has no central wall spokes at all — never a swastika
  if (shared && !numbered.has(g0)) return false;
  return isSwastikaCenter(rows, cols, regions);
}

/** Default sparsity targets for exact-symmetry sparse regional puzzles. */
export function sparseSymDefaults(rows, cols) {
  const N = rows * cols;
  if (N <= 40) return { maxClues: 2, maxRegionSize: 9, maxArea: 16, boxesRange: [2, 4] };
  if (N <= 70) return { maxClues: 4, maxRegionSize: 9, maxArea: 28, boxesRange: [2, 4] };
  return { maxClues: 6, maxRegionSize: 9, maxArea: 38, boxesRange: [2, 4] };
}

/**
 * Generate one ultra-sparse EXACT-SYMMETRY Regional Yajilin puzzle (both floating island shapes and clue numbers
 * are invariant under `(sym, tile)`: rot180, mirror, hmirror, rot90, or twin halves vsplit/hsplit).
 */
export function generateSparseRegionalSymmetry(rows, cols, rng, opts = {}) {
  const defs = sparseSymDefaults(rows, cols);
  const {
    name = 'gen',
    sym = 'rot180',
    tile = 'none',
    targetTier = null,
    acceptTiers = null,
    maxClues = defs.maxClues,
    maxRegionSize = defs.maxRegionSize,
    maxArea = defs.maxArea,
    minWork = 0,
    minWorkByTier = null,
    budgetMs = 12000,
    polishDeep = targetTier === 'Expert',
    maxSolveNodes = rows * cols <= 40 ? 25000 : rows * cols <= 70 ? 12000 : 8000,
  } = opts;

  const t0 = Date.now(), deadline = t0 + budgetMs;
  const N = rows * cols;
  const spec = symmetrySpec(rows, cols, sym, tile);
  const { subR, subC, copies, ops } = spec;
  const buildUpto = targetTier === 'Beginner' ? BEGINNER_UPTO
    : targetTier === 'Medium' ? MEDIUM_UPTO
      : FIRST_LOOKAHEAD;
  const maxRateUnk = N <= 40 ? 28 : N <= 70 ? 24 : 28;

  const orbitCells = (u) => {
    const sr = ((u / cols) | 0) % subR, sc = (u % cols) % subC, subI = sr * subC + sc;
    const out = [];
    for (const [dr, dc] of copies) {
      for (const op of ops) {
        const subJ = op[subI];
        out.push((((subJ / subC) | 0) + dr) * cols + (subJ % subC) + dc);
      }
    }
    return out;
  };
  const copyOf = (u) => (((u / cols) | 0) < subR ? 0 : 2) + ((u % cols) < subC ? 0 : 1);

  const areaOf = (orbs) => orbs.reduce((a, o) => a + o.reduce((b, g) => b + g.size, 0), 0);
  const countOf = (orbs) => orbs.reduce((a, o) => a + o.length, 0);
  const flatOf = (orbs) => orbs.flat();

  let tries = 0;
  while (Date.now() < deadline) {
    tries++;
    const loopBudget = sym === 'rot90' ? 3500 : 1800;
    const loop = exactSymmetricLoop(rows, cols, sym, tile, rng, { budgetMs: Math.min(loopBudget, Math.max(300, deadline - Date.now())) });
    if (!loop) continue;

    const boxCells = [];
    for (let i = 0; i < N; i++) if (loop.holes[i]) boxCells.push(i);
    if (boxCells.length < 4) continue;

    const orbits = [];
    const blocked = new Set();
    let curP = buildSparseRegional(rows, cols, loop, [], name);
    let curProbe = ruleProbe(curP, buildUpto);
    let solved = false;
    const growLimit = maxClues + 2;

    while (!curProbe.solved && countOf(orbits) < growLimit && Date.now() < deadline) {
      const unkBoxes = boxCells.filter((u) => !blocked.has(u) && curProbe.state.cell[u] === UNKNOWN);
      const freeBoxes = unkBoxes.length ? unkBoxes : boxCells.filter((u) => !blocked.has(u));
      if (!freeBoxes.length) break;
      const prefSet = new Set(unkBoxes);

      let bestCand = null;
      const nCands = Math.min(8, Math.max(4, freeBoxes.length));
      for (let c = 0; c < nCands && Date.now() < deadline; c++) {
        const seed = freeBoxes[(rng() * freeBoxes.length) | 0];
        const seedCopy = copyOf(seed);
        // For translation tilings (vsplit/hsplit), confine the base island to its own translation half
        let localBlocked = blocked;
        if (tile !== 'none') {
          localBlocked = new Set(blocked);
          for (let i = 0; i < N; i++) if (copyOf(i) !== seedCopy) localBlocked.add(i);
        }
        const targetBoxes = defs.boxesRange[0] + ((rng() * (defs.boxesRange[1] - defs.boxesRange[0] + 1)) | 0);
        const reg = growIsland(rows, cols, seed, boxCells, prefSet, targetBoxes, maxRegionSize, localBlocked, rng);
        if (reg.size < 2) continue;

        const all = new Set();
        let clash = false;
        for (const u of reg) {
          for (const v of orbitCells(u)) {
            if (blocked.has(v)) { clash = true; break; }
            all.add(v);
          }
          if (clash) break;
        }
        if (clash) continue;

        const orb = connectedComps(rows, cols, all);
        if (orb.some((g) => g.size > maxRegionSize) || countOf(orbits) + orb.length > growLimit) continue;
        // For translation tilings, make sure no merged component straddles the half boundary
        if (tile !== 'none' && orb.some((g) => { let c0 = -1; for (const u of g) { const cp = copyOf(u); if (c0 < 0) c0 = cp; else if (cp !== c0) return true; } return false; })) continue;

        const trialGroups = [...flatOf(orbits), ...orb];
        const trialP = buildSparseRegional(rows, cols, loop, trialGroups, name);
        const pr = ruleProbe(trialP, buildUpto);
        const orbArea = orb.reduce((a, g) => a + g.size, 0);
        const score = (pr.solved ? -1000 : pr.unk * 10) + orbArea;
        if (!bestCand || score < bestCand.score) {
          bestCand = { orb, P: trialP, pr, score };
          if (pr.solved) break;
        }
      }
      if (!bestCand) break;
      orbits.push(bestCand.orb);
      for (const g of bestCand.orb) for (const u of g) blocked.add(u);
      curP = bestCand.P;
      curProbe = bestCand.pr;
      if (curProbe.solved) { solved = true; break; }
    }

    let cachedRate = null;
    const tryDeep = (Q) => {
      const pr = ruleProbe(Q, FIRST_LOOKAHEAD);
      if (pr.solved) return { ok: true, P: Q, rating: null };
      if (pr.unk > maxRateUnk) return { ok: false };
      const r = rate(Q);
      if (provedUniqueByRating(r)) return { ok: true, P: Q, rating: r };
      if (r.solved && r.tier !== 'Unsolved' && isUniqueExact(Q, maxSolveNodes)) return { ok: true, P: Q, rating: r };
      return { ok: false };
    };

    if (!solved) {
      if (!polishDeep || countOf(orbits) > maxClues + 2 || Date.now() >= deadline) continue;
      const d = tryDeep(curP);
      if (!d.ok) continue;
      cachedRate = d.rating;
    }

    const accepts = (orbs, allowDeep) => {
      const Q = buildSparseRegional(rows, cols, loop, flatOf(orbs), name);
      if (ruleProbe(Q, buildUpto).solved) return { ok: true, P: Q, rating: null };
      if (allowDeep) return tryDeep(Q);
      return { ok: false };
    };

    // Orbit-preserving dropPass
    const dropPass = (allowDeep) => {
      for (let changed = true; changed && orbits.length > 1 && Date.now() < deadline;) {
        changed = false;
        for (const idx of shuffle([...Array(orbits.length).keys()], rng)) {
          if (Date.now() >= deadline) break;
          const next = orbits.filter((_, k) => k !== idx);
          const chk = accepts(next, allowDeep);
          if (chk.ok) {
            orbits.splice(idx, 1);
            curP = chk.P;
            cachedRate = chk.rating;
            changed = true;
            break;
          }
        }
      }
    };

    // Orbit-preserving cell trim helper: remove orbitCells(u) from orbit `oi`, verifying connectivity & box count
    const trimmedOrbit = (oi, u) => {
      const rm = new Set(orbitCells(u));
      const newOrb = [];
      for (const g of orbits[oi]) {
        const ng = new Set();
        let boxesLeft = 0;
        for (const x of g) if (!rm.has(x)) { ng.add(x); if (loop.holes[x]) boxesLeft++; }
        if (ng.size < 3 || (boxesLeft === 0 && ng.size <= 4) || !isConnected(rows, cols, ng)) return null;
        newOrb.push(ng);
      }
      return newOrb;
    };

    // Orbit-preserving cell dilute helper: add orbitCells(v) (non-box cells) to orbit `oi`
    const dilutedOrbit = (oi, v, occupied) => {
      const add = new Set(orbitCells(v));
      for (const x of add) if (occupied.has(x) || loop.holes[x]) return null;
      const union = new Set(add);
      for (const g of orbits[oi]) for (const x of g) union.add(x);
      const comps = connectedComps(rows, cols, union);
      if (comps.length !== orbits[oi].length) return null;
      if (comps.some((g) => g.size > maxRegionSize)) return null;
      if (tile !== 'none' && comps.some((g) => { let c0 = -1; for (const x of g) { const cp = copyOf(x); if (c0 < 0) c0 = cp; else if (cp !== c0) return true; } return false; })) return null;
      return comps;
    };

    dropPass(false);

    // Fast orbit-preserving trimPass
    for (let changed = true; changed && Date.now() < deadline;) {
      changed = false;
      for (const oi of shuffle([...Array(orbits.length).keys()], rng)) {
        const rep = orbits[oi][0];
        if (rep.size <= 3) continue;
        for (const u of shuffle([...rep], rng)) {
          if (Date.now() >= deadline) break;
          const newOrb = trimmedOrbit(oi, u);
          if (!newOrb) continue;
          const next = orbits.map((o, k) => (k === oi ? newOrb : o));
          const chk = accepts(next, false);
          if (chk.ok) {
            orbits[oi] = newOrb;
            curP = chk.P;
            cachedRate = chk.rating;
            changed = true;
            break;
          }
        }
        if (changed) break;
      }
    }

    // Deep polish for Expert (or Hard when still above maxClues)
    if (polishDeep && Date.now() < deadline) {
      dropPass(true);
      if (countOf(orbits) <= maxClues) {
        let curR = cachedRate || rate(curP);
        cachedRate = curR;
        if (curR.solved && curR.tier !== 'Expert') {
          let deepTries = 0;
          const maxDeep = 16;
          const rank = (t) => ({ Beginner: 0, Medium: 1, Hard: 2, Expert: 3 }[t] ?? -1);
          const tryCand = (oi, newOrb) => {
            const next = orbits.map((o, k) => (k === oi ? newOrb : o));
            if (areaOf(next) > maxArea) return false;
            const Q = buildSparseRegional(rows, cols, loop, flatOf(next), name);
            const pr = ruleProbe(Q, FIRST_LOOKAHEAD);
            if (pr.unk === 0 || pr.unk > maxRateUnk) return false;
            deepTries++;
            const r2 = rate(Q);
            if (!r2.solved || r2.tier === 'Unsolved') return false;
            if (!provedUniqueByRating(r2) && !isUniqueExact(Q, maxSolveNodes)) return false;
            if (rank(r2.tier) > rank(curR.tier) || (r2.tier === curR.tier && r2.score > curR.score)) {
              orbits[oi] = newOrb;
              curP = Q;
              curR = r2;
              cachedRate = r2;
              return true;
            }
            return false;
          };
          outerSymExp: for (let pass = 0; pass < 2 && curR.tier !== 'Expert' && deepTries < maxDeep && Date.now() < deadline; pass++) {
            const occupied = new Set();
            for (const o of orbits) for (const g of o) for (const x of g) occupied.add(x);
            const oOrder = shuffle([...Array(orbits.length).keys()], rng);
            for (const oi of oOrder) {
              const rep = orbits[oi][0];
              if (rep.size <= 3) continue;
              for (const u of shuffle([...rep], rng)) {
                if (deepTries >= maxDeep || Date.now() >= deadline) break outerSymExp;
                const newOrb = trimmedOrbit(oi, u);
                if (newOrb && tryCand(oi, newOrb)) { if (curR.tier === 'Expert') break outerSymExp; break; }
              }
            }
            if (curR.tier === 'Expert') break;
            for (const oi of oOrder) {
              const rep = orbits[oi][0];
              const front = new Set();
              for (const u of rep) for (const v of neighbors(rows, cols, u)) if (!occupied.has(v) && !loop.holes[v]) front.add(v);
              for (const v of shuffle([...front], rng)) {
                if (deepTries >= maxDeep || Date.now() >= deadline) break outerSymExp;
                const newOrb = dilutedOrbit(oi, v, occupied);
                if (newOrb && tryCand(oi, newOrb)) { if (curR.tier === 'Expert') break outerSymExp; break; }
              }
            }
          }
        }
      }
    } else if ((targetTier === 'Hard' || targetTier === null) && countOf(orbits) > maxClues && Date.now() < deadline) {
      dropPass(true);
    }

    const totalClues = countOf(orbits), totalArea = areaOf(orbits);
    if (totalClues > maxClues || totalArea > maxArea) continue;
    if (!verifySparseExactSymmetry(curP, sym, tile)) continue;
    if (sym === 'rot90' && tile === 'none' && isSparseSwastikaCenter(curP)) continue;

    const r = cachedRate || rate(curP);
    if (!r.solved || r.tier === 'Unsolved') continue;
    const reqWork = minWorkByTier ? (minWorkByTier[r.tier] ?? 0) : minWork;
    if (r.work < reqWork) continue;
    if (acceptTiers ? !acceptTiers.has(r.tier) : (targetTier && r.tier !== targetTier)) continue;
    if (!provedUniqueByRating(r) && !isUniqueExact(curP, maxSolveNodes * 2)) continue;

    const sol = decodeSolution(curP, curP.solution);
    if (!checkSolved(curP, Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0)), sol.e)) continue;

    curP.rules = r.rules;
    curP.tier = r.tier;
    curP.score = r.score;

    return {
      puzzle: curP,
      rating: r,
      stats: { clues: totalClues, area: totalArea, sym, tile, ms: Date.now() - t0, tries },
    };
  }
  return null;
}
