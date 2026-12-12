// Koburin puzzle generators (pure logic):
//   * generateKoburin(rows, cols, rng, { mode: 'ortho' | 'minesweeper', ... })
//   * generateHexKoburin(radius, rng, { ... })
//
// Strategy:
//   1. Build a hole set H (cells not on the loop) with a unique single loop through V \ H, allowing small touching
//      clusters (classic/hex Koburin clues need orthogonally adjacent boxes to produce non-zero numbers; Minesweeper
//      Koburin benefits from both diagonal and orthogonal clue-box pairs).
//   2. Partition H into clues C and an independent set of boxes B: on each connected component of H, pick a minimum
//      vertex cover for C (maximizing clue numbers 1..4 on square, 1..3 on hex) and leave isolated holes as boxes.
//   3. Climb: while the solver/rules cannot finish uniquely, promote a box near undecided cells into a clue (always
//      preserving B's independence and the exact loop).
//   4. Prune: turn clues with no adjacent box back into boxes while the puzzle stays unique and solvable within band.
import {
  compile, initialState, propagate, solve, encodeSolution, emptyLineArrows,
  SHADED, LOOP, UNKNOWN, DR, DC, hexStep, hexPolygonVoids,
} from './logic.js';
import { solvedByRules, solvedByGeneratorRules, solvedByBeginnerRules, rate, RULES } from './rating.js';
const FAST_UPTO = RULES.findIndex((r) => r.id === 'shadeForcesLines');
import { tightLoop } from './generator.js';
import { findHoles, hexAdjacency, probe } from './generator_hex.js';
import { hexDifficulty } from './hexhint.js';

const shuffle = (arr, rng) => {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
};

/** Orthogonal grid neighbors of cell i on a rows x cols square board. */
function orthoNeighbors(rows, cols, i) {
  const r = (i / cols) | 0, c = i % cols, out = [];
  for (let d = 0; d < 4; d++) {
    const nr = r + DR[d], nc = c + DC[d];
    if (nr >= 0 && nc >= 0 && nr < rows && nc < cols) out.push(nr * cols + nc);
  }
  return out;
}

/** 8-way (orthogonal + diagonal) neighbors of cell i on a rows x cols square board. */
function kingNeighbors(rows, cols, i) {
  const r = (i / cols) | 0, c = i % cols, out = [];
  for (let d = 0; d < 8; d++) {
    const nr = r + DR[d], nc = c + DC[d];
    if (nr >= 0 && nc >= 0 && nr < rows && nc < cols) out.push(nr * cols + nc);
  }
  return out;
}

/** Build a compiled square Koburin puzzle from a hole mask, clue Set, and mode ('ortho' | 'minesweeper'). */
export function koburinPuzzle(rows, cols, holes, clueSet, mode = 'ortho', name = 'koburin') {
  const clues = [];
  const nbrs = mode === 'minesweeper' ? kingNeighbors : orthoNeighbors;
  for (const i of clueSet) {
    let n = 0;
    for (const j of nbrs(rows, cols, i)) if (holes[j] && !clueSet.has(j)) n++;
    clues.push({ r: (i / cols) | 0, c: i % cols, d: 0, n, koburin: mode });
  }
  clues.sort((a, b) => a.r - b.r || a.c - b.c);
  return compile({ name, rows, cols, clues });
}

/**
 * Plant a few Koburin star presets (a hub clue + 2 or 3 orthogonal boxes) for tightLoop's grouped preset mode.
 * Gives Classic Koburin boards lively 2/3/4 clues instead of mostly 0s and 1s.
 */
function plantKoburinStars(rows, cols, rng, count) {
  const taken = new Set(), groups = [];
  for (let k = 0; k < count; k++) {
    for (let attempt = 0; attempt < 30; attempt++) {
      const r = (rng() * rows) | 0, c = (rng() * cols) | 0;
      const hub = r * cols + c;
      if (taken.has(hub)) continue;
      const nbs = orthoNeighbors(rows, cols, hub).filter((j) => !taken.has(j));
      if (nbs.length < 2) continue;
      const roll = rng();
      const want = roll < 0.08 && nbs.length >= 4 ? 4 : roll < 0.45 && nbs.length >= 3 ? 3 : 2;
      const boxes = shuffle(nbs, rng).slice(0, want);
      // Avoid touching already-planted boxes so planted stars stay clean
      const all = [hub, ...boxes];
      if (all.some((u) => orthoNeighbors(rows, cols, u).some((v) => taken.has(v)))) continue;
      for (const u of all) taken.add(u);
      groups.push({ clue: hub, d: 0, boxes, between: [] });
      break;
    }
  }
  return { groups };
}

