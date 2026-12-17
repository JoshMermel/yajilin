// Multi-threaded generator and proportional tier balancer for the Regional: Symmetry books:
//   - Default (layout symmetry, 200 puzzles): 14 symmetry buckets (Pure=4, Hybrid=2, Double-hybrid=1 = 32 shares)
//   - --exact (exact clue symmetry, 100 puzzles): 3 buckets on 8x8 (4/4/4), 4 buckets on 10x10 (4/4/4/2)
//
// Pool files (tools/library/regl_{sym,xsym}_<size>.csv) keep every valid generated puzzle suffixed with _<bucket>.
// Book selection picks within each tier via weighted proportional water-filling + proportional backfill (tools/quota.mjs).
//
//   node tools/generate_regional_symmetry.mjs --size 8x8   --jobs 8 --reuse
//   node tools/generate_regional_symmetry.mjs --size 10x10 --jobs 8 --reuse
//   node tools/generate_regional_symmetry.mjs --size 8x8   --jobs 8 --exact --reuse
//   node tools/generate_regional_symmetry.mjs --size 10x10 --jobs 8 --exact --reuse
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { toCsv, parseCsv, compile, symmetryKey } from '../js/logic.js';
import { makeRng } from '../js/generator.js';
import {
  generateSymmetricRegional, classifyRegionalSymmetry, isSwastikaCenter, verifyExactClueSymmetry,
} from '../js/generator_regional_symmetry.js';
import { rate, BEGINNER_UPTO, RULES } from '../js/rating.js';
import {
  byTierScore, bookSize, bookShares, tierQuotas, minWork,
  proportionalAlloc, pickSpread,
  REGIONAL_SYM_SHARES, REGIONAL_EXACT_SHARES_8, REGIONAL_EXACT_SHARES_10,
} from './quota.mjs';

const TIERS = ['Beginner', 'Medium', 'Hard', 'Expert'];
const MEDIUM_UPTO = RULES.findIndex((r) => r.band === 'Hard');

// Each bucket merges 90-degree orientation equivalents (vmirror/hmirror -> mirror, vsplit/hsplit -> halves, etc.).
const LAYOUT_VARIANTS = {
  // Pure (weight 4)
  rot180: [{ sym: 'rot180', tile: 'none' }],
  mirror: [{ sym: 'mirror', tile: 'none' }, { sym: 'hmirror', tile: 'none' }],
  diagonal: [{ sym: 'diagonal', tile: 'none' }, { sym: 'antidiagonal', tile: 'none' }],
  halves: [{ sym: 'none', tile: 'vsplit' }, { sym: 'none', tile: 'hsplit' }],
  // Hybrid (weight 2)
  quadrants: [{ sym: 'none', tile: 'quadrants' }],
  double_mirror: [{ sym: 'double_mirror', tile: 'none' }],
  double_diagonal: [{ sym: 'double_diagonal', tile: 'none' }],
  rot90: [{ sym: 'rot90', tile: 'none' }],
  'mirror+halves': [{ sym: 'mirror', tile: 'vsplit' }, { sym: 'hmirror', tile: 'hsplit' }],
  'rot180+halves': [{ sym: 'rot180', tile: 'hsplit' }, { sym: 'rot180', tile: 'vsplit' }],
  // Double-hybrid (weight 1)
  octo: [{ sym: 'octo', tile: 'none' }],
  'mirror+quadrants': [{ sym: 'mirror', tile: 'quadrants' }, { sym: 'hmirror', tile: 'quadrants' }],
  'rot180+quadrants': [{ sym: 'rot180', tile: 'quadrants' }],
  'diagonal+quadrants': [{ sym: 'diagonal', tile: 'quadrants' }, { sym: 'antidiagonal', tile: 'quadrants' }],
};

const EXACT_VARIANTS = {
  rot180: [{ sym: 'rot180', tile: 'none' }],
  mirror: [{ sym: 'mirror', tile: 'none' }, { sym: 'hmirror', tile: 'none' }],
  halves: [{ sym: 'none', tile: 'vsplit' }, { sym: 'none', tile: 'hsplit' }],
  rot90: [{ sym: 'rot90', tile: 'none' }],
};

