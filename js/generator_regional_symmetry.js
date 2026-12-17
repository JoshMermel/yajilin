// Symmetric regional layouts and orbit-preserving regional puzzle generator.
//
// Inspired by multiverse-star-battle's symmetric_generator.py: separates a board's symmetry into
//   1. a point symmetry (`sym`) inside a sub-board:
//        none, rot180, mirror (left<->right), hmirror (top<->bottom),
//        diagonal (main transpose), antidiagonal, double_mirror, double_diagonal, rot90
//   2. a translation tiling (`tile`) repeating that sub-board across the full board:
//        none, vsplit (2 vertical halves), hsplit (2 horizontal halves), quadrants (2x2 copies)
// Any compatible (sym, tile) pair works — including hybrids such as (mirror, vsplit), (rot180, hsplit),
// (diagonal, quadrants), (rot180, quadrants), (mirror, quadrants), etc.
//
// Also exports full-board symmetry maps (`fullSymOps`, `regionOrbits`) so exact-symmetry regional
// generation (symmetric regions + symmetric numbers/boxes/loop) can plug straight in later.
import { compile, initialState, solve, encodeSolution, decodeSolution, checkSolved, SHADED, LOOP, UNKNOWN, E_ON } from './logic.js';
import { solvedByRules, solvedByBeginnerRules, solvedByGeneratorRules, BEGINNER_UPTO } from './rating.js';
import { buildRegionalPuzzle, tightLoop, randomLoop, loopIsUnique, isUndecidedCell, _internals } from './generator.js';
import { symmetryOf } from './generator_symmetry.js';

const { gridNeighbours, undecidedScore, shuffle } = _internals;

export const POINT_SYMMETRIES = [
  'none', 'rot180', 'mirror', 'hmirror', 'diagonal', 'antidiagonal',
  'double_mirror', 'double_diagonal', 'rot90', 'octo',
];
export const TRANSLATIONS = ['none', 'vsplit', 'hsplit', 'quadrants'];
const SQUARE_ONLY = new Set(['diagonal', 'antidiagonal', 'double_diagonal', 'rot90', 'octo']);

/** Sub-board geometry, point-symmetry index maps on the sub-board, and translation copy offsets. */
export function symmetrySpec(rows, cols, sym = 'rot180', tile = 'none') {
  if (!POINT_SYMMETRIES.includes(sym)) throw new Error(`unknown symmetry "${sym}"`);
  if (!TRANSLATIONS.includes(tile)) throw new Error(`unknown translation "${tile}"`);
  if ((tile === 'vsplit' || tile === 'quadrants') && rows % 2) throw new Error(`${tile} requires even rows (got ${rows})`);
  if ((tile === 'hsplit' || tile === 'quadrants') && cols % 2) throw new Error(`${tile} requires even cols (got ${cols})`);
  const subR = tile === 'vsplit' || tile === 'quadrants' ? rows / 2 : rows;
  const subC = tile === 'hsplit' || tile === 'quadrants' ? cols / 2 : cols;
  if (SQUARE_ONLY.has(sym) && subR !== subC) throw new Error(`${sym} requires a square sub-board (got ${subR}x${subC})`);
  const copies = tile === 'none' ? [[0, 0]]
    : tile === 'vsplit' ? [[0, 0], [subR, 0]]
    : tile === 'hsplit' ? [[0, 0], [0, subC]]
    : [[0, 0], [0, subC], [subR, 0], [subR, subC]];
  const ops = pointSymOps(subR, subC, sym);
  return { rows, cols, sym, tile, subR, subC, copies, ops };
}

/** Group elements of point symmetry `sym` on an (R x C) grid, each an Int32Array mapping cell -> image. */
export function pointSymOps(R, C, sym) {
  const N = R * C;
  const mk = (fn) => Int32Array.from({ length: N }, (_, i) => { const [r, c] = fn((i / C) | 0, i % C); return r * C + c; });
  const id = mk((r, c) => [r, c]);
  if (sym === 'none') return [id];
  if (sym === 'rot180') return [id, mk((r, c) => [R - 1 - r, C - 1 - c])];
  if (sym === 'mirror') return [id, mk((r, c) => [r, C - 1 - c])];
  if (sym === 'hmirror') return [id, mk((r, c) => [R - 1 - r, c])];
  if (sym === 'diagonal') return [id, mk((r, c) => [c, r])];
  if (sym === 'antidiagonal') return [id, mk((r, c) => [C - 1 - c, R - 1 - r])];
  if (sym === 'double_mirror') return [
    id,
    mk((r, c) => [r, C - 1 - c]),
    mk((r, c) => [R - 1 - r, c]),
    mk((r, c) => [R - 1 - r, C - 1 - c]),
  ];
  if (sym === 'double_diagonal') return [
    id,
    mk((r, c) => [c, r]),
    mk((r, c) => [C - 1 - c, R - 1 - r]),
    mk((r, c) => [R - 1 - r, C - 1 - c]),
  ];
  if (sym === 'rot90') return [
    id,
    mk((r, c) => [c, R - 1 - r]),
    mk((r, c) => [R - 1 - r, C - 1 - c]),
    mk((r, c) => [C - 1 - c, r]),
  ];
  if (sym === 'octo') return [
    id,
    mk((r, c) => [c, R - 1 - r]),
    mk((r, c) => [R - 1 - r, C - 1 - c]),
    mk((r, c) => [C - 1 - c, r]),
    mk((r, c) => [r, C - 1 - c]),
    mk((r, c) => [R - 1 - r, c]),
    mk((r, c) => [c, r]),
    mk((r, c) => [C - 1 - c, R - 1 - r]),
  ];
  throw new Error(`unknown symmetry "${sym}"`);
}

/** Full-board symmetry ops (useful for exact-symmetry constraints on boxes/clues). */
export function fullSymOps(rows, cols, sym) {
  return pointSymOps(rows, cols, sym);
}