/**
 * Partition a square hole mask into clues C and an independent set of boxes B.
 * Every connected component of H on a square grid is bipartite, so taking the smaller color class (ties: higher degree
 * into the other class, or matching planted hubs) guarantees B is independent and minimizes clue count while maximizing numbers.
 */
function initialSquarePartition(rows, cols, holes, plantedHubs, rng) {
  const N = rows * cols;
  const visited = new Uint8Array(N);
  const clueSet = new Set();
  for (let s = 0; s < N; s++) {
    if (!holes[s] || visited[s]) continue;
    const comp = [s], color = new Map([[s, 0]]);
    visited[s] = 1;
    for (let h = 0; h < comp.length; h++) {
      const u = comp[h], cu = color.get(u);
      for (const v of orthoNeighbors(rows, cols, u)) {
        if (!holes[v] || visited[v]) continue;
        visited[v] = 1;
        color.set(v, 1 - cu);
        comp.push(v);
      }
    }
    if (comp.length === 1) continue;                       // isolated hole starts as a box
    const side0 = comp.filter((u) => color.get(u) === 0);
    const side1 = comp.filter((u) => color.get(u) === 1);
    let pick;
    if (side0.length !== side1.length) {
      pick = side0.length < side1.length ? side0 : side1;
    } else {
      const h0 = side0.filter((u) => plantedHubs.has(u)).length;
      const h1 = side1.filter((u) => plantedHubs.has(u)).length;
      pick = h0 > h1 ? side0 : h1 > h0 ? side1 : (rng() < 0.5 ? side0 : side1);
    }
    for (const u of pick) clueSet.add(u);
  }
  return clueSet;
}

/** True if turning clue cell `i` back into a box keeps all boxes non-adjacent. */
function canUnclueSquare(rows, cols, holes, clueSet, i) {
  for (const j of orthoNeighbors(rows, cols, i)) if (holes[j] && !clueSet.has(j)) return false;
  return true;
}

/** Check whether every clue in `clueSet` has at least one non-clue neighbor (no walled-in clues). */
function hasEmptyClueSquare(rows, cols, clueSet, mode) {
  const nbrs = mode === 'minesweeper' ? kingNeighbors : orthoNeighbors;
  for (const i of clueSet) {
    let open = 0;
    for (const j of nbrs(rows, cols, i)) if (!clueSet.has(j)) { open = 1; break; }
    if (!open) return true;
  }
  return false;
}

/** Count connected-component size of `holes ∪ {c1, c2}` to prevent giant solid wall blobs. */
function clumpVetoSquare(rows, cols, maxComp) {
  return (c1, c2, holes) => {
    const N = rows * cols;
    const isH = (u) => u === c1 || u === c2 || holes[u];
    for (const start of [c1, c2]) {
      const seen = new Set([start]), stack = [start];
      while (stack.length) {
        const u = stack.pop();
        for (const v of orthoNeighbors(rows, cols, u)) {
          if (isH(v) && !seen.has(v)) {
            seen.add(v);
            if (seen.size > maxComp) return true;
            stack.push(v);
          }
        }
      }
    }
    return false;
  };
}

/** Propagation-undecided cell count (lower is better; Infinity on contradiction). */
function propUndecided(P) {
  const st = initialState(P);
  if (!propagate(P, st)) return Infinity;
  let u = 0;
  for (let i = 0; i < P.N; i++) if (st.cell[i] === UNKNOWN) u++;
  return u;
}

/**
 * Generate a single square Koburin puzzle (`mode: 'ortho'` or `'minesweeper'`).
 * Returns `{ puzzle, rating }` or `null` if the attempt did not yield a qualifying puzzle within budget.
 */
