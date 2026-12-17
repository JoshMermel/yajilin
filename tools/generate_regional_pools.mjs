// Multi-threaded targeted pool generator & book builder for Regional books:
//   node tools/generate_regional_pools.mjs hex6        [--jobs 8] [--seed 1]
//   node tools/generate_regional_pools.mjs hex7        [--jobs 8] [--seed 1]
//   node tools/generate_regional_pools.mjs ones        [--jobs 8] [--seed 1]
//   node tools/generate_regional_pools.mjs pentominoes [--jobs 8] [--seed 1]
//   node tools/generate_regional_pools.mjs gentle      [--jobs 8] [--seed 1]
//
// Reuses existing pools & shipped books, targets exact per-tier quotas (and 50/50 size balance for multi-size books),
// checkpoints pools to tools/library/regl_<mode>_<size>.csv, and writes the final balanced book to data/<bookId>.csv.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import {
  toCsv, parseCsv, compile, symmetryKey, decodeSolution, checkSolved, SHADED, isHexPolygon, hexPolygonVoids, hexPolygonSymmetries,
} from '../js/logic.js';
import { generateRegional, buildRegionalPuzzle, randomLoop, tightLoop, loopIsUnique, makeRng, _internals } from '../js/generator.js';
import { generateHexRegional } from '../js/generator_hex.js';
import { hexDifficulty } from '../js/hexhint.js';
import { rate, solvedByGeneratorRules, BEGINNER_UPTO, MEDIUM_UPTO } from '../js/rating.js';
import { polyominoLayout } from './regional_layouts.mjs';
import { rateAll } from './ratings.mjs';
import { byTierScore, bookSize, bookShares, tierQuotas, minWork, pickSpread, sizeKey } from './quota.mjs';

const { shuffle } = _internals;
const TIERS = ['Beginner', 'Medium', 'Hard', 'Expert'];

function makePentomino(rows, cols, rng, { targetTier, name, budgetMs = 15000 }) {
  const t0 = Date.now(), deadline = t0 + budgetMs;
  const upto = targetTier === 'Medium' ? MEDIUM_UPTO : undefined;
  const minNumbered = targetTier === 'Medium' ? 0.60 : targetTier === 'Expert' ? 0.0 : 0.25;
  while (Date.now() < deadline) {
    let owner;
    try { owner = polyominoLayout(rows, cols, rng, { k: 5, distinct: true }); }
    catch { continue; }
    const nReg = Math.max(...owner) + 1;
    // Try many unique independent-box loops over this pentomino tiling to amortize the ~1.8s tiling cost
    for (let lt = 0; lt < 60 && Date.now() < deadline; lt++) {
      let loop = null;
      for (let t = 0; t < 250 && !loop; t++) {
        const cand = randomLoop(rows, cols, rng, { density: 0.20 + (lt % 5) * 0.015, clump: 1, independent: true });
        if (cand && loopIsUnique(rows, cols, cand.holes)) loop = cand;
      }
      if (!loop) loop = tightLoop(rows, cols, rng, { startDensity: 0.22, clump: 1, independent: true, budgetMs: 400 });
      if (!loop) continue;
      const numbered = new Uint8Array(nReg).fill(1);
      let P = buildRegionalPuzzle(rows, cols, loop, owner, numbered, name);
      if (!solvedByGeneratorRules(P, upto).solved) continue;
      // Prune numbers without merging blank pentominoes (keeps all 12 pentomino shapes intact!)
      let left = nReg;
      for (const g of shuffle([...Array(nReg).keys()], rng)) {
        if (Date.now() > deadline || left - 1 < minNumbered * nReg) break;
        numbered[g] = 0;
        const Q = buildRegionalPuzzle(rows, cols, loop, owner, numbered, name);
        if (solvedByGeneratorRules(Q, upto).solved) { P = Q; left--; } else numbered[g] = 1;
      }
      const r = rate(P);
      if (!r.solved || r.tier === 'Unsolved' || r.work < minWork(r.tier, rows * cols)) continue;
      const sol = decodeSolution(P, P.solution);
      if (!checkSolved(P, Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0)), sol.e)) continue;
      P.rules = r.rules; P.tier = r.tier; P.score = r.score;
      return P;
    }
  }
  return null;
}