function makeOne(task) {
  const { rows, cols, bucket, variant, seed, targetTier, exact } = task;
  const rng = makeRng(seed);
  const { sym, tile } = variant;
  const isQuad = tile === 'quadrants';
  const avgSize = isQuad
    ? (rows <= 8 ? 3.2 : 3.8)
    : (sym === 'octo' || sym === 'double_diagonal' || sym === 'rot90' ? (rows <= 8 ? 3.6 : 4.2) : (rows <= 8 ? 4.0 : 4.5));
  const maxSize = isQuad && rows <= 8 ? 6 : 8;
  const density = targetTier === 'Beginner' ? 0.23 : (0.18 + (seed % 5) * 0.015);
  const budgetMs = exact
    ? (rows <= 8 ? 12000 : 18000)
    : (rows <= 8 ? 8000 : (targetTier === 'Beginner' ? 10000 : 13000));
  const upto = targetTier === 'Beginner' ? BEGINNER_UPTO : targetTier === 'Medium' ? MEDIUM_UPTO : undefined;
  const minNumbered = targetTier === 'Beginner' ? 0.65
    : targetTier === 'Medium' ? 0.45
    : targetTier === 'Expert' ? 0.10
    : 0.30;
  const res = generateSymmetricRegional(rows, cols, rng, {
    sym, tile,
    exactSym: !!exact,
    density, avgSize, maxSize,
    minNumbered,
    upto,
    name: `REGL-${exact ? 'XSYM' : 'SYM'}-${rows}x${cols}-${seed}_${bucket}`,
    budgetMs,
    restarts: targetTier === 'Beginner' ? 24 : 30,
  });
  const fail = { puzzle: null, askedBucket: bucket, askedTier: targetTier };
  if (!res) return fail;
  const P = res.puzzle;
  const actualBucket = classifyRegionalSymmetry(P.rows, P.cols, P.regions);
  if (actualBucket === 'rot90' && isSwastikaCenter(P.rows, P.cols, P.regions)) return fail;
  const r = rate(P);
  if (!r.solved || r.tier === 'Unsolved') return fail;
  if (r.work < minWork(r.tier, rows * cols)) return fail;
  P.rules = r.rules; P.tier = r.tier; P.score = r.score;
  P.name = `REGL-${exact ? 'XSYM' : 'SYM'}-${rows}x${cols}-${seed}_${actualBucket}`;
  return {
    puzzle: P,
    askedBucket: bucket,
    askedTier: targetTier,
    bucket: actualBucket,
    key: symmetryKey(P),
  };
}