export function generateKoburin(rows, cols, rng, {
  mode = 'ortho',
  beginnerOnly = false,
  upto = null,
  maxClueShare = null,
  maxZeroShare = null,
  budgetMs = 8000,
  name = 'koburin',
  prune = true,
  ratePuzzle = true,
} = {}) {
  const N = rows * cols;
  const deadline = Date.now() + budgetMs;
  const isMine = mode === 'minesweeper';
  const clueCap = Math.round(N * (maxClueShare ?? (isMine ? 0.30 : 0.36)));
  const zeroCap = maxZeroShare ?? (isMine ? 0.38 : 0.48);
  const checkSolved = (P) => (beginnerOnly ? solvedByBeginnerRules(P) : upto != null ? solvedByRules(P, upto) : solvedByGeneratorRules(P));
  const nbrs = isMine ? kingNeighbors : orthoNeighbors;
  const startDensity = isMine
    ? (rows >= 16 ? 0.30 : rows >= 12 ? 0.27 : 0.24)
    : (rows >= 16 ? 0.34 : rows >= 12 ? 0.31 : 0.27);

  for (let attempt = 0; Date.now() < deadline && attempt < 24; attempt++) {
    const starCount = isMine
      ? Math.max(1, Math.round(N / 36))
      : Math.max(2, Math.round(N / (rows <= 8 ? 14 : rows <= 12 ? 16 : 18)));
    const preset = plantKoburinStars(rows, cols, rng, starCount);
    const plantedHubs = new Set(preset.groups.map((g) => g.clue));
    const loopBudget = Math.min(1200, Math.max(250, deadline - Date.now()));
    const loop = tightLoop(rows, cols, rng, {
      startDensity,
      maxDensity: isMine ? 0.42 : 0.48,
      clump: isMine ? 0.45 : 0.08,
      independent: false,
      preset,
      veto: clumpVetoSquare(rows, cols, isMine ? 4 : 5),
      budgetMs: loopBudget,
    });
    if (!loop) continue;
    const { holes, edges } = loop;

    // 1. Minimal initial clue set C from bipartite partition of connected components of H
    const clueSet = initialSquarePartition(rows, cols, holes, plantedHubs, rng);
    if (clueSet.size > clueCap || hasEmptyClueSquare(rows, cols, clueSet, mode)) continue;

    // Helper: score candidate boxes b in B near `focusSet` (undecided cells) to promote to clues
    const rankedPromotes = (Pcur, focusSet) => {
      const boxes = [];
      for (let i = 0; i < N; i++) if (holes[i] && !clueSet.has(i)) boxes.push(i);
      const scored = [];
      for (const b of boxes) {
        let score = 0;
        if (focusSet.has(b)) score += 6;
        for (const j of nbrs(rows, cols, b)) {
          if (focusSet.has(j)) score += 4;
          for (const m of orthoNeighbors(rows, cols, j)) if (focusSet.has(m)) score += 1;
        }
        if (score === 0) continue;
        if (!isMine) {
          let killsOne = 0;
          for (const j of orthoNeighbors(rows, cols, b)) {
            const k = Pcur.clueAt[j];
            if (k >= 0 && Pcur.clues[k].n === 1) killsOne++;
          }
          score -= killsOne * 6;
        } else {
          let diagBoxes = 0;
          for (const j of kingNeighbors(rows, cols, b)) if (holes[j] && !clueSet.has(j)) diagBoxes++;
          score += diagBoxes * 3;
        }
        scored.push([score + rng() * 2, b]);
      }
      if (!scored.length) return shuffle(boxes, rng);
      scored.sort((a, b) => b[0] - a[0]);
      return scored.map((x) => x[1]);
    };

    // 2a. Fast rules climb (skips expensive lookahead/parity rules while many cells are still undecided)
    let P = koburinPuzzle(rows, cols, holes, clueSet, mode, name);
    let stuck = false;
    const fastCheck = (Q) => (beginnerOnly ? solvedByBeginnerRules(Q) : solvedByRules(Q, upto != null ? Math.min(upto, FAST_UPTO) : FAST_UPTO));
    let res = fastCheck(P);
    const fastStop = beginnerOnly ? 0 : Math.max(12, Math.floor(N * 0.14));
    while (!res.solved) {
      let unkCnt = 0;
      for (let i = 0; i < N; i++) if (res.state.cell[i] === UNKNOWN) unkCnt++;
      if (unkCnt <= fastStop) break;
      if (Date.now() > deadline || clueSet.size >= clueCap) { stuck = true; break; }
      const focus = new Set();
      for (let i = 0; i < N; i++) if (res.state.cell[i] === UNKNOWN) focus.add(i);
      const cands = rankedPromotes(P, focus);
      const batchTarget = focus.size > 90 ? 4 : focus.size > 40 ? 2 : 1;
      let added = 0;
      const picked = [];
      for (const b of cands) {
        if (added >= batchTarget || clueSet.size >= clueCap) break;
        if (picked.some((p) => Math.abs(((p / cols) | 0) - ((b / cols) | 0)) + Math.abs((p % cols) - (b % cols)) <= 3)) continue;
        clueSet.add(b);
        if (hasEmptyClueSquare(rows, cols, clueSet, mode)) { clueSet.delete(b); continue; }
        picked.push(b);
        added++;
      }
      if (!added) { stuck = true; break; }
      P = koburinPuzzle(rows, cols, holes, clueSet, mode, name);
      res = fastCheck(P);
    }
    if (stuck || emptyLineArrows(P).length) continue;

    // 2b. Full generator-rules climb for the last few undecided cells
    if (!res.solved) res = checkSolved(P);
    while (!res.solved) {
      if (Date.now() > deadline || clueSet.size >= clueCap) { stuck = true; break; }
      const focus = new Set();
      for (let i = 0; i < N; i++) if (res.state.cell[i] === UNKNOWN) focus.add(i);
      const cands = rankedPromotes(P, focus);
      let added = 0;
      for (const b of cands) {
        clueSet.add(b);
        if (hasEmptyClueSquare(rows, cols, clueSet, mode)) { clueSet.delete(b); continue; }
        added = 1;
        break;
      }
      if (!added) { stuck = true; break; }
      P = koburinPuzzle(rows, cols, holes, clueSet, mode, name);
      res = checkSolved(P);
    }
    if (stuck || emptyLineArrows(P).length) continue;

    // 3. Prune: turn clues back into boxes (0s first) when independent and still solved by the rules
    if (prune) {
      const pruneDeadline = Math.min(deadline, Date.now() + (rows >= 16 ? 2500 : 1500));
      const order = [...clueSet].sort((a, b) => {
        const na = P.clues[P.clueAt[a]].n, nb = P.clues[P.clueAt[b]].n;
        return (na === 0 ? 0 : 1) - (nb === 0 ? 0 : 1) || rng() - 0.5;
      });
      for (const c of order) {
        if (Date.now() > pruneDeadline) break;
        if (!canUnclueSquare(rows, cols, holes, clueSet, c)) continue;
        clueSet.delete(c);
        if (!hasEmptyClueSquare(rows, cols, clueSet, mode)) {
          const P2 = koburinPuzzle(rows, cols, holes, clueSet, mode, name);
          if (!emptyLineArrows(P2).length && checkSolved(P2).solved) { P = P2; continue; }
        }
        clueSet.add(c);
      }
    }

    // Quality check: reject degenerate mostly-zero boards
    const zeros = P.clues.filter((cl) => cl.n === 0).length;
    if (P.clues.length && zeros / P.clues.length > zeroCap) continue;

    // Encode verified solution
    const solCell = new Int8Array(N);
    for (let i = 0; i < N; i++) solCell[i] = clueSet.has(i) ? 3 : holes[i] ? SHADED : LOOP;
    const solEdges = new Int8Array(edges.length);
    for (let x = 0; x < edges.length; x++) solEdges[x] = edges[x] ? 1 : 0;
    const raw = {
      name,
      rows,
      cols,
      clues: P.clues.map((cl) => ({ r: cl.r, c: cl.c, d: 0, n: cl.n, koburin: cl.koburin })),
      solution: encodeSolution(P, { cell: solCell, e: solEdges }),
      boxes: [],
    };
    const compiled = compile(raw);
    const r = ratePuzzle ? rate(compiled) : null;
    if (r && r.tier === 'Unsolved') continue;
    if (beginnerOnly && r && r.tier !== 'Beginner') continue;
    if (r) { raw.rules = r.hardest; raw.tier = r.tier; raw.score = r.score; }
    return { puzzle: raw, rating: r };
  }
  return null;
}