/** Group regions of `owner` into orbits under (sym, tile): every region mapped together across ops and translation copies. */
export function regionOrbits(rows, cols, owner, sym, tile = 'none') {
  const { subR, subC, copies, ops } = symmetrySpec(rows, cols, sym, tile);
  const nReg = Math.max(...owner) + 1;
  const firstCell = new Int32Array(nReg).fill(-1);
  for (let i = 0; i < owner.length; i++) if (firstCell[owner[i]] < 0) firstCell[owner[i]] = i;
  const seen = new Uint8Array(nReg);
  const orbits = [];
  for (let g = 0; g < nReg; g++) {
    if (seen[g] || firstCell[g] < 0) continue;
    const f = firstCell[g];
    const sr = ((f / cols) | 0) % subR, sc = (f % cols) % subC, subI = sr * subC + sc;
    const set = new Set();
    for (const [dr, dc] of copies) {
      for (const op of ops) {
        const j = op[subI];
        const jr = ((j / subC) | 0) + dr, jc = (j % subC) + dc;
        set.add(owner[jr * cols + jc]);
      }
    }
    const orb = [...set].sort((a, b) => a - b);
    for (const h of orb) seen[h] = 1;
    orbits.push(orb);
  }
  return orbits;
}

/** Verify both layout symmetry AND exact clue symmetry: every region in an orbit has the same shown number (or all blank). */
export function verifyExactClueSymmetry(puzzle, sym, tile = 'none') {
  const { rows, cols, regions, clues } = puzzle;
  if (!regions || !verifyLayoutSymmetry(rows, cols, regions, sym, tile)) return false;
  const clueByReg = new Map();
  for (const cl of clues) clueByReg.set(regions[cl.r * cols + cl.c], cl.n);
  for (const orb of regionOrbits(rows, cols, regions, sym, tile)) {
    const has = clueByReg.has(orb[0]);
    const val = clueByReg.get(orb[0]);
    for (const g of orb) {
      if (clueByReg.has(g) !== has) return false;
      if (has && clueByReg.get(g) !== val) return false;
    }
  }
  return true;
}

/**
 * Generate a unique independent-box loop whose boxes are invariant under `(sym, tile)`.
 * Supports:
 *   - Point symmetries: rot180 (any size), mirror / hmirror (even side), rot90 (even >= 10 or odd >= 7)
 *   - Translation clones: vsplit / hsplit (even side; periodic box positions, single non-periodic loop!)
 * Note: exact diagonal / double_diagonal independent-box loops are mathematically impossible for N >= 6
 * (the N - 2 forced diagonal boxes create a degree-2 staircase wall that disconnects the loop).
 */
export function exactSymmetricLoop(rows, cols, sym, tile, rng, { budgetMs = 4000 } = {}) {
  const t0 = Date.now(), N = rows * cols;
  const { subR, subC, copies, ops } = symmetrySpec(rows, cols, sym, tile);

  // Fast path via tightLoop for 2-fold point symmetries without translation (rot180, mirror, hmirror)
  if (tile === 'none' && (sym === 'rot180' || sym === 'mirror' || sym === 'hmirror')) {
    const symObj = sym === 'hmirror'
      ? { name: 'hmirror', order: 2, map: pointSymOps(rows, cols, 'hmirror')[1] }
      : symmetryOf(sym, rows, cols);
    while (Date.now() - t0 < budgetMs) {
      const loop = tightLoop(rows, cols, rng, {
        startDensity: 0.18 + rng() * 0.06, clump: 0.6, independent: true, symmetric: symObj,
        maxIters: 600, budgetMs: Math.min(800, budgetMs - (Date.now() - t0)),
      });
      if (loop && [...Array(N).keys()].every((i) => loop.holes[i] === loop.holes[symObj.map[i]])) return loop;
    }
    return null;
  }

  // Orbit-sampling + exact loop oracle for 4-fold (rot90) and periodic twin halves (vsplit / hsplit)
  const fullOrb = (i) => {
    const sr = ((i / cols) | 0) % subR, sc = (i % cols) % subC, subI = sr * subC + sc;
    const out = new Set();
    for (const [dr, dc] of copies) {
      for (const op of ops) {
        const j = op[subI];
        out.add((((j / subC) | 0) + dr) * cols + ((j % subC) + dc));
      }
    }
    return [...out];
  };
  const seen = new Uint8Array(N), orbits = [];
  for (let i = 0; i < N; i++) {
    if (seen[i]) continue;
    const orb = fullOrb(i);
    for (const j of orb) seen[j] = 1;
    // Skip any orbit containing two orthogonally adjacent cells (boxes cannot touch!)
    if (orb.some((a) => orb.some((b) => a !== b && gridNeighbours(rows, cols, a).includes(b)))) continue;
    orbits.push(orb);
  }
  const color = (i) => (((i / cols) | 0) + (i % cols)) & 1;
  const totalDiff = Array.from({ length: N }, (_, i) => (color(i) === 0 ? 1 : -1)).reduce((a, b) => a + b, 0);
  const loopOracle = (holes) => {
    const clues = [];
    for (let i = 0; i < N; i++) if (holes[i]) clues.push({ r: (i / cols) | 0, c: i % cols, d: 1, n: -1 });
    const P = compile({ name: 'loop', rows, cols, clues });
    const st = initialState(P);
    for (let i = 0; i < N; i++) if (!holes[i]) st.cell[i] = LOOP;
    return solve(P, { limit: 2, maxNodes: 15000, state: st });
  };
  const goalMin = sym === 'rot90' ? (rows >= 10 ? 16 : 12) : Math.round(N * 0.16);
  const goalMax = sym === 'rot90' ? (rows >= 10 ? 20 : 17) : Math.round(N * 0.28);

  while (Date.now() - t0 < budgetMs) {
    const holes = new Uint8Array(N);
    let cnt = 0;
    if (tile === 'none' && (sym === 'rot90' || sym === 'rot180') && rows % 2 && cols % 2) {
      holes[((rows - 1) / 2) * cols + ((cols - 1) / 2)] = 1;
      cnt = 1;
    }
    for (const orb of shuffle(orbits.slice(), rng)) {
      if (cnt + orb.length > goalMax) continue;
      if (orb.some((j) => holes[j] || gridNeighbours(rows, cols, j).some((nb) => holes[nb]))) continue;
      for (const j of orb) holes[j] = 1;
      cnt += orb.length;
      if (cnt >= goalMin && rng() < 0.4) break;
    }
    if (cnt < goalMin) continue;
    let bal = 0;
    for (let i = 0; i < N; i++) if (holes[i]) bal += color(i) === 0 ? 1 : -1;
    if (bal !== totalDiff) continue;
    let dead = false;
    for (let i = 0; i < N && !dead; i++) if (!holes[i] && gridNeighbours(rows, cols, i).filter((j) => !holes[j]).length < 2) dead = true;
    if (dead) continue;
    const r = loopOracle(holes);
    if (!r.exceeded && r.count === 1) {
      const e = Int8Array.from({ length: 2 * N }, (_, x) => (r.solutions[0].e[x] === E_ON ? 1 : 0));
      return { holes, edges: e };
    }
  }
  return null;
}

