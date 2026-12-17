// Multi-threaded targeted pool generator & book builder for Sparse Regional Yajilin:
//   node tools/build_regional_sparse.mjs [6x6|8x8|10x10|all] [--count 100] [--jobs 8] [--seed 1]
//
// Builds three ultra-sparse regional books (6x6: 1-2 clues, 8x8: 2-3 clues, 10x10: 3-5 clues) with
// NO_BEGINNER_SHARES (45 Medium / 45 Hard / 10 Expert), enforces minWork, deduplicates under all 8
// square symmetries, caps hole-pattern repeats, and prefers the fewest-clue islands per tier.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { toCsv, parseCsv, compile, symmetryKey, decodeSolution, checkSolved, SHADED } from '../js/logic.js';
import { makeRng } from '../js/generator.js';
import { generateSparseRegional, sparseDefaults, generateSparseRegionalSymmetry, sparseSymDefaults, verifySparseExactSymmetry, isSparseSwastikaCenter } from '../js/generator_regional_sparse.js';
import { byTierScore, NO_BEGINNER_SHARES, REGIONAL_EXACT_SHARES_8, REGIONAL_EXACT_SHARES_10, tierQuotas, minWork, pickFrom, pickSpread, proportionalAlloc } from './quota.mjs';

const TIERS = ['Medium', 'Hard', 'Expert'];

const SYM_VARIANTS = {
  rot180: [{ sym: 'rot180', tile: 'none' }],
  mirror: [{ sym: 'mirror', tile: 'none' }, { sym: 'hmirror', tile: 'none' }],
  halves: [{ sym: 'none', tile: 'vsplit' }, { sym: 'none', tile: 'hsplit' }],
  rot90: [{ sym: 'rot90', tile: 'none' }],
};

function classifyExactSparseBucket(p) {
  if (verifySparseExactSymmetry(p, 'rot90', 'none')) return 'rot90';
  if (verifySparseExactSymmetry(p, 'mirror', 'none') || verifySparseExactSymmetry(p, 'hmirror', 'none')) return 'mirror';
  if (verifySparseExactSymmetry(p, 'none', 'vsplit') || verifySparseExactSymmetry(p, 'none', 'hsplit')) return 'halves';
  if (verifySparseExactSymmetry(p, 'rot180', 'none')) return 'rot180';
  return null;
}

function holePatKey(p) {
  const { rows: R, cols: C } = p;
  const bits = new Uint8Array(R * C);
  for (let i = 0; i < R * C; i++) if (p.solution[i] === '#' || p.solution[i] === 'x') bits[i] = 1;
  let best = null;
  for (let flip = 0; flip < 2; flip++) {
    for (let rot = 0; rot < 4; rot++) {
      let s = '';
      for (let r = 0; r < R; r++) {
        for (let c = 0; c < C; c++) {
          let rr = r, cc = flip ? C - 1 - c : c;
          for (let k = 0; k < rot; k++) [rr, cc] = [cc, R - 1 - rr];
          s += bits[rr * C + cc];
        }
      }
      if (best === null || s < best) best = s;
    }
  }
  return best;
}

function makeOne(task) {
  const { rows, cols, seed, targetTier, acceptTiers, prefix, budgetMs, sym, tile, bucket } = task;
  const rng = makeRng(seed);
  const N = rows * cols;
  const minWorkByTier = {
    Beginner: 0,
    Medium: minWork('Medium', N),
    Hard: minWork('Hard', N),
    Expert: minWork('Expert', N),
  };
  const res = sym
    ? generateSparseRegionalSymmetry(rows, cols, rng, {
      name: `${prefix}-${seed}`,
      sym,
      tile: tile || 'none',
      targetTier,
      acceptTiers: acceptTiers ? new Set(acceptTiers) : null,
      minWorkByTier,
      budgetMs,
    })
    : generateSparseRegional(rows, cols, rng, {
      name: `${prefix}-${seed}`,
      targetTier,
      acceptTiers: acceptTiers ? new Set(acceptTiers) : null,
      minWorkByTier,
      budgetMs,
    });
  if (!res) return { puzzle: null, targetTier, bucket };
  const P = res.puzzle;
  return {
    targetTier,
    bucket,
    puzzle: {
      name: P.name, rows: P.rows, cols: P.cols, clues: P.clues, regions: P.regions,
      solution: P.solution, rules: P.rules, tier: P.tier, score: P.score, boxes: [],
    },
    stats: res.stats,
  };
}