// --------------------------------------------------------------------------- Hex Koburin

/** Build a compiled Hex Koburin puzzle on a regular hexagon of radius R (side = R + 1). */
export function hexKoburinPuzzle(rows, cols, holes, clueSet, voids, name = 'hex-koburin') {
  const clues = [];
  if (voids) for (const i of voids) clues.push({ r: (i / cols) | 0, c: i % cols, d: 0, n: -1 });
  for (const i of clueSet) {
    const r = (i / cols) | 0, c = i % cols;
    let n = 0;
    for (let d = 0; d < 6; d++) {
      const [nr, nc] = hexStep(r, c, d);
      if (nr >= 0 && nc >= 0 && nr < rows && nc < cols) {
        const j = nr * cols + nc;
        if (!(voids && voids.has(j)) && holes.has(j) && !clueSet.has(j)) n++;
      }
    }
    clues.push({ r, c, d: 0, n, koburin: 'ortho' });
  }
  clues.sort((a, b) => a.r - b.r || a.c - b.c);
  return compile({ name, grid: 'hex', rows, cols, clues });
}

/**
 * Partition hex hole clusters (size <= 4) into clues C and an independent set of boxes B.
 * Picks a maximum independent set per cluster, tie-breaking to maximize clue numbers (so Y-stars become 3-clues
 * and 3-cell paths become 2-clues).
 */
