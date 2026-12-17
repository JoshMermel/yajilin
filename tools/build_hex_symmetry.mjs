// Multi-threaded targeted pool generator & book builder for Symmetric Hex books (both Arrow Exact Symmetry & Regional Symmetric Layout):
//   node tools/build_hex_symmetry.mjs arrow-side-4     [--count 100] [--jobs 8] [--seed 1]
//   node tools/build_hex_symmetry.mjs arrow-side-5     [--count 100] [--jobs 8] [--seed 1]
//   node tools/build_hex_symmetry.mjs regional-side-4  [--count 250] [--jobs 8] [--seed 1]
//   node tools/build_hex_symmetry.mjs regional-side-5  [--count 250] [--jobs 8] [--seed 1]
//
// Targets per-(tier, symmetry-bucket) proportional shares (Pure = 4, Hybrid = 2) with water-filling backfill,
// deduplicates under all 12 D6 symmetries, caps hole-pattern repeats, and verifies full checkSolved via hexDifficulty.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { toCsv, parseCsv, compile, symmetryKey, hexPolygonVoids, hexPolygonSymmetries, isHexPolygon } from '../js/logic.js';
import { makeRng } from '../js/generator.js';
import {
  HEX_ARROW_SYM_SHARES_4, HEX_ARROW_SYM_SHARES_5, HEX_REG_SYM_SHARES,
  generateHexArrowSymmetry, generateHexRegionalSymmetry, classifyHexSymmetry,
} from '../js/generator_hex_symmetry.js';
import { hexDifficulty } from '../js/hexhint.js';
import { byTierScore, TIER_SHARES, NO_BEGINNER_SHARES, tierQuotas, proportionalAlloc, pickSpread, STAND_INS } from './quota.mjs';

const TIERS = ['Beginner', 'Medium', 'Hard', 'Expert'];

function holePatKey(p, radius, isReg) {
  const side = 2 * radius + 1, outer = hexPolygonVoids(radius), syms = hexPolygonSymmetries(radius);
  const holes = [];
  for (let i = 0; i < side * side; i++) {
    if (outer.has(i)) continue;
    const ch = p.solution[i];
    if (ch === 'x' || (!isReg && ch === '#')) holes.push(i);
  }
  let best = null;
  for (const s of syms) {
    const bits = new Array(side * side).fill('0');
    for (const i of holes) { const [r, c] = s.cell((i / side) | 0, i % side); bits[r * side + c] = '1'; }
    const k = bits.join('');
    if (best === null || k < best) best = k;
  }
  return best;
}

function makeOne(task) {
  const { kind, radius, group, bucket, seed, targetTier } = task;
  const rng = makeRng(seed);
  if (kind === 'arrow') {
    const keepArrows = targetTier === 'Beginner' ? 0.80 : targetTier === 'Medium' ? (radius >= 4 ? 0.65 : 0.45) : 0;
    const redirect = targetTier === 'Beginner' ? 0 : targetTier === 'Medium' && radius >= 4 ? 0 : 2;
    const res = generateHexArrowSymmetry(radius, group, rng, {
      name: `HEX-EXACT-SYM-S${radius + 1}-${seed}`,
      keepArrows,
      redirect,
      maxTier: targetTier === 'Beginner' ? 'Beginner' : targetTier === 'Medium' ? 'Medium' : null,
      budgetMs: radius >= 4 ? 12000 : 7000,
    });
    if (!res) return { puzzle: null, targetTier, bucket };
    const P = res.puzzle;
    return {
      targetTier, bucket,
      puzzle: {
        name: P.name, grid: 'hex', rows: P.rows, cols: P.cols, clues: P.clues,
        solution: P.solution, rules: P.rules || '', tier: P.tier, score: P.score, boxes: [],
      },
    };
  }
  // Regional symmetric layout: keep Side-5 regions compact (avgSize 3.2, maxSize 5) so hexDifficulty solves rapidly;
  // use maxTier to stop pruning from overshooting without discarding easier valid tiers on Side-5.
  const keep = targetTier === 'Beginner' ? 0.78 : targetTier === 'Medium' ? (radius >= 4 ? 0.55 : 0.45) : 0;
  const avgSize = radius >= 4 ? 3.2 : (targetTier === 'Hard' ? 4.2 : targetTier === 'Expert' ? 4.0 : 3.5);
  const maxSize = radius >= 4 ? 5 : (targetTier === 'Hard' || targetTier === 'Expert' ? 7 : 6);
  const res = generateHexRegionalSymmetry(radius, group, rng, {
    name: `HEX-REGL-SYM-S${radius + 1}-${seed}`,
    keep, avgSize, maxSize,
    minTier: radius < 4 && (targetTier === 'Hard' || targetTier === 'Expert') ? targetTier : null,
    maxTier: targetTier === 'Expert' ? null : targetTier,
    budgetMs: radius >= 4 ? 12000 : 8000,
  });
  if (!res) return { puzzle: null, targetTier, bucket };
  const P = res.puzzle;
  return { targetTier, bucket, puzzle: P };
}