const subNbrs = (R, C, i) => {
  const r = (i / C) | 0, c = i % C, out = [];
  if (r > 0) out.push(i - C);
  if (r < R - 1) out.push(i + C);
  if (c > 0) out.push(i - 1);
  if (c < C - 1) out.push(i + 1);
  return out;
};

/** Region ids in reading order of their first cell. */
export function renumberRegions(owner) {
  const map = new Map(), out = new Int16Array(owner.length);
  for (let i = 0; i < owner.length; i++) {
    const g = owner[i];
    if (!map.has(g)) map.set(g, map.size);
    out[i] = map.get(g);
  }
  return out;
}

/** Check whether a set of cells is 4-connected on an (R x C) grid. */
function isConnected(R, C, cells) {
  if (cells.length <= 1) return cells.length === 1;
  const set = new Set(cells);
  const seen = new Set([cells[0]]);
  const stack = [cells[0]];
  while (stack.length) {
    const i = stack.pop();
    for (const j of subNbrs(R, C, i)) if (set.has(j) && !seen.has(j)) { seen.add(j); stack.push(j); }
  }
  return seen.size === cells.length;
}

/**
 * Verify that `owner` is a valid symmetric regional layout for (sym, tile):
 *   - every region is non-empty and 4-connected
 *   - every translation copy has the exact same region partition (distinct region ids per copy)
 *   - inside every copy, every point-symmetry op maps regions bijectively onto regions
 */
export function verifyLayoutSymmetry(rows, cols, owner, sym = 'rot180', tile = 'none') {
  const { subR, subC, copies, ops } = symmetrySpec(rows, cols, sym, tile);
  const N = rows * cols;
  if (owner.length !== N) return false;
  const byReg = new Map();
  for (let i = 0; i < N; i++) {
    const g = owner[i];
    if (g < 0) return false;
    if (!byReg.has(g)) byReg.set(g, []);
    byReg.get(g).push(i);
  }
  for (const cells of byReg.values()) if (!isConnected(rows, cols, cells)) return false;

  // Check each copy stays strictly within its own sub-board and matches copy 0 via a bijection of region ids
  const copy0 = new Int16Array(subR * subC);
  for (let r = 0; r < subR; r++) for (let c = 0; c < subC; c++) copy0[r * subC + c] = owner[r * cols + c];
  const copy0Set = new Set(copy0);
  for (let ci = 0; ci < copies.length; ci++) {
    const [dr, dc] = copies[ci];
    const map0ToK = new Map(), mapKTo0 = new Map();
    for (let r = 0; r < subR; r++) {
      for (let c = 0; c < subC; c++) {
        const g0 = copy0[r * subC + c];
        const gk = owner[(r + dr) * cols + (c + dc)];
        if (ci > 0 && copy0Set.has(gk)) return false;                 // copies must use distinct region ids
        if (map0ToK.has(g0) && map0ToK.get(g0) !== gk) return false;
        if (mapKTo0.has(gk) && mapKTo0.get(gk) !== g0) return false;
        map0ToK.set(g0, gk); mapKTo0.set(gk, g0);
      }
    }
  }

  // Check point symmetry inside copy 0 (which implies all copies by congruence)
  for (const op of ops) {
    const map = new Map();
    for (let i = 0; i < subR * subC; i++) {
      const a = copy0[i], b = copy0[op[i]];
      if (map.has(a) && map.get(a) !== b) return false;
      map.set(a, b);
    }
  }
  return true;
}

/**
 * Reject rot90 layouts whose center forms a swastika or mirror-swastika (chiral 4-armed pinwheel):
 *  - Even N: central '+' wall spokes turning asymmetrically at step 1 or 2 from center, OR a chiral shared central region.
 *  - Odd N: a chiral shared central region (not equal to its own left-right reflection).
 */
export function isSwastikaCenter(rows, cols, owner) {
  if (rows !== cols || rows < 4) return false;
  const N = rows;
  const at = (r, c) => owner[r * cols + c];
  const vWall = (r, c) => at(r, c - 1) !== at(r, c);
  const hWall = (r, c) => at(r - 1, c) !== at(r, c);
  if (N % 2 === 0) {
    const m = N / 2;
    const g0 = at(m - 1, m - 1);
    const sharedCenter = at(m - 1, m) === g0 && at(m, m - 1) === g0 && at(m, m) === g0;
    if (!sharedCenter) {
      if (vWall(m - 1, m) && hWall(m - 1, m - 1) !== hWall(m - 1, m)) return true;
      if (m >= 3 && vWall(m - 1, m) && vWall(m - 2, m) && hWall(m - 2, m - 1) !== hWall(m - 2, m)) return true;
    } else {
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          if (at(r, c) === g0 && at(r, N - 1 - c) !== g0) return true;
        }
      }
      if (m >= 3 && vWall(m - 2, m) && hWall(m - 2, m - 1) !== hWall(m - 2, m)) return true;
    }
    return false;
  }
  const mid = (N - 1) / 2;
  const g0 = at(mid, mid);
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (at(r, c) === g0 && at(r, N - 1 - c) !== g0) return true;
    }
  }
  return false;
}