function initialHexPartition(rows, cols, holes, adj, rng) {
  const seen = new Set(), clueSet = new Set();
  for (const start of holes) {
    if (seen.has(start)) continue;
    const comp = [start];
    seen.add(start);
    for (let h = 0; h < comp.length; h++) {
      for (const v of adj[comp[h]]) if (holes.has(v) && !seen.has(v)) { seen.add(v); comp.push(v); }
    }
    if (comp.length === 1) continue;
    const m = comp.length;
    const idxOf = new Map(comp.map((u, q) => [u, q]));
    const nbMask = comp.map((u) => {
      let mask = 0;
      for (const v of adj[u]) { const q = idxOf.get(v); if (q !== undefined) mask |= 1 << q; }
      return mask;
    });
    // Brute-force all independent sets B_comp (m <= 6, at most 64 subsets)
    let bestScore = -1, bestBoxes = 0;
    const limit = 1 << m;
    for (let mask = 0; mask < limit; mask++) {
      let ok = true, bCnt = 0;
      for (let q = 0; q < m; q++) if (mask & (1 << q)) {
        if (nbMask[q] & mask) { ok = false; break; }
        bCnt++;
      }
      if (!ok) continue;
      // Prefer maximum independent set (fewest clues), then highest max clue degree (3-clues > 2-clues > 1-clues)
      let degSum = 0, maxDeg = 0;
      for (let q = 0; q < m; q++) if (!(mask & (1 << q))) {
        let deg = 0;
        for (let p = 0; p < m; p++) if ((mask & (1 << p)) && (nbMask[q] & (1 << p))) deg++;
        degSum += deg * deg;
        if (deg > maxDeg) maxDeg = deg;
      }
      const score = bCnt * 1000 + maxDeg * 50 + degSum + rng() * 0.5;
      if (score > bestScore) { bestScore = score; bestBoxes = mask; }
    }
    for (let q = 0; q < m; q++) if (!(bestBoxes & (1 << q))) clueSet.add(comp[q]);
  }
  return clueSet;
}

function hasEmptyHexClue(rows, cols, clueSet, voids, adj) {
  for (const i of clueSet) {
    let open = 0;
    for (const j of adj[i]) if (!clueSet.has(j) && !(voids && voids.has(j))) { open = 1; break; }
    if (!open) return true;
  }
  return false;
}

/**
 * Generate a Hex Koburin puzzle on a regular hexagon of radius `radius` (side length `radius + 1`:
 * radius 3 -> side 4 / 37 cells; radius 4 -> side 5 / 61 cells).
 * Returns `{ puzzle, diff }` or `null`.
 */