if (!isMainThread) {
  parentPort.on('message', (task) => parentPort.postMessage(makeOne(task)));
} else {
  const root = new URL('..', import.meta.url).pathname;
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
  const sizeStr = arg('size', '8x8');
  const [cols, rows] = sizeStr.split('x').map(Number);
  const exact = process.argv.includes('--exact');
  const bookId = exact ? `regional-exact-sym-${sizeStr}` : `regional-symmetric-${sizeStr}`;
  const target = Number(arg('count', bookSize(bookId)));
  const jobs = Math.max(1, Number(arg('jobs', Math.min(8, Math.max(1, os.availableParallelism() - 1)))));
  const seed0 = Number(arg('seed', 7));
  const outPath = arg('out', path.join(root, `data/${bookId}.csv`));
  const poolPath = arg('pool', path.join(root, `tools/library/regl_${exact ? 'xsym' : 'sym'}_${sizeStr}.csv`));

  const shares = exact ? (rows >= 10 ? REGIONAL_EXACT_SHARES_10 : REGIONAL_EXACT_SHARES_8) : REGIONAL_SYM_SHARES;
  const variants = exact ? EXACT_VARIANTS : LAYOUT_VARIANTS;
  const bucketList = Object.keys(shares);
  const wantTier = tierQuotas(target, bookShares(bookId));

  // Per-(tier, bucket) target counts via exact water-filling
  const targetTB = {};
  for (const [ti, t] of TIERS.entries()) {
    const alloc = proportionalAlloc(bucketList.map((b) => ({ key: b, avail: Infinity, weight: shares[b] })), wantTier[t], ti);
    targetTB[t] = Object.fromEntries(bucketList.map((b, i) => [b, alloc[i]]));
  }

  // Deduplicate against all OTHER shipped books so audit_books never flags cross-book duplicates
  const otherBooksSeen = new Set();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data/manifest.json'), 'utf8'));
  for (const b of manifest.books) {
    if (b.hidden || b.id === bookId) continue;
    const fp = path.join(root, b.file);
    if (fs.existsSync(fp)) {
      for (const p of parseCsv(fs.readFileSync(fp, 'utf8'))) otherBooksSeen.add(symmetryKey(p));
    }
  }

  const poolSeen = new Set();
  const poolByTier = Object.fromEntries(TIERS.map((t) => [t, []]));
  const haveTB = Object.fromEntries(TIERS.map((t) => [t, Object.fromEntries(bucketList.map((b) => [b, 0]))]));
  const hitsTB = Object.fromEntries(TIERS.map((t) => [t, Object.fromEntries(bucketList.map((b) => [b, 0]))]));
  const failsTB = Object.fromEntries(TIERS.map((t) => [t, Object.fromEntries(bucketList.map((b) => [b, 0]))]));
  const inflightTB = Object.fromEntries(TIERS.map((t) => [t, Object.fromEntries(bucketList.map((b) => [b, 0]))]));
  let poolTotal = 0;

  const isValidExact = (p, b) => {
    const vars = EXACT_VARIANTS[b] || [];
    return vars.some(({ sym, tile }) => verifyExactClueSymmetry(p, sym, tile));
  };

  const addToPool = (p, { verifyRate = false } = {}) => {
    const k = symmetryKey(p);
    if (otherBooksSeen.has(k) || poolSeen.has(k) || p.rows !== rows || p.cols !== cols) return false;
    const b = classifyRegionalSymmetry(p.rows, p.cols, p.regions);
    if (!(b in shares)) return false;
    if (b === 'rot90' && isSwastikaCenter(p.rows, p.cols, p.regions)) return false;
    if (exact && !isValidExact(p, b)) return false;
    if (verifyRate) {
      const r = rate(compile(p));
      if (!r.solved || r.tier === 'Unsolved' || r.work < minWork(r.tier, rows * cols)) return false;
      p.rules = r.rules; p.tier = r.tier; p.score = r.score;
    }
    if (!TIERS.includes(p.tier)) return false;
    // Tag pool name with _<bucket> suffix
    const base = p.name.replace(/_[a-z0-9+]+$/i, '');
    p.name = `${base}_${b}`;
    poolSeen.add(k);
    poolByTier[p.tier].push({ puzzle: p, bucket: b, score: p.score });
    haveTB[p.tier][b]++;
    poolTotal++;
    return true;
  };

  if (process.argv.includes('--reuse')) {
    let reused = 0, droppedRot90 = 0;
    for (const fp of [poolPath, outPath]) {
      if (!fs.existsSync(fp)) continue;
      for (const p of parseCsv(fs.readFileSync(fp, 'utf8'))) {
        const b = classifyRegionalSymmetry(p.rows, p.cols, p.regions);
        if (b === 'rot90' && isSwastikaCenter(p.rows, p.cols, p.regions)) { droppedRot90++; continue; }
        if (addToPool(p, { verifyRate: true })) reused++;
      }
    }
    console.log(`Reused ${reused} valid puzzles from existing pool/book${droppedRot90 ? ` (dropped ${droppedRot90} swastika rot90)` : ''}`);
  }

  const rng = makeRng(seed0 * 7919 + rows * 37 + (exact ? 113 : 0));
  // Cap consecutive fruitless tries per (tier, bucket) tightly when a cell has 0 direct hits so infeasible/ultra-rare combos
  // (e.g. 10x10 exact rot90 Beginner/Medium or 10x10 double-hybrid Beginners) stop quickly and let proportional backfill take over.
  const maxFailsFor = (t, b) => {
    if (exact && b === 'rot90' && (t === 'Beginner' || t === 'Medium')) return 6;
    const proven = hitsTB[t][b] > 0 || haveTB[t][b] >= 2;
    if (!proven) return shares[b] <= 1 ? 8 : (t === 'Beginner' || t === 'Expert' ? 12 : 14);
    // Proven viable cells can have ~5-15% hit rate (especially Expert), so don't abandon them prematurely
    return t === 'Expert' ? 60 : (shares[b] <= 1 ? 25 : 40);
  };

  const cellNeedsMore = (t, b) => haveTB[t][b] < targetTB[t][b] && failsTB[t][b] < maxFailsFor(t, b);
  const tierNeedsMore = (t) => poolByTier[t].length < wantTier[t];

  // After direct (tier, bucket) targets saturate, pick healthy buckets in any short tier for proportional backfill
  const pickNextCell = () => {
    const direct = [];
    for (const t of TIERS) {
      for (const b of bucketList) {
        if (!cellNeedsMore(t, b)) continue;
        const need = targetTB[t][b] - haveTB[t][b] - inflightTB[t][b] * 0.5;
        if (need <= 0) continue;
        // Prefer scarce / behind buckets proportionally
        const score = (need / Math.max(1, targetTB[t][b])) + rng() * 0.25;
        direct.push({ t, b, score });
      }
    }
    if (direct.length) {
      direct.sort((a, b) => b.score - a.score);
      return direct[0];
    }
    // Proportional backfill for any tier whose total pool is still below wantTier[t]
    const backfill = [];
    for (const t of TIERS) {
      if (!tierNeedsMore(t)) continue;
      for (const b of bucketList) {
        if (shares[b] < 4 && failsTB[t][b] >= maxFailsFor(t, b)) continue;
        // Favor buckets under their proportional share of the tier's current total
        const w = shares[b] / (1 + (haveTB[t][b] + inflightTB[t][b]) * 0.5);
        backfill.push({ t, b, score: w * (0.7 + rng() * 0.6) });
      }
    }
    if (backfill.length) {
      backfill.sort((a, b) => b.score - a.score);
      return backfill[0];
    }
    return null;
  };

  let attempts = 0, newAdded = 0, nextSeed = seed0 * 100000;
  const maxAttempts = target * 20;
  const start = Date.now();
  const tierSummary = () => TIERS.map((t) => `${t}:${poolByTier[t].length}/${wantTier[t]}`).join(' ');
  const savePool = () => {
    const allPool = TIERS.flatMap((t) => poolByTier[t].map((x) => x.puzzle)).sort(byTierScore);
    fs.writeFileSync(poolPath, toCsv(allPool));
    return allPool;
  };

  function nextTask() {
    if (attempts >= maxAttempts) return null;
    const cell = pickNextCell();
    if (!cell) return null;
    attempts++;
    const vars = variants[cell.b];
    const variant = vars[(haveTB[cell.t][cell.b] + inflightTB[cell.t][cell.b] + attempts) % vars.length];
    inflightTB[cell.t][cell.b]++;
    return { rows, cols, bucket: cell.b, variant, seed: ++nextSeed, targetTier: cell.t, exact };
  }

  const workers = Array.from({ length: jobs }, () => new Worker(new URL(import.meta.url)));
  let inflight = 0, done = false;

  function finish() {
    if (done) return;
    done = true;
    for (const w of workers) w.terminate();

    // Save the full tagged pool
    const allPool = savePool();

    // Select final book per tier using exact weighted proportional water-filling + proportional backfill
    const chosen = [];
    const gotTB = Object.fromEntries(TIERS.map((t) => [t, Object.fromEntries(bucketList.map((b) => [b, 0]))]));
    for (const [ti, t] of TIERS.entries()) {
      const items = poolByTier[t];
      const picked = pickSpread(items, wantTier[t], {
        group: (x) => x.bucket,
        weights: shares,
        tieShift: ti,
      });
      for (const x of picked) {
        chosen.push({ ...x.puzzle });
        gotTB[t][x.bucket]++;
      }
    }
    chosen.sort(byTierScore);
    const prefix = exact ? 'REGL-XSYM' : 'REGL-SYM';
    const pad = target >= 1000 ? 4 : 3;
    chosen.forEach((p, i) => { p.name = `${prefix}-${sizeStr}-${String(i + 1).padStart(pad, '0')}`; });
    fs.writeFileSync(outPath, toCsv(chosen));

    const sec = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`\nWrote ${chosen.length}/${target} puzzles to ${outPath} (pool: ${allPool.length} -> ${poolPath}) in ${sec}s (${attempts} new attempts)`);
    console.log('Tier totals:', TIERS.map((t) => `${t}:${chosen.filter((p) => p.tier === t).length}/${wantTier[t]}`).join(' '));
    console.log(`\n${'bucket'.padEnd(20)} ${'w'.padStart(2)}  got B/M/H/E      (target B/M/H/E)    tot  (tgt)`);
    for (const b of bucketList) {
      const got = TIERS.map((t) => String(gotTB[t][b]).padStart(2)).join('/');
      const tgt = TIERS.map((t) => String(targetTB[t][b]).padStart(2)).join('/');
      const totGot = TIERS.reduce((s, t) => s + gotTB[t][b], 0);
      const totTgt = TIERS.reduce((s, t) => s + targetTB[t][b], 0);
      console.log(`${b.padEnd(20)} ${String(shares[b]).padStart(2)}  ${got}   (${tgt})   ${String(totGot).padStart(3)}  (${String(totTgt).padStart(3)})`);
    }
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
      inflightTB[res.askedTier][res.askedBucket] = Math.max(0, inflightTB[res.askedTier][res.askedBucket] - 1);
      if (res.puzzle) {
        const added = addToPool(res.puzzle, { verifyRate: false });
        if (added) newAdded++;
        if (added && res.puzzle.tier === res.askedTier && res.bucket === res.askedBucket) {
          hitsTB[res.askedTier][res.askedBucket]++;
          failsTB[res.askedTier][res.askedBucket] = 0;
        } else {
          failsTB[res.askedTier][res.askedBucket]++;
        }
        if (added && newAdded % 50 === 0) savePool();
        if (added && poolTotal % 40 === 0) {
          const sec = ((Date.now() - start) / 1000).toFixed(1);
          console.log(`[${sec}s] pool=${poolTotal} (${attempts} tries)  ${tierSummary()}`);
        }
      } else {
        failsTB[res.askedTier][res.askedBucket]++;
      }
      dispatch(w);
    });
    w.on('error', (err) => { console.error(err); process.exit(1); });
    dispatch(w);
  }
}