/**
 * Classify a regional puzzle's layout into its canonical symmetry bucket (merging orientation
 * equivalents: vmirror/hmirror -> mirror, vsplit/hsplit -> halves, main/anti diagonal -> diagonal).
 */
export function classifyRegionalSymmetry(rows, cols, owner) {
  const ok = (sym, tile) => {
    try { return verifyLayoutSymmetry(rows, cols, owner, sym, tile); }
    catch { return false; }
  };
  if (ok('none', 'quadrants')) {
    if (ok('diagonal', 'quadrants') || ok('antidiagonal', 'quadrants') || ok('double_diagonal', 'quadrants') || ok('octo', 'quadrants')) return 'diagonal+quadrants';
    if (ok('mirror', 'quadrants') || ok('hmirror', 'quadrants') || ok('double_mirror', 'quadrants')) return 'mirror+quadrants';
    if (ok('rot180', 'quadrants') || ok('rot90', 'quadrants')) return 'rot180+quadrants';
    return 'quadrants';
  }
  for (const tile of ['vsplit', 'hsplit']) {
    if (!ok('none', tile)) continue;
    if (ok('mirror', tile) || ok('hmirror', tile) || ok('double_mirror', tile)) return 'mirror+halves';
    if (ok('rot180', tile)) return 'rot180+halves';
    return 'halves';
  }
  if (ok('octo', 'none')) return 'octo';
  if (ok('rot90', 'none')) return 'rot90';
  if (ok('double_mirror', 'none')) return 'double_mirror';
  if (ok('double_diagonal', 'none')) return 'double_diagonal';
  if (ok('diagonal', 'none') || ok('antidiagonal', 'none')) return 'diagonal';
  if (ok('mirror', 'none') || ok('hmirror', 'none')) return 'mirror';
  if (ok('rot180', 'none')) return 'rot180';
  return 'other';
}

/**
 * Generate a connected symmetric layout on a single (R x C) sub-board under point symmetry `sym`.
 * Every fixed point (cell mapped to itself by any non-identity op) is pre-assigned to a self-symmetric
 * straddle seed before simultaneous orbit flood-fill runs, preventing fixed-point collisions.
 */