if (!isMainThread) {
  parentPort.on('message', (task) => parentPort.postMessage(makeOne(task)));
} else {
  const root = new URL('..', import.meta.url).pathname;
  const mode = process.argv[2];
  const CONFIGS = {
    'arrow-side-4': {
      kind: 'arrow', radius: 3, bookId: 'hex-exact-sym-side-4', prefix: 'HEX-SYM-S4',
      defaultCount: 100, tierShares: TIER_SHARES, symShares: HEX_ARROW_SYM_SHARES_4, maxPerHolePat: 3,
    },
    'arrow-side-5': {
      kind: 'arrow', radius: 4, bookId: 'hex-exact-sym-side-5', prefix: 'HEX-SYM-S5',
      defaultCount: 100, tierShares: TIER_SHARES, symShares: HEX_ARROW_SYM_SHARES_5, maxPerHolePat: 3,
    },
    'regional-side-4': {
      kind: 'regional', radius: 3, bookId: 'hex-regional-sym-side-4', prefix: 'HEX-REGL-SYM-S4',
      defaultCount: 100, tierShares: TIER_SHARES, symShares: HEX_REG_SYM_SHARES, maxPerHolePat: 5,
    },
    'regional-side-5': {
      kind: 'regional', radius: 4, bookId: 'hex-regional-sym-side-5', prefix: 'HEX-REGL-SYM-S5',
      defaultCount: 100, tierShares: NO_BEGINNER_SHARES, symShares: HEX_REG_SYM_SHARES, maxPerHolePat: 4,
    },
  };
  if (!(mode in CONFIGS)) {
    console.error('usage: node tools/build_hex_symmetry.mjs arrow-side-4|arrow-side-5|regional-side-4|regional-side-5 [--count N] [--jobs N] [--seed S]');
    process.exit(1);
  }
  const cfg = CONFIGS[mode];
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? +process.argv[i + 1] : d; };
  const target = arg('count', cfg.defaultCount);
  const jobs = Math.max(1, arg('jobs', Math.min(8, Math.max(1, os.availableParallelism() - 1))));
  const seed0 = arg('seed', 1);
  const side = 2 * cfg.radius + 1;
  const isReg = cfg.kind === 'regional';
  const wantTier = tierQuotas(target, cfg.tierShares);
  const activeTiers = Object.keys(wantTier);
  const buckets = Object.keys(cfg.symShares);
  const outPath = path.join(root, `data/${cfg.bookId}.csv`);
  const poolPath = path.join(root, `tools/library/hex_sym_${mode}.csv`);

  // Deduplicate against all OTHER shipped books
  const otherSeen = new Set();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data/manifest.json'), 'utf8'));
  for (const b of manifest.books) {
    if (b.hidden || b.id === cfg.bookId) continue;
    const fp = path.join(root, b.file);
    if (fs.existsSync(fp)) for (const p of parseCsv(fs.readFileSync(fp, 'utf8'))) otherSeen.add(symmetryKey(p));
  }

  // Per-(tier, bucket) target counts using proportionalAlloc
  const targetTB = {};
  activeTiers.forEach((t, ti) => {
    const alloc = proportionalAlloc(buckets.map((b) => ({ key: b, avail: 1e9, weight: cfg.symShares[b] })), wantTier[t], ti);
    targetTB[t] = Object.fromEntries(buckets.map((b, i) => [b, alloc[i]]));
  });

  const poolSeen = new Set(), patCounts = new Map();
  const poolByTier = Object.fromEntries(TIERS.map((t) => [t, []]));
  const haveTB = Object.fromEntries(TIERS.map((t) => [t, Object.fromEntries(buckets.map((b) => [b, 0]))]));
  const allPool = [];

  const addToPool = (p, { verify = false } = {}) => {
    if (p.grid !== 'hex' || p.rows !== side || p.cols !== side || !isHexPolygon(p)) return false;
    if (isReg && !(p.regions && p.regions.length)) return false;
    if (!isReg && p.regions && p.regions.length) return false;
    const k = symmetryKey(p);
    if (otherSeen.has(k) || poolSeen.has(k)) return false;
    if (verify) {
      const d = hexDifficulty(compile(p));
      if (!d) return false;
      if (d.rules) p.rules = d.rules;
      p.tier = d.tier; p.score = d.score;
    }
    if (!TIERS.includes(p.tier)) return false;
    const b = classifyHexSymmetry(p);
    if (!(b in cfg.symShares)) return false;
    const hk = holePatKey(p, cfg.radius, isReg);
    if ((patCounts.get(hk) || 0) >= cfg.maxPerHolePat) return false;
    poolSeen.add(k);
    patCounts.set(hk, (patCounts.get(hk) || 0) + 1);
    poolByTier[p.tier].push(p);
    haveTB[p.tier][b]++;
    allPool.push(p);
    return true;
  };

  let reused = 0;
  for (const fp of [outPath, poolPath]) {
    if (!fs.existsSync(fp)) continue;
    for (const p of parseCsv(fs.readFileSync(fp, 'utf8'))) if (addToPool(p, { verify: true })) reused++;
  }
  const summary = () => activeTiers.map((t) => `${t}:${poolByTier[t].length}/${wantTier[t]}`).join(' ');
  console.log(`[${mode}] Reused ${reused} -> ${summary()}`);

  const savePool = () => {
    if (!allPool.length) return;
    fs.mkdirSync(path.dirname(poolPath), { recursive: true });
    fs.writeFileSync(poolPath, toCsv(allPool.slice().sort(byTierScore)));
  };

  const rng = makeRng(seed0 * 31337 + target * 7 + cfg.radius * 19);
  const inflightTB = Object.fromEntries(TIERS.map((t) => [t, Object.fromEntries(buckets.map((b) => [b, 0]))]));
  const triesTB = Object.fromEntries(TIERS.map((t) => [t, Object.fromEntries(buckets.map((b) => [b, 0]))]));
  let attempts = 0, newAdded = 0, nextSeed = seed0 * 200000;
  const maxAttempts = target * 18;
  const start = Date.now();

  const pickCell = () => {
    const cands = [];
    for (const t of activeTiers) {
      for (const b of buckets) {
        const tgt = targetTB[t][b];
        if (!tgt) continue;
        // Cap fruitless chasing of any single hard-to-hit (tier, bucket) cell so proportional backfill takes over cleanly
        if (triesTB[t][b] >= Math.max(25, tgt * 6)) continue;
        const need = tgt - haveTB[t][b] - inflightTB[t][b] * 0.5;
        if (need > 0) cands.push({ t, b, score: need / tgt + rng() * 0.25 });
      }
    }
    if (cands.length) { cands.sort((a, b) => b.score - a.score); return cands[0]; }
    // If some cells hit their cap, backfill any remaining tier shortfall from healthy buckets
    for (const t of activeTiers) {
      const tierInflight = buckets.reduce((s, b) => s + inflightTB[t][b], 0);
      if (poolByTier[t].length + tierInflight * 0.5 < wantTier[t]) {
        const healthy = buckets.filter((b) => triesTB[t][b] < Math.max(30, targetTB[t][b] * 8));
        if (healthy.length) return { t, b: healthy[(rng() * healthy.length) | 0] };
      }
    }
    return null;
  };

  function nextTask() {
    if (attempts >= maxAttempts) return null;
    const cell = pickCell();
    if (!cell) return null;
    attempts++;
    triesTB[cell.t][cell.b]++;
    inflightTB[cell.t][cell.b]++;
    const group = cell.b === 'mirror' ? (rng() < 0.5 ? 'mirror_vertex' : 'mirror_edge') : cell.b;
    return { kind: cfg.kind, radius: cfg.radius, group, bucket: cell.b, seed: ++nextSeed, targetTier: cell.t };
  }

  const workers = Array.from({ length: jobs }, () => new Worker(new URL(import.meta.url)));
  let inflight = 0, done = false;

  function finish() {
    if (done) return;
    done = true;
    for (const w of workers) w.terminate();
    savePool();
    const used = new Set(), chosen = [];
    for (const [ti, t] of activeTiers.entries()) {
      const picked = pickSpread(poolByTier[t], wantTier[t], { group: classifyHexSymmetry, weights: cfg.symShares, tieShift: ti });
      for (const p of picked) { const k = symmetryKey(p); if (!used.has(k)) { used.add(k); chosen.push({ ...p }); } }
    }
    for (const t of STAND_INS.filter((x) => x in wantTier)) {
      if (chosen.length >= target) break;
      const rem = poolByTier[t].filter((p) => !used.has(symmetryKey(p)));
      for (const p of pickSpread(rem, target - chosen.length, { group: classifyHexSymmetry, weights: cfg.symShares })) {
        const k = symmetryKey(p);
        if (!used.has(k)) { used.add(k); chosen.push({ ...p }); }
      }
    }
    chosen.sort(byTierScore);
    chosen.forEach((p, i) => { p.name = `${cfg.prefix}-${String(i + 1).padStart(3, '0')}`; });
    fs.writeFileSync(outPath, toCsv(chosen));
    const sec = ((Date.now() - start) / 1000).toFixed(1);
    const bySym = {};
    for (const p of chosen) { const s = classifyHexSymmetry(p); bySym[s] = (bySym[s] || 0) + 1; }
    const uniqPats = new Set(chosen.map((p) => holePatKey(p, cfg.radius, isReg))).size;
    console.log(`\n[${mode}] Wrote ${chosen.length}/${target} to ${outPath} (pool: ${allPool.length}) in ${sec}s (${attempts} tries, uniqHolePats=${uniqPats}/${chosen.length})`);
    console.log('Tiers:', activeTiers.map((t) => `${t}:${chosen.filter((p) => p.tier === t).length}/${wantTier[t]}`).join(' '), ' Syms:', JSON.stringify(bySym));
  }

  function dispatch(w) {
    const task = nextTask();
    if (!task) { if (inflight === 0) finish(); return; }
    inflight++;
    w.postMessage(task);
  }

  for (const w of workers) {
    w.on('message', (res) => {
      inflight--;
      inflightTB[res.targetTier][res.bucket] = Math.max(0, inflightTB[res.targetTier][res.bucket] - 1);
      if (res.puzzle && addToPool(res.puzzle, { verify: false })) {
        newAdded++;
        if (newAdded % 25 === 0) savePool();
        if (allPool.length % 25 === 0) {
          console.log(`[${mode} ${((Date.now() - start) / 1000).toFixed(0)}s] pool=${allPool.length} (${attempts} tries) ${summary()}`);
        }
      }
      dispatch(w);
    });
    w.on('error', (err) => { console.error(err); process.exit(1); });
    dispatch(w);
  }
}