function makeOne(task) {
  const { mode, seed, rows, cols, targetTier, spec } = task;
  const rng = makeRng(seed);
  if (mode === 'hex6' || mode === 'hex7' || mode === 'hex-side-4' || mode === 'hex-side-5') {
    const res = generateHexRegional(rows, cols, rng, {
      name: spec.radius != null ? `REGL-HEX-SIDE-${spec.radius + 1}-${seed}` : `REGL-HEX-${rows}x${cols}-${seed}`,
      radius: spec.radius ?? null,
      voidStyle: spec.voidStyle || null,
      kind: spec.kind,
      avgSize: spec.avgSize,
      maxSize: spec.maxSize || 6,
      minHoleShare: spec.minHoleShare,
      keep: spec.keep,
      minTier: spec.minTier || null,
      maxTier: spec.maxTier || null,
      budgetMs: spec.radius >= 4 ? 15000 : rows >= 7 ? 14000 : 10000,
    });
    if (!res) return { puzzle: null, targetTier, size: `${cols}x${rows}` };
    const P = res.puzzle;
    return { puzzle: P, key: symmetryKey(P), targetTier, size: `${cols}x${rows}` };
  }
  if (mode === 'ones') {
    const upto = targetTier === 'Medium' ? MEDIUM_UPTO : undefined;
    const minNumbered = targetTier === 'Medium' ? 0.90 : targetTier === 'Expert' ? 0.65 : 0.80;
    const res = generateRegional(rows, cols, rng, {
      name: `REGL-ONES-${rows}x${cols}-${seed}`,
      exactCount: 1,
      density: 0.24 + (seed % 3) * 0.008,
      maxSize: rows >= 8 ? 10 : 9,
      minNumbered,
      upto,
      budgetMs: rows >= 8 ? 11000 : 8000,
      restarts: 8,
    });
    if (!res) return { puzzle: null, targetTier, size: `${rows}x${cols}` };
    const P = res.puzzle;
    if (!P.clues.every((c) => c.n === 1)) return { puzzle: null, targetTier, size: `${rows}x${cols}` };
    const r = rate(P);
    if (!r.solved || r.tier === 'Unsolved' || r.work < minWork(r.tier, rows * cols)) return { puzzle: null, targetTier, size: `${rows}x${cols}` };
    P.rules = r.rules; P.tier = r.tier; P.score = r.score;
    return { puzzle: P, key: symmetryKey(P), targetTier, size: `${rows}x${cols}` };
  }
  if (mode === 'pentominoes') {
    const P = makePentomino(rows, cols, rng, {
      targetTier,
      name: `REGL-PENTOMINOES-${cols}x${rows}-${seed}`,
      budgetMs: 12000,
    });
    if (!P) return { puzzle: null, targetTier, size: `${cols}x${rows}` };
    return { puzzle: P, key: symmetryKey(P), targetTier, size: `${cols}x${rows}` };
  }
  if (mode === 'gentle') {
    const res = generateRegional(rows, cols, rng, {
      name: `REGL-GENTLE-${rows}x${cols}-${seed}`,
      density: 0.22 + (seed % 5) * 0.015,
      avgSize: rows <= 6 ? 3.5 : 4,
      maxSize: 7,
      spread: 0.35,
      upto: BEGINNER_UPTO,
      minNumbered: 0.35,
      budgetMs: 8000,
      restarts: 8,
    });
    if (!res) return { puzzle: null, targetTier, size: `${rows}x${cols}` };
    const P = res.puzzle, r = rate(P);
    if (!r.solved || r.tier !== 'Beginner') return { puzzle: null, targetTier, size: `${rows}x${cols}` };
    P.rules = r.rules; P.tier = r.tier; P.score = r.score;
    return { puzzle: P, key: symmetryKey(P), targetTier, size: `${rows}x${cols}` };
  }
  return { puzzle: null, targetTier, size: '' };
}