export function generateHexKoburin(radius, rng, {
  budgetMs = 15000,
  maxClueShare = 0.34,
  maxZeroShare = 0.35,
  name = `hex-koburin-s${radius + 1}`,
  ratePuzzle = true,
} = {}) {
  const side = 2 * radius + 1;
  const voids = hexPolygonVoids(radius);
  const adj = hexAdjacency(side, side);
  const playableCount = side * side - voids.size;
  const clueCap = Math.round(playableCount * maxClueShare);
  const deadline = Date.now() + budgetMs;

  for (let attempt = 0; Date.now() < deadline && attempt < 16; attempt++) {
    const holeBudget = Math.min(4000, Math.max(800, deadline - Date.now()));
    const holes = findHoles(side, side, rng, {
      independent: false,
      clump: 0.92,
      maxClump: 4,
      minHoleShare: 0.25,
      maxHoleShare: 0.44,
      voids,
      deadline: Date.now() + holeBudget,
      cheap: radius <= 3 ? 8 : 16,
    });
    if (!holes) continue;

    const clueSet = initialHexPartition(side, side, holes, adj, rng);
    if (clueSet.size > clueCap || hasEmptyHexClue(side, side, clueSet, voids, adj)) continue;

    let P = hexKoburinPuzzle(side, side, holes, clueSet, voids, name);
    let pr = probe(P);
    let stuck = false;
    while (pr.level < 0) {
      if (Date.now() > deadline || clueSet.size >= clueCap) { stuck = true; break; }
      const st = initialState(P);
      propagate(P, st);
      const unkSet = new Set();
      for (let i = 0; i < P.N; i++) if (st.cell[i] === UNKNOWN) unkSet.add(i);
      const boxes = [...holes].filter((i) => !clueSet.has(i));
      if (!boxes.length) { stuck = true; break; }

      const scored = boxes.map((b) => {
        let s = unkSet.has(b) ? 4 : 0;
        for (const j of adj[b]) if (unkSet.has(j)) s += 2;
        return [s + rng(), b];
      }).sort((a, b) => b[0] - a[0]).slice(0, 10).map((x) => x[1]);

      let bestB = -1, bestU = Infinity;
      for (const b of scored) {
        clueSet.add(b);
        if (!hasEmptyHexClue(side, side, clueSet, voids, adj)) {
          const P2 = hexKoburinPuzzle(side, side, holes, clueSet, voids, name);
          const u = propUndecided(P2);
          if (u < bestU) { bestU = u; bestB = b; }
        }
        clueSet.delete(b);
      }
      if (bestB < 0) { stuck = true; break; }
      clueSet.add(bestB);
      P = hexKoburinPuzzle(side, side, holes, clueSet, voids, name);
      pr = probe(P);
    }
    if (stuck || emptyLineArrows(P).length) continue;

    // Prune redundant clues back to boxes (zeros first)
    const order = [...clueSet].sort((a, b) => {
      const na = P.clues[P.clueAt[a]].n, nb = P.clues[P.clueAt[b]].n;
      return (na === 0 ? 0 : 1) - (nb === 0 ? 0 : 1) || rng() - 0.5;
    });
    for (const c of order) {
      if (Date.now() > deadline) break;
      if (adj[c].some((j) => holes.has(j) && !clueSet.has(j))) continue;
      clueSet.delete(c);
      if (!hasEmptyHexClue(side, side, clueSet, voids, adj)) {
        const P2 = hexKoburinPuzzle(side, side, holes, clueSet, voids, name);
        const pr2 = probe(P2);
        if (!emptyLineArrows(P2).length && pr2.level >= 0) { P = P2; pr = pr2; continue; }
      }
      clueSet.add(c);
    }

    const realClues = P.clues.filter((cl) => cl.n >= 0);
    const zeros = realClues.filter((cl) => cl.n === 0).length;
    if (realClues.length && zeros / realClues.length > maxZeroShare) continue;

    // Double-check uniqueness with exhaustive solver
    const solCheck = solve(P, { limit: 2, maxNodes: 200000 });
    if (solCheck.exceeded || solCheck.count !== 1) continue;

    const raw = {
      name,
      grid: 'hex',
      rows: side,
      cols: side,
      clues: P.clues.map((cl) => (cl.n < 0 ? { r: cl.r, c: cl.c, d: 0, n: -1 } : { r: cl.r, c: cl.c, d: 0, n: cl.n, koburin: 'ortho' })),
      solution: encodeSolution(P, solCheck.solutions[0]),
      boxes: [],
    };
    const compiled = compile(raw);
    const diff = ratePuzzle ? hexDifficulty(compiled) : null;
    if (ratePuzzle && !diff) continue;
    if (diff) {
      raw.tier = diff.tier;
      raw.score = diff.score;
      raw.rules = diff.imagine > 0 ? 'imagine' : 'forced';
    }
    return { puzzle: raw, diff };
  }
  return null;
}