function buildSubBoardLayout(R, C, sym, rng, { avg = 4.5, min = 2, max = 8, straddleProb = 0.65 } = {}) {
  const N = R * C;
  const ops = pointSymOps(R, C, sym);
  const G = ops.length;
  const owner = new Int16Array(N).fill(-1);
  // regionMap[g][k] = the region id that ops[k] maps region g to
  const regionMap = [];
  const size = [];
  const free = (i) => owner[i] < 0;

  // Add one self-symmetric region (invariant under a subgroup H <= G) plus its distinct G-images.
  // `seedCells` must be connected and invariant under every op that fixes it as a set; all G-images must be
  // either identical to `seedCells` or completely disjoint and free.
  const addSeedOrbit = (seedCells) => {
    const baseSet = new Set(seedCells);
    const images = [];
    const imgKey = (arr) => [...arr].sort((a, b) => a - b).join(',');
    const keyToIdx = new Map();
    const opToImgIdx = new Array(G);
    for (let k = 0; k < G; k++) {
      const img = [...new Set(seedCells.map((i) => ops[k][i]))];
      const key = imgKey(img);
      if (!keyToIdx.has(key)) {
        // verify disjoint from all previous distinct images and all cells free
        for (const prev of images) for (const x of img) if (prev.includes(x)) return false;
        for (const x of img) if (!free(x)) return false;
        keyToIdx.set(key, images.length);
        images.push(img);
      }
      opToImgIdx[k] = keyToIdx.get(key);
    }
    const baseId = regionMap.length;
    const ids = images.map((_, m) => baseId + m);
    for (let m = 0; m < images.length; m++) {
      // find some op `k0` that maps image 0 -> image m
      const k0 = opToImgIdx.indexOf(m);
      const repCell = images[0][0];
      const mapRow = new Array(G);
      for (let k = 0; k < G; k++) {
        // ops[k](images[m]) = ops[k](ops[k0](images[0]))
        const target = ops[k][ops[k0][repCell]];
        const tIdx = images.findIndex((arr) => arr.includes(target));
        mapRow[k] = ids[tIdx];
      }
      regionMap.push(mapRow);
      size.push(0);
    }
    for (let m = 0; m < images.length; m++) {
      const id = ids[m];
      for (const x of images[m]) { owner[x] = id; size[id]++; }
    }
    void baseSet;
    return true;
  };

  // --- Step 1: Pre-seed all fixed points (cells with ops[k][i] === i for some k > 0) ---
  // Also optionally plant 1-2 extra straddle seeds across reflection axes even when there are no
  // fixed-point cells (e.g. even-column mirror: pairs {(r, C/2-1), (r, C/2)}).
  const fixedMask = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    for (let k = 1; k < G; k++) if (ops[k][i] === i) { fixedMask[i] = 1; break; }
  }

  // Helper: grow a contiguous chain of fixed-point cells (for odd mirror/hmirror/double_mirror midlines)
  const seedAxisRun = (axisCells, desiredChunks) => {
    const remaining = axisCells.filter((i) => free(i));
    if (!remaining.length) return;
    // Partition axisCells into `chunks` contiguous runs (each self-symmetric under the axis's mirror)
    const chunks = Math.max(1, Math.min(desiredChunks, remaining.length));
    const cuts = [0];
    if (chunks > 1) {
      const inner = shuffle(Array.from({ length: remaining.length - 1 }, (_, t) => t + 1), rng).slice(0, chunks - 1).sort((a, b) => a - b);
      cuts.push(...inner);
    }
    cuts.push(remaining.length);
    for (let c = 0; c < cuts.length - 1; c++) {
      const run = remaining.slice(cuts[c], cuts[c + 1]);
      if (run.length && isConnected(R, C, run)) addSeedOrbit(run);
      else for (const x of run) if (free(x)) addSeedOrbit([x]);
    }
  };

  // Centre fixed point (odd R & odd C for rot180, rot90, double_mirror, double_diagonal)
  if (R % 2 === 1 && C % 2 === 1 && sym !== 'none' && sym !== 'mirror' && sym !== 'hmirror' && sym !== 'diagonal' && sym !== 'antidiagonal') {
    const mid = ((R - 1) / 2) * C + ((C - 1) / 2);
    if (free(mid)) {
      // Build a small connected self-symmetric center seed: either the center cell alone or center + its 4 arms
      const arms = [mid, ...subNbrs(R, C, mid)];
      if (rng() < 0.45 && arms.length <= max) addSeedOrbit(arms);
      else addSeedOrbit([mid]);
    }
  }

  // Reflection axes with fixed-point cells
  if (sym === 'mirror' && C % 2 === 1) {
    const col = Array.from({ length: R }, (_, r) => r * C + ((C - 1) / 2));
    seedAxisRun(col, Math.max(1, Math.round(R / Math.max(2, avg * 0.8))));
  } else if (sym === 'hmirror' && R % 2 === 1) {
    const row = Array.from({ length: C }, (_, c) => ((R - 1) / 2) * C + c);
    seedAxisRun(row, Math.max(1, Math.round(C / Math.max(2, avg * 0.8))));
  } else if (sym === 'double_mirror') {
    if (C % 2 === 1) {
      const half = Math.floor(R / 2);
      const top = Array.from({ length: half }, (_, r) => r * C + ((C - 1) / 2));
      if (top.length) seedAxisRun(top, Math.max(1, Math.round(top.length / 2.5)));
    }
    if (R % 2 === 1) {
      const half = Math.floor(C / 2);
      const left = Array.from({ length: half }, (_, c) => ((R - 1) / 2) * C + c);
      if (left.length) seedAxisRun(left, Math.max(1, Math.round(left.length / 2.5)));
    }
  } else if (sym === 'diagonal' || sym === 'antidiagonal' || sym === 'double_diagonal' || sym === 'octo') {
    // Diagonal cells (k, k) don't touch orthogonally: pair adjacent diagonal cells into connected
    // self-symmetric 2x2 blocks {(k,k),(k,k+1),(k+1,k),(k+1,k+1)} often so the diagonal takes fewer
    // regions and leaves room for off-diagonal twin pairs!
    if (sym === 'octo' && R % 2 === 1) {
      const half = Math.floor(R / 2);
      const top = Array.from({ length: half }, (_, r) => r * C + ((C - 1) / 2));
      if (top.length) seedAxisRun(top, Math.max(1, Math.round(top.length / 2.5)));
    }
    if (sym === 'octo' && R % 2 === 0 && rng() < 0.6 && max >= 4) {
      const m = R / 2;
      addSeedOrbit([(m - 1) * C + (m - 1), (m - 1) * C + m, m * C + (m - 1), m * C + m]);
    }
    const diagCells = sym === 'antidiagonal'
      ? Array.from({ length: R }, (_, k) => k * C + (C - 1 - k))
      : Array.from({ length: R }, (_, k) => k * C + k);
    const limit = (sym === 'double_diagonal' || sym === 'octo') ? Math.floor(R / 2) : R;
    for (let k = 0; k < limit; k++) {
      const cell = diagCells[k];
      if (!free(cell)) continue;
      if (k + 1 < limit && free(diagCells[k + 1]) && rng() < 0.6 && max >= 4) {
        const r0 = (cell / C) | 0, c0 = cell % C;
        const r1 = (diagCells[k + 1] / C) | 0, c1 = diagCells[k + 1] % C;
        const blk = [r0 * C + c0, r0 * C + c1, r1 * C + c0, r1 * C + c1];
        if (blk.every(free) && addSeedOrbit(blk)) { k++; continue; }
      }
      addSeedOrbit([cell]);
    }
    if (sym === 'double_diagonal') {
      // Anti-diagonal cells too (their orbit under double_diagonal covers both halves)
      for (let k = 0; k < Math.floor(R / 2); k++) {
        const cell = k * C + (C - 1 - k);
        if (free(cell)) addSeedOrbit([cell]);
      }
    }
  }

  // Catch any remaining fixed point just in case
  for (let i = 0; i < N; i++) if (fixedMask[i] && free(i)) addSeedOrbit([i]);

  // Optional even-axis straddle seeds (e.g. a region crossing the center seam on even mirror/rot180)
  if (rng() < straddleProb) {
    if (sym === 'mirror' && C % 2 === 0) {
      const rowsOrder = shuffle([...Array(R).keys()], rng);
      const count = 1 + ((rng() * Math.min(2, Math.floor(R / 3))) | 0);
      for (let t = 0; t < count && t < rowsOrder.length; t++) {
        const r = rowsOrder[t];
        addSeedOrbit([r * C + C / 2 - 1, r * C + C / 2]);
      }
    } else if (sym === 'hmirror' && R % 2 === 0) {
      const colsOrder = shuffle([...Array(C).keys()], rng);
      const count = 1 + ((rng() * Math.min(2, Math.floor(C / 3))) | 0);
      for (let t = 0; t < count && t < colsOrder.length; t++) {
        const c = colsOrder[t];
        addSeedOrbit([(R / 2 - 1) * C + c, (R / 2) * C + c]);
      }
    } else if ((sym === 'rot180' || sym === 'rot90' || sym === 'double_mirror') && R % 2 === 0 && C % 2 === 0) {
      const r0 = R / 2 - 1, c0 = C / 2 - 1;
      const box = [r0 * C + c0, r0 * C + c0 + 1, (r0 + 1) * C + c0, (r0 + 1) * C + c0 + 1];
      if (box.every(free) && max >= 4) addSeedOrbit(box);
    }
  }

  // --- Step 2: Plant regular orbit seeds on remaining free non-fixed cells ---
  const targetRegions = Math.max(regionMap.length + (G <= 2 ? 2 : 0), Math.round(N / avg));
  const seedRegular = () => {
    const cand = [];
    for (let i = 0; i < N; i++) {
      if (!free(i) || fixedMask[i]) continue;
      // verify full orbit is free and distinct
      const orb = new Set();
      let ok = true;
      for (let k = 0; k < G; k++) { const j = ops[k][i]; if (!free(j)) { ok = false; break; } orb.add(j); }
      if (ok && orb.size === G) cand.push(i);
    }
    if (!cand.length) return false;
    return addSeedOrbit([cand[(rng() * cand.length) | 0]]);
  };
  while (regionMap.length < targetRegions) if (!seedRegular()) break;

  // --- Step 3: Simultaneous symmetric flood-fill ---
  // Try adding frontier cell `j` (and its simultaneous G-images) to region `g` (and its G-images).
  const canAssignCell = (g, j) => {
    const assigns = new Map();
    for (let k = 0; k < G; k++) {
      const cell = ops[k][j];
      const reg = regionMap[g][k];
      if (!free(cell)) return null;
      if (assigns.has(cell) && assigns.get(cell) !== reg) return null;
      assigns.set(cell, reg);
    }
    // Check size caps for every affected region
    const delta = new Map();
    for (const reg of assigns.values()) delta.set(reg, (delta.get(reg) || 0) + 1);
    for (const [reg, d] of delta) if (size[reg] + d > max) return null;
    return assigns;
  };

  let guard = 0;
  const targetCap = Math.min(max, Math.max(min + 1, Math.round(avg) + 2));
  while (owner.some((v) => v < 0) && guard++ < 50000) {
    // One representative per region orbit
    const reps = [];
    for (let g = 0; g < regionMap.length; g++) {
      if (Math.min(...regionMap[g]) !== g) continue;
      if (size[g] < (rng() < 0.2 ? max : targetCap)) reps.push(g);
    }
    let moved = false;
    for (const g of shuffle(reps, rng)) {
      const fr = [];
      for (let i = 0; i < N; i++) {
        if (owner[i] !== g) continue;
        for (const j of subNbrs(R, C, i)) if (free(j)) fr.push(j);
      }
      if (!fr.length) continue;
      for (const j of shuffle([...new Set(fr)], rng)) {
        const assigns = canAssignCell(g, j);
        if (!assigns) continue;
        for (const [cell, reg] of assigns) { owner[cell] = reg; size[reg]++; }
        moved = true;
        break;
      }
      if (moved) break;
    }
    if (!moved) {
      // Relax size cap slightly or seed a new orbit
      let relaxed = false;
      for (let g = 0; g < regionMap.length && !relaxed; g++) {
        if (Math.min(...regionMap[g]) !== g) continue;
        for (let i = 0; i < N && !relaxed; i++) {
          if (owner[i] !== g) continue;
          for (const j of subNbrs(R, C, i)) {
            if (!free(j)) continue;
            // allow up to max + 2 during cleanup so no cells stay unassigned
            const assigns = new Map(), regAdd = new Map();
            let ok = true;
            for (let k = 0; k < G; k++) {
              const cell = ops[k][j], reg = regionMap[g][k];
              if (!free(cell) || (assigns.has(cell) && assigns.get(cell) !== reg)) { ok = false; break; }
              if (!assigns.has(cell)) {
                assigns.set(cell, reg);
                const nextSz = size[reg] + (regAdd.get(reg) || 0) + 1;
                if (nextSz > max + 2) { ok = false; break; }
                regAdd.set(reg, (regAdd.get(reg) || 0) + 1);
              }
            }
            if (ok) {
              for (const [cell, reg] of assigns) { owner[cell] = reg; size[reg]++; }
              relaxed = true; break;
            }
          }
        }
      }
      if (!relaxed && !seedRegular()) break;
    }
  }

  // --- Step 4: Merge any 1-cell orphan regions symmetrically into a neighbouring region ---
  for (let pass = 0; pass < 3; pass++) {
    let mergedAny = false;
    for (let g = 0; g < regionMap.length; g++) {
      if (size[g] !== 1 || Math.min(...regionMap[g]) !== g) continue;
      const cell = owner.indexOf(g);
      if (cell < 0) continue;
      // Find neighbouring region `to` such that merging orb(g) -> orb(to) preserves symmetry & doesn't self-collide
      const nbrRegs = [...new Set(subNbrs(R, C, cell).map((j) => owner[j]).filter((h) => h >= 0 && h !== g))]
        .sort((a, b) => size[a] - size[b]);
      for (const to of nbrRegs) {
        const assigns = new Map();
        let ok = true;
        for (let k = 0; k < G; k++) {
          const cImg = ops[k][cell], toImg = regionMap[to][k];
          if (assigns.has(cImg) && assigns.get(cImg) !== toImg) { ok = false; break; }
          assigns.set(cImg, toImg);
        }
        if (!ok) continue;
        for (const [cImg, toImg] of assigns) {
          const old = owner[cImg];
          size[old]--; owner[cImg] = toImg; size[toImg]++;
        }
        mergedAny = true;
        break;
      }
    }
    if (!mergedAny) break;
  }

  return renumberRegions(owner);
}