if (!isMainThread) {
  parentPort.on('message', (task) => parentPort.postMessage(makeOne(task)));
} else {
  const root = new URL('..', import.meta.url).pathname;
  const mode = process.argv[2];
  const CONFIGS = {
    gentle: {
      bookId: 'regional-gentle', prefix: 'REGL-GENTLE', isHex: false,
      sizes: [[6, 6, '6x6'], [8, 8, '8x8']],
      poolFile: (s) => `tools/library/regl_gentle_${s}.csv`,
      shares: { Beginner: 1 },
    },
    hex6: {
      bookId: 'regional-hex-6x6', prefix: 'REGL-HEX-6x6', isHex: true,
      sizes: [[6, 6, '6x6']],
      poolFile: (s) => `tools/library/regl_hex_${s}.csv`,
      extraRead: ['data/regional-hex.csv'],
    },
    hex7: {
      bookId: 'regional-hex-7x7', prefix: 'REGL-HEX-7x7', isHex: true,
      sizes: [[7, 7, '7x7']],
      poolFile: (s) => `tools/library/regl_hex_${s}.csv`,
      extraRead: ['data/regional-hex.csv'],
    },
    'hex-side-4': {
      bookId: 'regional-hex-side-4', prefix: 'REGL-HEX-SIDE-4', isHex: true, radius: 3, maxPerHolePat: 3,
      sizes: [[7, 7, '7x7']],
      poolFile: () => 'tools/library/regl_hex_side4.csv',
      extraRead: [],
    },
    'hex-side-5': {
      bookId: 'regional-hex-side-5', prefix: 'REGL-HEX-SIDE-5', isHex: true, radius: 4, maxPerHolePat: 3,
      sizes: [[9, 9, '9x9']],
      poolFile: () => 'tools/library/regl_hex_side5.csv',
      extraRead: [],
    },
    ones: {
      bookId: 'regional-ones', prefix: 'REGL-ONES', isHex: false,
      sizes: [[6, 8, '6x8'], [8, 8, '8x8']],
      poolFile: (s) => `tools/library/regl_ones_${s}.csv`,
      extraRead: [],
    },
    pentominoes: {
      bookId: 'regional-pentominoes', prefix: 'REGL-PENTOMINOES', isHex: false,
      sizes: [[6, 10, '10x6'], [5, 12, '12x5']],
      poolFile: (s) => `tools/library/regl_pentominoes_${s}.csv`,
      extraRead: [],
    },
  };
  if (!(mode in CONFIGS)) {
    console.error('usage: node tools/generate_regional_pools.mjs hex6|hex7|ones|pentominoes [--jobs N] [--seed S]');
    process.exit(1);
  }
  const cfg = CONFIGS[mode];
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? +process.argv[i + 1] : d; };
  const target = arg('count', bookSize(cfg.bookId));
  const jobs = Math.max(1, arg('jobs', Math.min(8, Math.max(1, os.availableParallelism() - 1))));
  const seed0 = arg('seed', 11);
  const wantTier = tierQuotas(target, bookShares(cfg.bookId));
  const activeTiers = Object.keys(wantTier);
  const outPath = path.join(root, `data/${cfg.bookId}.csv`);

  // Deduplicate against all OTHER shipped books
  const otherSeen = new Set();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data/manifest.json'), 'utf8'));
  for (const b of manifest.books) {
    if (b.hidden || b.id === cfg.bookId) continue;
    const fp = path.join(root, b.file);
    if (fs.existsSync(fp)) for (const p of parseCsv(fs.readFileSync(fp, 'utf8'))) otherSeen.add(symmetryKey(p));
  }

  const sizeMap = new Map(cfg.sizes.map(([r, c, s]) => [`${Math.min(r, c)}x${Math.max(r, c)}`, s]));
  const poolSeen = new Set();
  const patCounts = new Map();
  const holePatKey = (p) => {
    if (cfg.radius == null) return null;
    const R = cfg.radius, side = 2 * R + 1, outer = hexPolygonVoids(R), syms = hexPolygonSymmetries(R);
    const boxes = [];
    for (let i = 0; i < side * side; i++) if (!outer.has(i) && p.solution[i] === 'x') boxes.push(i);
    let best = null;
    for (const s of syms) {
      const bits = new Array(side * side).fill('0');
      for (const i of boxes) { const [r, c] = s.cell((i / side) | 0, i % side); bits[r * side + c] = '1'; }
      const k = bits.join('');
      if (best === null || k < best) best = k;
    }
    return best;
  };
  const poolByTier = Object.fromEntries(TIERS.map((t) => [t, []]));
  const poolBySize = Object.fromEntries(cfg.sizes.map(([, , s]) => [s, []]));
  const haveTS = Object.fromEntries(TIERS.map((t) => [t, Object.fromEntries(cfg.sizes.map(([, , s]) => [s, 0]))]));
  let poolTotal = 0;

  const addToPool = (p, { verify = false } = {}) => {
    const sk = sizeKey(p);
    const szLabel = sizeMap.get(sk);
    if (!szLabel) return false;
    if (cfg.isHex && p.grid !== 'hex') return false;
    if (!cfg.isHex && p.grid === 'hex') return false;
    if (cfg.radius != null && !isHexPolygon(p)) return false;
    if (mode === 'ones' && !p.clues.every((c) => c.n === 1)) return false;
    const k = symmetryKey(p);
    if (otherSeen.has(k) || poolSeen.has(k)) return false;
    if (verify) {
      const C = compile(p);
      if (cfg.isHex) {
        const d = hexDifficulty(C);
        if (!d) return false;
        if (d.rules) p.rules = d.rules;
        p.tier = d.tier; p.score = d.score;
      } else {
        const r = rate(C);
        if (!r.solved || r.tier === 'Unsolved' || r.work < minWork(r.tier, p.rows * p.cols)) return false;
        p.rules = r.rules; p.tier = r.tier; p.score = r.score;
      }
    }
    if (!TIERS.includes(p.tier)) return false;
    if (cfg.maxPerHolePat) {
      const hk = holePatKey(p);
      if ((patCounts.get(hk) || 0) >= cfg.maxPerHolePat) return false;
      patCounts.set(hk, (patCounts.get(hk) || 0) + 1);
    }
    poolSeen.add(k);
    poolByTier[p.tier].push(p);
    poolBySize[szLabel].push(p);
    haveTS[p.tier][szLabel]++;
    poolTotal++;
    return true;
  };

  // Reuse existing pools + shipped CSVs (using cached parallel rateAll for square books!)
  const readPaths = [
    outPath,
    ...cfg.sizes.map(([, , s]) => path.join(root, cfg.poolFile(s))),
    ...cfg.extraRead.map((rel) => path.join(root, rel)),
  ];
  const rawReuse = [];
  const rawSeen = new Set();
  for (const fp of readPaths) {
    if (!fs.existsSync(fp)) continue;
    for (const p of parseCsv(fs.readFileSync(fp, 'utf8'))) {
      const k = symmetryKey(p);
      if (otherSeen.has(k) || rawSeen.has(k)) continue;
      if (!sizeMap.has(sizeKey(p))) continue;
      rawSeen.add(k);
      rawReuse.push(p);
    }
  }
  let reused = 0;
  if (rawReuse.length && !cfg.isHex) {
    const ratings = await rateAll(rawReuse, { jobs, cache: path.join(root, 'tools/library/ratings.jsonl') });
    rawReuse.forEach((p, i) => {
      const r = ratings[i];
      if (!r || r.tier === 'Unsolved' || r.work < minWork(r.tier, p.rows * p.cols)) return;
      p.rules = r.rules; p.tier = r.tier; p.score = r.score;
      if (addToPool(p, { verify: false })) reused++;
    });
  } else {
    for (const p of rawReuse) if (addToPool(p, { verify: true })) reused++;
  }
  const summary = () => activeTiers.map((t) => `${t}:${poolByTier[t].length}/${wantTier[t]}`).join(' ');
  console.log(`[${mode}] Reused ${reused} valid puzzles -> ${summary()}`);

  const savePools = () => {
    for (const [, , s] of cfg.sizes) {
      const fp = path.join(root, cfg.poolFile(s));
      const list = poolBySize[s].slice().sort(byTierScore);
      if (list.length) fs.writeFileSync(fp, toCsv(list));
    }
  };

  // Target per-(tier, size) evenly across sizes
  const targetTS = {};
  for (const t of activeTiers) {
    const n = wantTier[t], m = cfg.sizes.length;
    targetTS[t] = Object.fromEntries(cfg.sizes.map(([, , s], i) => [s, Math.floor(n / m) + (i < n % m ? 1 : 0)]));
  }

  const hexSpecFor = (t, rows, idx) => {
    if (cfg.radius === 3) {
      const combos = [
        ['center', 'trihex'], ['center', 'tetrahex'], ['center', 'symmetric'],
        ['pair', 'symmetric'], ['pair', 'blobs'], ['scattered2', 'blobs'], ['scattered3', 'blobs'],
      ];
      const [voidStyle, kind] = combos[idx % combos.length];
      const avgSize = kind === 'trihex' ? 3 : kind === 'tetrahex' ? 4 : 3.5;
      if (t === 'Beginner') return { radius: 3, voidStyle, kind, avgSize, maxSize: 6, minHoleShare: 0.22, keep: 0.80, maxTier: 'Beginner' };
      if (t === 'Medium') return { radius: 3, voidStyle, kind, avgSize, maxSize: 6, minHoleShare: 0.21, keep: 0.50, maxTier: 'Medium' };
      if (t === 'Hard') return { radius: 3, voidStyle, kind, avgSize, maxSize: 6, minHoleShare: 0.20, keep: 0, minTier: 'Hard', maxTier: 'Hard' };
      return { radius: 3, voidStyle, kind, avgSize, maxSize: 6, minHoleShare: 0.20, keep: 0, minTier: 'Expert', maxTier: null };
    }
    if (cfg.radius === 4) {
      const combos = [
        ['sym4', 'trihex'], ['scattered4', 'trihex'], ['sym4', 'symmetric'],
        ['center-pair', 'symmetric'], ['scattered3', 'blobs'], ['scattered4', 'blobs'],
      ];
      const [voidStyle, kind] = combos[idx % combos.length];
      const avgSize = kind === 'trihex' ? 3 : 3.2;
      if (t === 'Beginner') return { radius: 4, voidStyle, kind, avgSize, maxSize: 5, minHoleShare: 0.23, keep: 0.85, maxTier: 'Beginner' };
      if (t === 'Medium') return { radius: 4, voidStyle, kind, avgSize, maxSize: 5, minHoleShare: 0.22, keep: 0.65, maxTier: 'Medium' };
      if (t === 'Hard') return { radius: 4, voidStyle, kind, avgSize, maxSize: 5, minHoleShare: 0.21, keep: 0.15, minTier: 'Hard', maxTier: 'Hard' };
      return { radius: 4, voidStyle, kind, avgSize, maxSize: 5, minHoleShare: 0.20, keep: 0, minTier: 'Expert', maxTier: null };
    }
    const kinds = rows === 6 ? ['trihex', 'tetrahex', 'symmetric', 'blobs'] : ['symmetric', 'blobs'];
    const kind = kinds[idx % kinds.length];
    const avgSize = kind === 'trihex' ? 3 : kind === 'tetrahex' ? 4 : rows >= 7 ? 4 : 3.5;
    if (t === 'Beginner') return { kind, avgSize, maxSize: 6, minHoleShare: 0.25, keep: 0.80, maxTier: 'Beginner' };
    if (t === 'Medium') return { kind, avgSize, maxSize: 6, minHoleShare: 0.24, keep: 0.55, maxTier: 'Medium' };
    if (t === 'Hard') return { kind, avgSize: rows >= 7 ? 5.0 : avgSize, maxSize: rows >= 7 ? 7 : 6, minHoleShare: rows >= 7 ? 0.22 : 0.22, keep: 0, minTier: 'Hard', maxTier: 'Hard' };
    return { kind, avgSize, maxSize: 6, minHoleShare: 0.21, keep: 0, minTier: 'Expert', maxTier: null };
  };

  const rng = makeRng(seed0 * 65537 + target);
  let attempts = 0, newAdded = 0, nextSeed = seed0 * 100000;
  const maxAttempts = target * 25;
  const start = Date.now();
  const inflightTS = Object.fromEntries(TIERS.map((t) => [t, Object.fromEntries(cfg.sizes.map(([, , s]) => [s, 0]))]));

  const pickCell = () => {
    const cands = [];
    for (const t of activeTiers) {
      for (const [rows, cols, s] of cfg.sizes) {
        const need = targetTS[t][s] - haveTS[t][s] - inflightTS[t][s] * 0.5;
        if (need > 0) cands.push({ t, rows, cols, s, score: (need / Math.max(1, targetTS[t][s])) + rng() * 0.25 });
      }
    }
    if (!cands.length) return null;
    cands.sort((a, b) => b.score - a.score);
    return cands[0];
  };

  function nextTask() {
    if (attempts >= maxAttempts) return null;
    const cell = pickCell();
    if (!cell) return null;
    attempts++;
    inflightTS[cell.t][cell.s]++;
    const spec = cfg.isHex ? hexSpecFor(cell.t, cell.rows, attempts) : null;
    return { mode, seed: ++nextSeed, rows: cell.rows, cols: cell.cols, targetTier: cell.t, size: cell.s, spec };
  }

  const workers = Array.from({ length: jobs }, () => new Worker(new URL(import.meta.url)));
  let inflight = 0, done = false;

  function finish() {
    if (done) return;
    done = true;
    for (const w of workers) w.terminate();
    savePools();
    const chosen = [];
    for (const [ti, t] of activeTiers.entries()) {
      const picked = pickSpread(poolByTier[t], wantTier[t], { group: (p) => sizeKey(p), tieShift: ti });
      chosen.push(...picked.map((p) => ({ ...p })));
    }
    chosen.sort(byTierScore);
    const pad = target >= 1000 ? 4 : 3;
    chosen.forEach((p, i) => { p.name = `${cfg.prefix}-${String(i + 1).padStart(pad, '0')}`; });
    fs.writeFileSync(outPath, toCsv(chosen));
    const sec = ((Date.now() - start) / 1000).toFixed(1);
    const bySize = {};
    for (const p of chosen) { const k = sizeKey(p); bySize[k] = (bySize[k] || 0) + 1; }
    console.log(`\n[${mode}] Wrote ${chosen.length}/${target} puzzles to ${outPath} (pool: ${poolTotal}) in ${sec}s (${attempts} tries)`);
    console.log('Tiers:', activeTiers.map((t) => `${t}:${chosen.filter((p) => p.tier === t).length}/${wantTier[t]}`).join(' '), ' Sizes:', JSON.stringify(bySize));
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
      inflightTS[res.targetTier][res.size] = Math.max(0, inflightTS[res.targetTier][res.size] - 1);
      if (res.puzzle) {
        const added = addToPool(res.puzzle, { verify: false });
        if (added) {
          newAdded++;
          if (newAdded % 50 === 0) savePools();
          if (poolTotal % 40 === 0) {
            const sec = ((Date.now() - start) / 1000).toFixed(1);
            console.log(`[${mode} ${sec}s] pool=${poolTotal} (${attempts} tries)  ${summary()}`);
          }
        }
      }
      dispatch(w);
    });
    w.on('error', (err) => { console.error(err); process.exit(1); });
    dispatch(w);
  }
}