if (!isMainThread) {
  parentPort.on('message', (task) => parentPort.postMessage(makeOne(task)));
} else {
  const root = new URL('..', import.meta.url).pathname;
  const args = process.argv.slice(2);
  const arg = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
  let modeArg = 'all';
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) { i++; continue; }
    modeArg = args[i]; break;
  }
  const count = +(arg('count', 100));
  const jobs = Math.max(1, +(arg('jobs', Math.max(1, os.availableParallelism() - 1))));
  const baseSeed = +(arg('seed', 1));

  const CONFIGS = {
    '6x6': { rows: 6, cols: 6, bookId: 'regional-sparse-6x6', prefix: 'REGL-SPARSE-6X6', maxPerHolePat: 20, budgetMs: 3500 },
    '8x8': { rows: 8, cols: 8, bookId: 'regional-sparse-8x8', prefix: 'REGL-SPARSE-8X8', maxPerHolePat: 4, budgetMs: 5000 },
    '10x10': { rows: 10, cols: 10, bookId: 'regional-sparse-10x10', prefix: 'REGL-SPARSE-10X10', maxPerHolePat: 3, budgetMs: 7000 },
    'sym-8x8': {
      rows: 8, cols: 8, bookId: 'regional-sparse-sym-8x8', prefix: 'REGL-SPARSE-SYM-8X8',
      maxPerHolePat: 25, budgetMs: 5500, symShares: REGIONAL_EXACT_SHARES_8,
    },
    'sym-10x10': {
      rows: 10, cols: 10, bookId: 'regional-sparse-sym-10x10', prefix: 'REGL-SPARSE-SYM-10X10',
      maxPerHolePat: 15, budgetMs: 9000, symShares: REGIONAL_EXACT_SHARES_10,
    },
  };
  const modes = modeArg === 'all' ? ['6x6', '8x8', '10x10']
    : modeArg === 'sym-all' ? ['sym-8x8', 'sym-10x10']
      : [modeArg];

  for (const mode of modes) {
    const cfg = CONFIGS[mode];
    if (!cfg) throw new Error(`Unknown mode: ${mode}`);
    const isSym = !!cfg.symShares;
    const defs = isSym ? sparseSymDefaults(cfg.rows, cfg.cols) : sparseDefaults(cfg.rows, cfg.cols);
    const quotas = tierQuotas(count, NO_BEGINNER_SHARES);
    const poolTarget = {
      Medium: Math.ceil(quotas.Medium * 1.3),
      Hard: Math.ceil(quotas.Hard * 1.3),
      Expert: Math.ceil(quotas.Expert * 1.2),
    };

    const poolPath = path.join(root, `tools/library/regl_sparse_${mode.replace('-', '_')}.csv`);
    const outPath = path.join(root, `data/${cfg.bookId}.csv`);
    fs.mkdirSync(path.dirname(poolPath), { recursive: true });

    const seen = new Set();
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data/manifest.json'), 'utf8'));
    for (const b of manifest.books) {
      if (b.hidden || b.id === cfg.bookId) continue;
      const fp = path.join(root, b.file);
      if (!fs.existsSync(fp)) continue;
      for (const p of parseCsv(fs.readFileSync(fp, 'utf8'))) if (p.rows === cfg.rows && p.cols === cfg.cols && !p.grid) seen.add(symmetryKey(p));
    }
    const holeCounts = new Map();
    const pool = [];
    const byTier = { Medium: [], Hard: [], Expert: [] };
    const buckets = isSym ? Object.keys(cfg.symShares) : null;
    const byTB = isSym ? Object.fromEntries(TIERS.map((t) => [t, Object.fromEntries(buckets.map((b) => [b, []]))])) : null;
    // Per-(tier, bucket) soft target (1.2x proportional share) and cap on fruitless misses
    const tbTarget = isSym ? Object.fromEntries(TIERS.map((t) => {
      const entries = buckets.map((b) => ({ key: b, avail: Infinity, weight: cfg.symShares[b] }));
      const alloc = proportionalAlloc(entries, poolTarget[t]);
      return [t, Object.fromEntries(buckets.map((b, i) => [b, Math.max(1, alloc[i])]))];
    })) : null;
    const tbMisses = isSym ? Object.fromEntries(TIERS.map((t) => [t, Object.fromEntries(buckets.map((b) => [b, 0]))])) : null;
    const MAX_TB_MISSES = cfg.rows >= 10 ? 10 : 18;

    const addIfValid = (p) => {
      if (!p || !TIERS.includes(p.tier)) return false;
      if (p.clues.length < 1 || p.clues.length > defs.maxClues) return false;
      let bucket = null;
      if (isSym) {
        bucket = classifyExactSparseBucket(p);
        if (!bucket || !(bucket in cfg.symShares)) return false;
        if (bucket === 'rot90' && isSparseSwastikaCenter(p)) return false;
      }
      const P = compile(p);
      const key = symmetryKey(P);
      if (seen.has(key)) return false;
      const hk = holePatKey(p);
      if ((holeCounts.get(hk) || 0) >= cfg.maxPerHolePat) return false;
      seen.add(key);
      holeCounts.set(hk, (holeCounts.get(hk) || 0) + 1);
      pool.push(p);
      byTier[p.tier].push(p);
      if (isSym) {
        byTB[p.tier][bucket].push(p);
        tbMisses[p.tier][bucket] = 0;
      }
      return true;
    };

    if (fs.existsSync(poolPath)) {
      for (const p of parseCsv(fs.readFileSync(poolPath, 'utf8'))) addIfValid(p);
    }

    const need = (t) => Math.max(0, poolTarget[t] - byTier[t].length);
    const totalNeed = () => TIERS.reduce((a, t) => a + need(t), 0);

    console.log(`\n=== Building ${cfg.bookId} (${mode}, target=${count}: M=${quotas.Medium} H=${quotas.Hard} E=${quotas.Expert}) ===`);
    console.log(`  existing pool: M=${byTier.Medium.length} H=${byTier.Hard.length} E=${byTier.Expert.length}`);

    if (totalNeed() > 0) {
      const t0 = Date.now();
      let nextSeed = baseSeed * 100000 + cfg.rows * 1000 + (isSym ? 50000 : 0) + pool.length * 17;
      let dispatched = 0, added = 0;

      const pickNextJob = () => {
        const open = TIERS.filter((t) => need(t) > 0);
        if (!open.length) return null;
        let targetTier;
        if (need('Expert') > 0 && (dispatched % 2 === 0 || (need('Hard') === 0 && need('Medium') === 0))) targetTier = 'Expert';
        else if (need('Hard') > 0 && (dispatched % 3 !== 0 || need('Medium') === 0)) targetTier = 'Hard';
        else targetTier = open[0];

        if (!isSym) return { targetTier, sym: null, tile: null, bucket: null };

        // Pick the most underserved non-stalled bucket for targetTier (falling back to healthiest bucket to backfill)
        const activeBuckets = buckets.filter((b) => tbMisses[targetTier][b] < MAX_TB_MISSES);
        const candidates = activeBuckets.length ? activeBuckets : buckets;
        const under = candidates.filter((b) => byTB[targetTier][b].length < tbTarget[targetTier][b]);
        const pickFromB = under.length ? under : candidates;
        pickFromB.sort((a, b) => (byTB[targetTier][a].length / tbTarget[targetTier][a]) - (byTB[targetTier][b].length / tbTarget[targetTier][b]));
        const bucket = pickFromB[dispatched % pickFromB.length];
        const variants = SYM_VARIANTS[bucket];
        const v = variants[dispatched % variants.length];
        return { targetTier, sym: v.sym, tile: v.tile, bucket };
      };

      const workers = Array.from({ length: jobs }, () => new Worker(new URL(import.meta.url)));
      let active = 0;
      await new Promise((resolve, reject) => {
        const launch = (w) => {
          const job = pickNextJob();
          if (!job) {
            w.terminate();
            if (active === 0) resolve();
            return;
          }
          const acceptTiers = TIERS.filter((t) => need(t) > 0);
          active++;
          dispatched++;
          w.postMessage({
            rows: cfg.rows,
            cols: cfg.cols,
            seed: nextSeed++,
            targetTier: job.targetTier,
            acceptTiers,
            prefix: cfg.prefix,
            sym: job.sym,
            tile: job.tile,
            bucket: job.bucket,
            budgetMs: job.targetTier === 'Expert' ? cfg.budgetMs + 2500 : cfg.budgetMs,
          });
        };
        for (const w of workers) {
          w.on('message', (msg) => {
            active--;
            if (msg.puzzle && addIfValid(msg.puzzle)) {
              added++;
              if (added % 10 === 0 || totalNeed() === 0) {
                fs.writeFileSync(poolPath, toCsv(pool));
                const dt = ((Date.now() - t0) / 1000).toFixed(1);
                const extra = isSym ? ` | sym=${buckets.map((b) => `${b}:${TIERS.reduce((s, t) => s + byTB[t][b].length, 0)}`).join(',')}` : '';
                console.log(`  +${added} (${dt}s): M=${byTier.Medium.length}/${poolTarget.Medium} H=${byTier.Hard.length}/${poolTarget.Hard} E=${byTier.Expert.length}/${poolTarget.Expert}${extra}`);
              }
            } else if (isSym && msg.bucket && msg.targetTier) {
              tbMisses[msg.targetTier][msg.bucket]++;
            }
            launch(w);
          });
          w.on('error', reject);
          launch(w);
        }
      });
      fs.writeFileSync(poolPath, toCsv(pool));
    }

    // Select final book
    const chosen = [];
    const usedKeys = new Set();
    for (let ti = 0; ti < TIERS.length; ti++) {
      const tier = TIERS[ti];
      const cands = byTier[tier];
      let picked;
      if (isSym) {
        picked = pickSpread(cands, quotas[tier], {
          group: (p) => classifyExactSparseBucket(p),
          weights: cfg.symShares,
          tieShift: ti,
        });
      } else {
        const byClues = [];
        for (let k = 1; k <= defs.maxClues; k++) {
          const sub = cands.filter((p) => p.clues.length === k);
          if (sub.length) byClues.push(sub);
        }
        picked = pickFrom(byClues, quotas[tier], { used: usedKeys, key: (p) => symmetryKey(compile(p)) });
      }
      if (picked.length < quotas[tier]) {
        throw new Error(`${cfg.bookId}: only got ${picked.length}/${quotas[tier]} for ${tier}`);
      }
      chosen.push(...picked);
    }

    chosen.sort(byTierScore);
    chosen.forEach((p, idx) => { p.name = `${cfg.prefix}-${String(idx + 1).padStart(3, '0')}`; });

    // Sanity check every chosen puzzle
    for (const p of chosen) {
      const P = compile(p);
      const sol = decodeSolution(P, p.solution);
      if (!checkSolved(P, Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0)), sol.e)) {
        throw new Error(`${p.name}: failed checkSolved`);
      }
    }

    fs.writeFileSync(outPath, toCsv(chosen));

    // Report rich stats
    const clueHist = {}, symHist = {};
    let totalArea = 0;
    for (const p of chosen) {
      clueHist[p.clues.length] = (clueHist[p.clues.length] || 0) + 1;
      if (isSym) { const b = classifyExactSparseBucket(p); symHist[b] = (symHist[b] || 0) + 1; }
      const numberedIds = new Set(p.clues.map((c) => p.regions[c.r * p.cols + c.c]));
      for (const g of p.regions) if (numberedIds.has(g)) totalArea++;
    }
    const avgArea = (totalArea / chosen.length).toFixed(1);
    const openPct = (100 * (1 - totalArea / (chosen.length * cfg.rows * cfg.cols))).toFixed(1);
    const symStr = isSym ? `, sym=${JSON.stringify(symHist)}` : '';
    console.log(`  Wrote ${outPath} (${chosen.length} puzzles): clues=${JSON.stringify(clueHist)}${symStr}, avg outlined=${avgArea}/${cfg.rows * cfg.cols} (${openPct}% open sea)`);
  }
}