/**
 * Generate a symmetric regional layout (Int16Array of region ids 0..k-1) on a (rows x cols) board
 * for any compatible (sym, tile) pair. Guarantees connectivity, symmetry, and no 1-cell orphans.
 */
export function symmetricRegionalLayout(rows, cols, rng, {
  sym = 'rot180', tile = 'none', avg = 4.5, min = 2, max = 8, straddleProb = 0.65, retries = 80, allowSwastika = false,
} = {}) {
  const spec = symmetrySpec(rows, cols, sym, tile);
  const { subR, subC, copies } = spec;
  for (let attempt = 0; attempt < retries; attempt++) {
    const subOwner = buildSubBoardLayout(subR, subC, sym, rng, { avg, min, max, straddleProb });
    const subRegs = Math.max(...subOwner) + 1;
    // Tile across all translation copies with distinct region ids per copy
    const owner = new Int16Array(rows * cols);
    copies.forEach(([dr, dc], ci) => {
      const off = ci * subRegs;
      for (let r = 0; r < subR; r++) {
        for (let c = 0; c < subC; c++) {
          owner[(r + dr) * cols + (c + dc)] = subOwner[r * subC + c] + off;
        }
      }
    });
    const final = renumberRegions(owner);
    // Reject layouts with 1-cell orphans, swastika rot90 centers, or broken symmetry
    const counts = new Int16Array(Math.max(...final) + 1);
    for (const g of final) counts[g]++;
    if (counts.some((n) => n < Math.min(2, min))) continue;
    if (sym === 'rot90' && tile === 'none' && !allowSwastika && isSwastikaCenter(rows, cols, final)) continue;
    if (verifyLayoutSymmetry(rows, cols, final, sym, tile)) return final;
  }
  throw new Error(`failed to build valid (${sym}, ${tile}) layout on ${rows}x${cols}`);
}

