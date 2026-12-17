// Symmetric Hex puzzle generators (both Arrow-based Exact Symmetry and Regional Symmetric Layout)
// on regular hexagons (radius R, side length R+1, embedded in (2R+1)x(2R+1) with outer corner voids).
//
// Supported D6 symmetry families:
//   Pure (4x share):   rot180, mirror (mirror_vertex | mirror_edge), rot120
//   Hybrid (2x share): double_mirror (D2), rot60 (6-fold), d3 (3-fold + mirrors)
import {
  compile, initialState, propagate, encodeSolution, emptyLineArrows, mergeBlankRegions,
  hexStep, hexDistance, hexPolygonVoids, hexPolygonSymmetries,
  SHADED, LOOP, E_UNKNOWN, E_ON,
} from './logic.js';
import { hexAdjacency, hexPuzzle, loopCount, findHoles, probe, probeLevel, buildHexRegionalPuzzle } from './generator_hex.js';
import { hexDifficulty } from './hexhint.js';

const shuffle = (arr, rng) => { for (let i = arr.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };

// Index lists into hexPolygonSymmetries(R):
//   0..5  = rotations (0°, 60°, 120°, 180°, 240°, 300°)
//   6..11 = reflections (flip=1, rot=0..5): 6,8,10 are vertex mirrors (through opposite corners); 7,9,11 are edge mirrors (through opposite flat edges)
export const HEX_SYM_GROUPS = {
  rot180:        [0, 3],
  mirror_vertex: [0, 6],
  mirror_edge:   [0, 9],
  rot120:        [0, 2, 4],
  double_mirror: [0, 3, 6, 9],
  rot60:         [0, 1, 2, 3, 4, 5],
  d3:            [0, 2, 4, 6, 8, 10],
};

/** Bucket name used for proportional balancing (collapses mirror_vertex and mirror_edge into 'mirror'). */
export const hexSymBucket = (group) => (group === 'mirror_vertex' || group === 'mirror_edge' ? 'mirror' : group);

/** Target integer weights per symmetry bucket (Pure = 4, Hybrid = 2). */
export const HEX_ARROW_SYM_SHARES_4 = { rot180: 4, mirror: 4, rot120: 4 };
export const HEX_ARROW_SYM_SHARES_5 = { rot180: 4, mirror: 4, rot120: 4, double_mirror: 2 };
export const HEX_REG_SYM_SHARES = { rot180: 4, mirror: 4, rot120: 4, double_mirror: 2, rot60: 2, d3: 2 };

/** Build cell orbits of a D6 subgroup on the playable cells of a regular hexagon of radius R. */
export function hexOrbits(radius, groupName, voids) {
  const side = 2 * radius + 1, N = side * side;
  const allSyms = hexPolygonSymmetries(radius);
  const syms = HEX_SYM_GROUPS[groupName].map((idx) => allSyms[idx]);
  const orbitOf = new Int16Array(N).fill(-1);
  const orbits = [];
  for (let i = 0; i < N; i++) {
    if (voids.has(i) || orbitOf[i] >= 0) continue;
    const set = new Set();
    for (const s of syms) {
      const [r, c] = s.cell((i / side) | 0, i % side);
      const j = r * side + c;
      if (!voids.has(j)) set.add(j);
    }
    const oid = orbits.length;
    const cells = [...set].sort((a, b) => a - b);
    for (const j of cells) orbitOf[j] = oid;
    orbits.push(cells);
  }
  return { syms, orbits, orbitOf };
}

/** Pick interior defect voids on a regular hexagon of radius R that are strictly invariant under `groupName`. */
export function pickSymmetricHexVoids(radius, groupName, rng) {
  const side = 2 * radius + 1, center = radius * side + radius;
  if (radius <= 3) {
    // Side 4: vary symmetric void patterns so hole sets stay rich (not locked to a single 36-cell mask!)
    if (groupName === 'rot60' || groupName === 'rot120' || groupName === 'd3') return [center];
    if (rng() < 0.45) return [center];
    const dAxis = groupName === 'rot180' ? ((rng() * 3) | 0) : 0; // axis 0 (E-W) is invariant under mirror_vertex, mirror_edge, and double_mirror
    const dist = 1 + ((rng() * 2) | 0);
    let r1 = radius, c1 = radius, r2 = radius, c2 = radius;
    for (let s = 0; s < dist; s++) { [r1, c1] = hexStep(r1, c1, dAxis); [r2, c2] = hexStep(r2, c2, dAxis + 3); }
    return rng() < 0.6 ? [r1 * side + c1, r2 * side + c2] : [center, r1 * side + c1, r2 * side + c2];
  }
  // Side 5+ (radius >= 4): use multi-void symmetric defects where compatible to prevent crystal lock!
  if (groupName === 'rot60') return [center];
  if (groupName === 'rot120' || groupName === 'd3') {
    // 3-fold symmetric triad at distance 2 in directions 0, 2, 4 (or 1, 3, 5) — optionally + center
    const base = groupName === 'd3' ? 0 : (rng() < 0.5 ? 0 : 1);
    const out = [];
    for (const d of [base, base + 2, base + 4]) {
      let r = radius, c = radius;
      for (let s = 0; s < 2; s++) [r, c] = hexStep(r, c, d);
      out.push(r * side + c);
    }
    if (rng() < 0.5) out.push(center);
    return out;
  }
  if (groupName === 'double_mirror') {
    // Axis 0 (E-W) is fixed by both mirror_vertex (6) and mirror_edge (9) and rot180 (3)!
    const dist = rng() < 0.5 ? 1 : 2;
    let r1 = radius, c1 = radius, r2 = radius, c2 = radius;
    for (let s = 0; s < dist; s++) { [r1, c1] = hexStep(r1, c1, 0); [r2, c2] = hexStep(r2, c2, 3); }
    return [center, r1 * side + c1, r2 * side + c2];
  }
  if (groupName === 'mirror_vertex' || groupName === 'mirror_edge') {
    // 2 cells on the mirror axis (symmetric) or a mirror pair + center
    const dAxis = groupName === 'mirror_vertex' ? 0 : 1;
    const dist = rng() < 0.5 ? 1 : 2;
    let r1 = radius, c1 = radius, r2 = radius, c2 = radius;
    for (let s = 0; s < dist; s++) { [r1, c1] = hexStep(r1, c1, dAxis); [r2, c2] = hexStep(r2, c2, dAxis + 3); }
    if (groupName === 'mirror_edge') {
      // Under mirror_edge (idx 9: flip then rot 3 = vertical N-S mirror), E (0) <-> W (3), so opposite E/W cells form a mirror pair!
      r1 = radius; c1 = radius; r2 = radius; c2 = radius;
      for (let s = 0; s < dist; s++) { [r1, c1] = hexStep(r1, c1, 0); [r2, c2] = hexStep(r2, c2, 3); }
    }
    return [center, r1 * side + c1, r2 * side + c2];
  }
  // rot180: center + opposite pair (dist 1 or 2 along any of the 3 axes), or 2 opposite pairs (4 voids)
  if (rng() < 0.5) {
    const d = (rng() * 3) | 0, dist = 1 + ((rng() * 2) | 0);
    let r1 = radius, c1 = radius, r2 = radius, c2 = radius;
    for (let s = 0; s < dist; s++) { [r1, c1] = hexStep(r1, c1, d); [r2, c2] = hexStep(r2, c2, d + 3); }
    return [center, r1 * side + c1, r2 * side + c2];
  }
  const axes = shuffle([0, 1, 2], rng).slice(0, 2);
  const out = [];
  for (const d of axes) {
    const dist = 1 + ((rng() * 2) | 0);
    let r1 = radius, c1 = radius, r2 = radius, c2 = radius;
    for (let s = 0; s < dist; s++) { [r1, c1] = hexStep(r1, c1, d); [r2, c2] = hexStep(r2, c2, d + 3); }
    out.push(r1 * side + c1, r2 * side + c2);
  }
  return [...new Set(out)];
}

function holeCostV(side, holes, voids) {
  const N = side * side, clues = [];
  for (const i of voids) clues.push({ r: (i / side) | 0, c: i % side, d: 0, n: -1 });
  for (const i of holes) clues.push({ r: (i / side) | 0, c: i % side, d: 0, n: -1 });
  const P = compile({ name: 'c', grid: 'hex', rows: side, cols: side, clues });
  const st = initialState(P);
  for (let i = 0; i < N; i++) if (!holes.has(i) && !voids.has(i)) st.cell[i] = LOOP;
  if (!propagate(P, st)) return Infinity;
  let u = 0;
  for (let x = 0; x < P.numEdges; x++) {
    const a = P.edgeA[x], b = P.edgeB[x];
    if (a >= 0 && st.e[x] === E_UNKNOWN && !holes.has(a) && !holes.has(b) && !voids.has(a) && !voids.has(b)) u++;
  }
  return u;
}

/** Orbit-level simulated annealing for a symmetric hole set with a unique loop through remaining playable cells. */
export function findSymmetricHexHoles(radius, groupName, voids, rng, {
  independent = false, maxClump = 3, minHoleShare = 0.2, maxHoleShare = 0.38,
  deadline = Date.now() + 8000, roundIters = 1800, cheap = 12,
} = {}) {
  const side = 2 * radius + 1, adj = hexAdjacency(side, side);
  const { orbits } = hexOrbits(radius, groupName, voids);
  const M = side * side - voids.size;
  const maxHoles = independent ? M : Math.floor(maxHoleShare * M);
  const O = orbits.length;

  const holesOk = (holes) => {
    if (independent) {
      for (const i of holes) for (const j of adj[i]) if (holes.has(j)) return false;
      return true;
    }
    if (maxClump > 0) {
      const seen = new Set();
      for (const i of holes) {
        if (seen.has(i)) continue;
        const st = [i]; seen.add(i); let sz = 0;
        while (st.length) {
          const u = st.pop(); sz++;
          if (sz > maxClump) return false;
          for (const v of adj[u]) if (holes.has(v) && !seen.has(v)) { seen.add(v); st.push(v); }
        }
      }
    }
    return true;
  };

  for (let round = 0; Date.now() < deadline; round++) {
    const active = new Uint8Array(O);
    const holes = new Set();
    let cur = holeCostV(side, holes, voids);
    for (let it = 0; it < roundIters; it++) {
      if ((it & 255) === 0 && Date.now() > deadline) return null;
      const T = 1.5 * (1 - it / roundIters) + 0.05;
      const move = rng(), o = (rng() * O) | 0;
      let addO = -1, remO = -1;
      if (move < 0.45) { if (active[o] || holes.size + orbits[o].length > maxHoles) continue; addO = o; }
      else if (move < 0.55) { if (!active[o]) continue; remO = o; }
      else {
        const to = (rng() * O) | 0;
        if (!active[o] || active[to] || holes.size - orbits[o].length + orbits[to].length > maxHoles) continue;
        remO = o; addO = to;
      }
      if (remO >= 0) { active[remO] = 0; for (const i of orbits[remO]) holes.delete(i); }
      if (addO >= 0) { active[addO] = 1; for (const i of orbits[addO]) holes.add(i); }
      if (!holesOk(holes)) {
        if (addO >= 0) { active[addO] = 0; for (const i of orbits[addO]) holes.delete(i); }
        if (remO >= 0) { active[remO] = 1; for (const i of orbits[remO]) holes.add(i); }
        continue;
      }
      const c = holeCostV(side, holes, voids);
      if (c <= cur || (c < Infinity && rng() < Math.exp(-(c - cur) / T))) {
        cur = c;
        if (cur <= cheap && holes.size >= minHoleShare * M) {
          const r = loopCount(side, side, holes, { limit: 2, maxNodes: 100000, voids });
          if (!r.exceeded && r.count === 1) return { holes, loopState: r.solutions[0], orbits };
        }
      } else {
        if (addO >= 0) { active[addO] = 0; for (const i of orbits[addO]) holes.delete(i); }
        if (remO >= 0) { active[remO] = 1; for (const i of orbits[remO]) holes.add(i); }
      }
    }
  }
  return null;
}

function lineLen(side, voids, i, d) {
  let n = 0, [r, c] = hexStep((i / side) | 0, i % side, d);
  while (r >= 0 && c >= 0 && r < side && c < side) { if (!voids.has(r * side + c)) n++; [r, c] = hexStep(r, c, d); }
  return n;
}

/** Directions for cell `i` that are invariant under the stabilizer of `i` in `syms` (and have at least one playable cell on their ray). */
function validExactDirs(side, syms, voids, i) {
  const out = [];
  for (let d = 0; d < 6; d++) {
    if (lineLen(side, voids, i, d) === 0) continue;
    let ok = true;
    for (const s of syms) {
      const [r, c] = s.cell((i / side) | 0, i % side);
      if (r * side + c === i && s.dir(d) !== d) { ok = false; break; }
    }
    if (ok) out.push(d);
  }
  return out;
}

/** Greedy orbit-aware covering directions for exact arrow symmetry (maximizes newly covered playable cells across the whole orbit). */
function coveringOrbitDirections(side, syms, orbits, holeOrbits, voids, rng, perturb = 0) {
  const covered = new Set(), arrows = new Map();
  for (const oid of shuffle([...holeOrbits], rng)) {
    const rep = orbits[oid][0];
    const dirs = validExactDirs(side, syms, voids, rep);
    if (!dirs.length) continue; // fixed cell (e.g. center under rot180/rot120) must remain a box
    let chosen;
    if (perturb > 0 && rng() < perturb) {
      chosen = dirs[(rng() * dirs.length) | 0];
    } else {
      let best = dirs[0], bestGain = -1;
      for (const d of shuffle([...dirs], rng)) {
        const hit = new Set();
        for (const sym of syms) {
          const [r0, c0] = sym.cell((rep / side) | 0, rep % side);
          const sd = sym.dir(d);
          let [r, c] = hexStep(r0, c0, sd);
          while (r >= 0 && c >= 0 && r < side && c < side) {
            const j = r * side + c;
            if (!voids.has(j) && !covered.has(j)) hit.add(j);
            [r, c] = hexStep(r, c, sd);
          }
        }
        if (hit.size > bestGain) { bestGain = hit.size; best = d; }
      }
      chosen = best;
    }
    for (const sym of syms) {
      const [r0, c0] = sym.cell((rep / side) | 0, rep % side);
      const sd = sym.dir(chosen);
      arrows.set(r0 * side + c0, sd);
      let [r, c] = hexStep(r0, c0, sd);
      while (r >= 0 && c >= 0 && r < side && c < side) { covered.add(r * side + c); [r, c] = hexStep(r, c, sd); }
    }
  }
  return arrows;
}

const HEX_TIER_ORDER = { Beginner: 0, Medium: 1, Hard: 2, Expert: 3 };

/**
 * Generate one Exact-Symmetry Arrow Hex puzzle on a regular hexagon of radius `radius`:
 * clue positions, arrow directions, AND box counts are all strictly invariant under `group`.
 * Returns { puzzle, difficulty, stats } or null.
 */
export function generateHexArrowSymmetry(radius, group, rng, {
  name = 'hex-sym', budgetMs = 12000, keepArrows = 0, redirect = 2, minTier = null, maxTier = null,
} = {}) {
  const side = 2 * radius + 1, voids = hexPolygonVoids(radius), adj = hexAdjacency(side, side);
  const { syms, orbits, orbitOf } = hexOrbits(radius, group, voids);
  const t0 = Date.now(), deadline = t0 + budgetMs;
  const minRank = minTier ? (HEX_TIER_ORDER[minTier] ?? 0) : 0;
  const maxRank = maxTier ? (HEX_TIER_ORDER[maxTier] ?? 3) : 3;
  const test = (P) => probeLevel(P) >= 0;

  while (Date.now() < deadline) {
    const h = findSymmetricHexHoles(radius, group, voids, rng, {
      independent: false, maxClump: 3, minHoleShare: 0.2, maxHoleShare: 0.38,
      deadline: Math.min(deadline, Date.now() + 4500),
    });
    if (!h) return null;
    const holes = h.holes;
    const holeOrbits = [...new Set([...holes].map((i) => orbitOf[i]))];
    let arrows = null;
    for (let k = 0; k < 24 && !arrows && Date.now() < deadline; k++) {
      const a = coveringOrbitDirections(side, syms, orbits, holeOrbits, voids, rng, k === 0 ? 0 : 0.25);
      // Verify forced boxes (fixed cells with no invariant arrow dir) don't touch each other
      let okBoxes = true;
      for (const i of holes) if (!a.has(i) && adj[i].some((j) => holes.has(j) && !a.has(j))) { okBoxes = false; break; }
      if (!okBoxes) continue;
      if (test(hexPuzzle(side, side, holes, a, name, voids))) arrows = a;
    }
    if (!arrows) continue;

    const minArrowCount = Math.ceil(keepArrows * arrows.size);
    const canDropOrbit = (oid) => {
      const cells = orbits[oid];
      for (const i of cells) {
        for (const j of adj[i]) {
          if (holes.has(j) && (!arrows.has(j) || cells.includes(j))) return false;
        }
      }
      return true;
    };
    const stillUnique = () => test(hexPuzzle(side, side, holes, arrows, name, voids));

    // Prune whole orbits so exact symmetry is preserved at every step
    for (const oid of shuffle([...holeOrbits], rng)) {
      if (Date.now() > deadline || arrows.size - orbits[oid].length < minArrowCount) break;
      if (!orbits[oid].every((i) => arrows.has(i))) continue;
      if (!canDropOrbit(oid)) continue;
      const saved = orbits[oid].map((i) => [i, arrows.get(i)]);
      for (const [i] of saved) arrows.delete(i);
      if (!stillUnique()) for (const [i, d] of saved) arrows.set(i, d);
    }

    // Redirect whole orbits to free another orbit
    for (let round = 0; round < redirect && arrows.size > minArrowCount && Date.now() < deadline; round++) {
      let gained = 0;
      for (const oid of shuffle([...holeOrbits], rng)) {
        if (Date.now() > deadline || !orbits[oid].every((i) => arrows.has(i))) continue;
        const rep = orbits[oid][0], d0 = arrows.get(rep);
        const dirs = validExactDirs(side, syms, voids, rep).filter((d) => d !== d0);
        if (!dirs.length) continue;
        const savedOid = orbits[oid].map((i) => [i, arrows.get(i)]);
        let freed = false;
        for (const d of shuffle(dirs, rng)) {
          for (const sym of syms) {
            const [r, c] = sym.cell((rep / side) | 0, rep % side);
            arrows.set(r * side + c, sym.dir(d));
          }
          if (!stillUnique()) continue;
          for (const oid2 of shuffle([...holeOrbits].filter((x) => x !== oid), rng)) {
            if (!orbits[oid2].every((i) => arrows.has(i)) || !canDropOrbit(oid2)) continue;
            if (arrows.size - orbits[oid2].length < minArrowCount) continue;
            const saved2 = orbits[oid2].map((i) => [i, arrows.get(i)]);
            for (const [i] of saved2) arrows.delete(i);
            if (stillUnique()) { freed = true; gained++; break; }
            for (const [i, dd] of saved2) arrows.set(i, dd);
          }
          if (freed) break;
        }
        if (!freed) for (const [i, dd] of savedOid) arrows.set(i, dd);
      }
      if (!gained) break;
    }

    let P = hexPuzzle(side, side, holes, arrows, name, voids);
    // Rotate any orbit whose arrow counts nothing
    for (const k of emptyLineArrows(P)) {
      const i = P.clues[k].r * side + P.clues[k].c, oid = orbitOf[i];
      if (!orbits[oid].every((x) => arrows.has(x))) continue;
      const rep = orbits[oid][0], d0 = arrows.get(rep);
      const saved = orbits[oid].map((x) => [x, arrows.get(x)]);
      for (const d of shuffle(validExactDirs(side, syms, voids, rep).filter((x) => x !== d0), rng)) {
        for (const sym of syms) { const [r, c] = sym.cell((rep / side) | 0, rep % side); arrows.set(r * side + c, sym.dir(d)); }
        if (stillUnique()) break;
        for (const [x, dd] of saved) arrows.set(x, dd);
      }
    }
    P = hexPuzzle(side, side, holes, arrows, name, voids);
    if (emptyLineArrows(P).length) continue;
    const pr = probe(P);
    if (pr.level < 0 || !pr.state) continue;
    P.solution = encodeSolution(P, pr.state);
    const diff = hexDifficulty(P);
    if (!diff) continue;
    const rank = HEX_TIER_ORDER[diff.tier] ?? 99;
    if (rank < minRank || rank > maxRank) continue;
    P.rules = ''; P.tier = diff.tier; P.score = diff.score;
    return {
      puzzle: P, difficulty: diff,
      stats: { group, bucket: hexSymBucket(group), boxes: holes.size - arrows.size, arrows: arrows.size, ms: Date.now() - t0 },
    };
  }
  return null;
}

/** Grow connected regions strictly symmetric under D6 subgroup `groupName` over playable cells (avoiding `voids`). */
export function growHexOrbitRegions(radius, groupName, voids, rng, { avgSize = 3.5, maxSize = 6 } = {}) {
  const side = 2 * radius + 1, N = side * side, adj = hexAdjacency(side, side);
  const allSyms = hexPolygonSymmetries(radius);
  const syms = HEX_SYM_GROUPS[groupName].map((idx) => allSyms[idx]);
  const playable = [];
  for (let i = 0; i < N; i++) if (!voids.has(i)) playable.push(i);
  const owner = new Int16Array(N).fill(-1);
  const img = (i, s) => { const [r, c] = s.cell((i / side) | 0, i % side); return r * side + c; };
  const regOrbit = [], size = [];
  let next = 0;
  const target = Math.max(2, Math.round(avgSize));

  const seedOrbit = () => {
    const cands = playable.filter((i) => owner[i] < 0);
    if (!cands.length) return false;
    const x = cands[(rng() * cands.length) | 0];
    const imgs = [...new Set(syms.map((s) => img(x, s)))];
    if (imgs.some((j) => owner[j] >= 0 || voids.has(j))) return false;
    const regs = imgs.map((j) => { const g = next++; owner[j] = g; size.push(1); return g; });
    regOrbit.push({ regs, symsMap: syms.map((s) => imgs.indexOf(img(x, s))) });
    return true;
  };
  for (let k = 0; k < Math.max(1, Math.round(playable.length / (syms.length * target))); k++) seedOrbit();

  for (let guard = 0; playable.some((i) => owner[i] < 0) && guard < 4000; guard++) {
    let moved = false;
    for (const ro of shuffle([...regOrbit], rng)) {
      const g0 = ro.regs[0];
      if (size[g0] >= (rng() < 0.2 ? maxSize : target + 1)) continue;
      const fr = [];
      for (const i of playable) if (owner[i] === g0) for (const j of adj[i]) if (!voids.has(j) && owner[j] < 0) fr.push(j);
      for (const j of shuffle(fr, rng)) {
        const mapped = new Map(); // cell -> regId (allows a self-symmetric region to grow on both sides of its mirror axis)
        let ok = true;
        for (let si = 0; si < syms.length; si++) {
          const rg = ro.regs[ro.symsMap[si]], mj = img(j, syms[si]);
          if (voids.has(mj) || owner[mj] >= 0 || (mapped.has(mj) && mapped.get(mj) !== rg)) { ok = false; break; }
          mapped.set(mj, rg);
        }
        if (!ok) continue;
        for (const [cell, rg] of mapped) { owner[cell] = rg; size[rg]++; }
        moved = true;
        break;
      }
      if (moved) break;
    }
    // Before creating a tiny new seed, let any existing orbit absorb an adjacent unclaimed cell orbit (even above target size)
    if (!moved) {
      for (const ro of shuffle([...regOrbit], rng)) {
        const g0 = ro.regs[0];
        if (size[g0] >= maxSize + 2) continue;
        const fr = [];
        for (const i of playable) if (owner[i] === g0) for (const j of adj[i]) if (!voids.has(j) && owner[j] < 0) fr.push(j);
        for (const j of shuffle(fr, rng)) {
          const mapped = new Map();
          let ok = true;
          for (let si = 0; si < syms.length; si++) {
            const rg = ro.regs[ro.symsMap[si]], mj = img(j, syms[si]);
            if (voids.has(mj) || owner[mj] >= 0 || (mapped.has(mj) && mapped.get(mj) !== rg)) { ok = false; break; }
            mapped.set(mj, rg);
          }
          if (!ok) continue;
          for (const [cell, rg] of mapped) { owner[cell] = rg; size[rg]++; }
          moved = true;
          break;
        }
        if (moved) break;
      }
    }
    if (!moved && !seedOrbit()) break;
  }
  if (playable.some((i) => owner[i] < 0)) return null;
  for (let g = 0; g < next; g++) if (size[g] < 2) return null;
  const nPlayRegs = next;
  for (const i of voids) owner[i] = next++;
  return { owner, regOrbit, nPlayRegs };
}

/**
 * Generate one Symmetric-Layout Regional Hex puzzle on a regular hexagon of radius `radius`:
 * both the interior void pattern and the region partition are strictly invariant under `group` (clues/numbers free).
 * Returns { puzzle, difficulty, stats } or null.
 */
export function generateHexRegionalSymmetry(radius, group, rng, {
  name = 'hex-reg-sym', avgSize = null, maxSize = null, minHoleShare = 0.2,
  keep = 0, minTier = null, maxTier = null, budgetMs = 14000, layoutTries = 24,
} = {}) {
  const side = 2 * radius + 1, outer = hexPolygonVoids(radius);
  const t0 = Date.now(), deadline = t0 + budgetMs;
  const minRank = minTier ? (HEX_TIER_ORDER[minTier] ?? 0) : 0;
  const maxRank = maxTier ? (HEX_TIER_ORDER[maxTier] ?? 3) : 3;
  const tierOk = (d) => !!d && (HEX_TIER_ORDER[d.tier] ?? 99) <= maxRank;
  const useAvg = avgSize ?? (radius >= 4 ? 3.2 : 3.5);
  const useMax = maxSize ?? (radius >= 4 ? 5 : 6);

  while (Date.now() < deadline) {
    const inner = pickSymmetricHexVoids(radius, group, rng);
    const voids = new Set([...outer, ...inner]);
    const holes = findHoles(side, side, rng, { independent: true, minHoleShare, voids, deadline: Math.min(deadline, Date.now() + 5000) });
    if (!holes) return null;
    const lr = loopCount(side, side, holes, { limit: 1, voids });
    if (lr.count !== 1) continue;
    const loopState = lr.solutions[0];
    for (let lt = 0; lt < layoutTries && Date.now() < deadline; lt++) {
      const lay = growHexOrbitRegions(radius, group, voids, rng, { avgSize: useAvg, maxSize: useMax });
      if (!lay) continue;
      const { owner, nPlayRegs } = lay;
      const nReg = Math.max(...owner) + 1;
      const numbered = new Uint8Array(nReg);
      for (let g = 0; g < nPlayRegs; g++) numbered[g] = 1;
      let P = buildHexRegionalPuzzle(side, side, holes, loopState, owner, numbered, name, voids);
      let diff = hexDifficulty(P);
      if (!tierOk(diff)) continue;
      let left = nPlayRegs;
      for (const g of shuffle([...Array(nPlayRegs).keys()], rng)) {
        if (Date.now() > deadline || left - 1 < keep * nPlayRegs) break;
        numbered[g] = 0;
        const Q = buildHexRegionalPuzzle(side, side, holes, loopState, owner, numbered, name, voids);
        const dq = hexDifficulty(Q);
        if (tierOk(dq)) { P = Q; diff = dq; left--; } else numbered[g] = 1;
      }
      if ((HEX_TIER_ORDER[diff.tier] ?? 0) < minRank) continue;
      P.rules = diff.rules || 'hex-regional'; P.tier = diff.tier; P.score = diff.score;
      return {
        puzzle: P, difficulty: diff,
        stats: { group, bucket: hexSymBucket(group), regions: nPlayRegs, numbered: P.clues.filter((c) => c.region).length, boxes: holes.size, innerVoids: inner.length, ms: Date.now() - t0 },
      };
    }
  }
  return null;
}

/** Check whether a regular-hexagon arrow puzzle has exact symmetry under a given D6 symmetry transform `s`. */
function arrowSymMatches(p, radius, s) {
  const side = 2 * radius + 1, outer = hexPolygonVoids(radius);
  const byCell = new Map();
  for (const cl of p.clues) {
    if (cl.region) continue;
    const i = cl.r * side + cl.c;
    if (outer.has(i)) continue;
    byCell.set(i, cl);
  }
  for (const [i, cl] of byCell) {
    const [nr, nc] = s.cell(cl.r, cl.c);
    const other = byCell.get(nr * side + nc);
    if (!other || other.n !== cl.n) return false;
    if (cl.n >= 0 && other.d !== s.dir(cl.d)) return false;
  }
  return true;
}

/** Check whether a regular-hexagon regional puzzle's region layout (and interior voids) is invariant under D6 transform `s`. */
function regionSymMatches(p, radius, s) {
  const side = 2 * radius + 1, outer = hexPolygonVoids(radius);
  const voids = new Set(p.clues.filter((c) => !c.region && c.n < 0).map((c) => c.r * side + c.c));
  const mapReg = new Map();
  for (let i = 0; i < side * side; i++) {
    if (outer.has(i)) continue;
    const [nr, nc] = s.cell((i / side) | 0, i % side);
    const j = nr * side + nc;
    if (voids.has(i) !== voids.has(j)) return false;
    if (voids.has(i)) continue;
    const ga = p.regions[i], gb = p.regions[j];
    if (mapReg.has(ga) && mapReg.get(ga) !== gb) return false;
    mapReg.set(ga, gb);
  }
  return true;
}

/** Classify the highest D6 symmetry bucket of a regular-hexagon puzzle (exact arrows if no regions, else region layout). */
export function classifyHexSymmetry(p) {
  const radius = (p.rows - 1) >> 1;
  const allSyms = hexPolygonSymmetries(radius);
  const check = p.regions && p.regions.length
    ? (idx) => regionSymMatches(p, radius, allSyms[idx])
    : (idx) => arrowSymMatches(p, radius, allSyms[idx]);
  const hasRot60 = check(1);
  const hasRot120 = check(2);
  const hasRot180 = check(3);
  const mirrors = [6, 7, 8, 9, 10, 11].filter(check);
  if (hasRot60) return 'rot60';
  if (hasRot120 && mirrors.length >= 3) return 'd3';
  if (hasRot180 && mirrors.length >= 2) return 'double_mirror';
  if (hasRot120) return 'rot120';
  if (hasRot180) return 'rot180';
  if (mirrors.length >= 1) return 'mirror';
  return 'none';
}