/** Would region g stay 4-connected if all cells in `removing` left it? */
function regionStaysConnected(rows, cols, owner, g, removing) {
  const members = [];
  for (let i = 0; i < owner.length; i++) if (owner[i] === g && !removing.has(i)) members.push(i);
  if (members.length < 2) return false;
  return isConnected(rows, cols, members);
}

const checkRules = (P, upto) => (upto === BEGINNER_UPTO ? solvedByBeginnerRules(P) : solvedByGeneratorRules(P, upto));

/**
 * Generate a uniquely solvable, rule-solvable Regional Yajilin puzzle whose region layout strictly
 * obeys `(sym, tile)` while numbers/boxes/loop stay asymmetric (or pass `loop` + `symNumbers: true`
 * later for exact regional symmetry!).
 *
 * Uses an orbit-preserving hill-climb: every candidate move shifts a border cell AND all its
 * symmetric + translation images simultaneously, keeping the layout 100% symmetric at every step.
 * Blank regions are never merged during pruning so the symmetric region artwork stays intact.
 */
export function generateSymmetricRegional(rows, cols, rng, {
  sym = 'rot180', tile = 'none', density = 0.22, avgSize = 4.5, maxSize = 8,
  minNumbered = 0.25, symNumbers = false, exactSym = false, loop: presetLoop = null,
  upto, maxIter = 2500, stallLimit = null, restarts = 40, name = 'gen', budgetMs = 30000, verbose = false,
} = {}) {
  const t0 = Date.now();
  const N = rows * cols;
  const spec = symmetrySpec(rows, cols, sym, tile);
  const { subR, subC, copies, ops } = spec;
  const G = ops.length;
  const groupOrder = G * copies.length;
  const keepSymNumbers = symNumbers || exactSym;
  // Higher-symmetry layouts have fewer independent degrees of freedom per loop, so restart sooner on a stall
  const maxStall = stallLimit ?? Math.max(60, Math.round(420 / Math.max(1, groupOrder / 2)));

  // Map a full-board cell `i` to all its images under (point symmetry ops x translation copies).
  // Returns array of { cell, copyIdx, opIdx } in canonical order.
  const fullOrbitOf = (i) => {
    const r = (i / cols) | 0, c = i % cols;
    const sr = r % subR, sc = c % subC;
    const subI = sr * subC + sc;
    const out = [];
    for (let ci = 0; ci < copies.length; ci++) {
      const [dr, dc] = copies[ci];
      for (let k = 0; k < G; k++) {
        const subJ = ops[k][subI];
        const jr = ((subJ / subC) | 0) + dr, jc = (subJ % subC) + dc;
        out.push(jr * cols + jc);
      }
    }
    return out;
  };

  for (let restart = 0; restart < restarts && Date.now() - t0 < budgetMs; restart++) {
    let loop = presetLoop;
    if (!loop) {
      if (exactSym) {
        loop = exactSymmetricLoop(rows, cols, sym, tile, rng, { budgetMs: Math.min(2500, budgetMs - (Date.now() - t0)) });
      } else if (N >= 64) {
        for (let tries = 0; tries < 20 && !loop && Date.now() - t0 < budgetMs; tries++) {
          loop = tightLoop(rows, cols, rng, {
            startDensity: Math.min(density, 0.24), clump: 1, independent: true,
            maxIters: 6 * N + 200, budgetMs: Math.min(2500, budgetMs - (Date.now() - t0)),
          });
        }
      } else {
        for (let tries = 0; tries < 15000 && !loop && Date.now() - t0 < budgetMs; tries++) {
          const cand = randomLoop(rows, cols, rng, { density, clump: 1, independent: true });
          if (cand && loopIsUnique(rows, cols, cand.holes)) loop = cand;
        }
      }
    }
    if (!loop) continue;

    let owner;
    try {
      owner = symmetricRegionalLayout(rows, cols, rng, { sym, tile, avg: avgSize, max: maxSize });
    } catch { continue; }

    const nReg = Math.max(...owner) + 1;
    const size = new Int16Array(nReg);
    for (const g of owner) size[g]++;
    const numbered = new Uint8Array(nReg).fill(1);

    const evaluate = () => {
      const P = buildRegionalPuzzle(rows, cols, loop, owner, numbered, name);
      const r = checkRules(P, upto);
      return { P, r, u: r.solved ? 0 : undecidedScore(P, r.state) + 0.001 };
    };

    let cur = evaluate(), iter = 0, bestU = cur.u, stalled = 0;
    const dist = (a, b) => Math.abs(((a / cols) | 0) - ((b / cols) | 0)) + Math.abs((a % cols) - (b % cols));

    // Orbit-preserving hill-climb: pick a border cell `x` and neighbour `y` (owner[y] !== owner[x]) in the same copy,
    // and move the entire orbit of `x` into the corresponding orbit of `owner[y]`.
    for (; iter < maxIter && cur.u > 0 && stalled < maxStall && Date.now() - t0 < budgetMs; iter++) {
      const temp = 0.6 * (1 - iter / maxIter) + 0.05;
      const und = [];
      for (let i = 0; i < N; i++) if (isUndecidedCell(cur.P, cur.r.state, i)) und.push(i);
      const target = und.length ? und[(rng() * und.length) | 0] : (rng() * N) | 0;
      const moves = [];
      for (let radius = 2; radius <= 6 && !moves.length; radius++) {
        for (let i = 0; i < N; i++) {
          if (dist(i, target) > radius || size[owner[i]] < 3) continue;
          const ci = ((i / cols) | 0) < subR ? 0 : 1, cj = (i % cols) < subC ? 0 : 1;
          for (const j of gridNeighbours(rows, cols, i)) {
            if (owner[j] === owner[i] || size[owner[j]] >= maxSize) continue;
            // keep border moves strictly inside the same translation copy so copies stay disjoint!
            const nci = ((j / cols) | 0) < subR ? 0 : 1, ncj = (j % cols) < subC ? 0 : 1;
            if ((tile === 'vsplit' || tile === 'quadrants') && ci !== nci) continue;
            if ((tile === 'hsplit' || tile === 'quadrants') && cj !== ncj) continue;
            moves.push([i, j]);
          }
        }
      }
      if (!moves.length) break;
      const [x, y] = moves[(rng() * moves.length) | 0];
      const orbX = fullOrbitOf(x), orbY = fullOrbitOf(y);

      // Build simultaneous cell reassignments: orbX[m] moves from owner[orbX[m]] -> owner[orbY[m]]
      const changes = new Map();
      let valid = true;
      for (let m = 0; m < orbX.length; m++) {
        const cx = orbX[m], cy = orbY[m];
        const fromG = owner[cx], toG = owner[cy];
        if (fromG === toG) { valid = false; break; }
        if (changes.has(cx) && changes.get(cx) !== toG) { valid = false; break; }
        changes.set(cx, toG);
      }
      if (!valid || !changes.size) { stalled++; continue; }

      // Check size bounds and connectivity of every affected source region
      const byFrom = new Map(), byTo = new Map();
      for (const [cx, toG] of changes) {
        const fromG = owner[cx];
        if (!byFrom.has(fromG)) byFrom.set(fromG, new Set());
        byFrom.get(fromG).add(cx);
        byTo.set(toG, (byTo.get(toG) || 0) + 1);
      }
      for (const [fromG, rem] of byFrom) {
        if (size[fromG] - rem.size < 2) { valid = false; break; }
        // Don't check connectivity if another cell is simultaneously joining fromG; reject such swaps for simplicity
        if (byTo.has(fromG)) { valid = false; break; }
        if (!regionStaysConnected(rows, cols, owner, fromG, rem)) { valid = false; break; }
      }
      if (!valid) { stalled++; continue; }
      for (const [toG, add] of byTo) if (size[toG] + add > maxSize) { valid = false; break; }
      if (!valid) { stalled++; continue; }

      // Apply orbit move
      const prev = [];
      for (const [cx, toG] of changes) {
        const fromG = owner[cx];
        prev.push([cx, fromG, toG]);
        owner[cx] = toG; size[fromG]--; size[toG]++;
      }
      if (sym === 'rot90' && tile === 'none' && isSwastikaCenter(rows, cols, owner)) {
        for (const [cx, fromG, toG] of prev) { owner[cx] = fromG; size[fromG]++; size[toG]--; }
        stalled++;
        continue;
      }
      const next = evaluate();
      if (next.u <= cur.u || rng() < Math.exp(-(next.u - cur.u) / temp)) {
        cur = next;
        if (cur.u < bestU) { bestU = cur.u; stalled = 0; } else stalled++;
      } else {
        for (const [cx, fromG, toG] of prev) { owner[cx] = fromG; size[fromG]++; size[toG]--; }
        stalled++;
      }
    }

    if (cur.u !== 0) continue;

    // Renumber regions cleanly and prune redundant numbers (keeping symmetric region borders intact!)
    owner = renumberRegions(owner);
    const finalNReg = Math.max(...owner) + 1;
    const finalNumbered = new Uint8Array(finalNReg).fill(1);
    let puzzle = buildRegionalPuzzle(rows, cols, loop, owner, finalNumbered, name);
    if (!checkRules(puzzle, upto).solved) continue;

    const groups = keepSymNumbers ? regionOrbits(rows, cols, owner, sym, tile) : Array.from({ length: finalNReg }, (_, g) => [g]);
    let left = finalNReg;
    for (const grp of shuffle(groups, rng)) {
      if (Date.now() - t0 > budgetMs) break;
      if (left - grp.length < minNumbered * finalNReg) break;
      for (const g of grp) finalNumbered[g] = 0;
      const Q = buildRegionalPuzzle(rows, cols, loop, owner, finalNumbered, name);
      if (checkRules(Q, upto).solved) { puzzle = Q; left -= grp.length; }
      else for (const g of grp) finalNumbered[g] = 1;
    }

    if (!verifyLayoutSymmetry(rows, cols, puzzle.regions, sym, tile)) continue;
    if (sym === 'rot90' && tile === 'none' && isSwastikaCenter(rows, cols, puzzle.regions)) continue;
    if (exactSym && !verifyExactClueSymmetry(puzzle, sym, tile)) continue;
    const sol = decodeSolution(puzzle, puzzle.solution);
    const shaded = Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0));
    if (!checkSolved(puzzle, shaded, sol.e)) continue;
    if (verbose) console.error(`  sym-reg (${sym}, ${tile}) ${rows}x${cols}: ${iter} iters, ${left}/${finalNReg} clues, ${Date.now() - t0}ms`);
    return { puzzle, stats: { sym, tile, iter, shown: left, regions: finalNReg, restarts: restart, ms: Date.now() - t0 } };
  }
  return null;
}
