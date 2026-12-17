// Multi-threaded targeted pool generator & book builder for regular-hexagon Arrow Hex books:
//   node tools/build_hex_arrows.mjs --radius 2|3|4|5 [--count 100] [--jobs 8] [--seed 1]
//
// Builds data/hex-side-<radius+1>.csv (100 puzzles, D6-deduped, capped hole-pattern repeats, tier-balanced by hexDifficulty).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { toCsv, parseCsv, compile, symmetryKey, hexPolygonVoids, hexPolygonSymmetries } from '../js/logic.js';
import { makeRng } from '../js/generator.js';
import { generateHex } from '../js/generator_hex.js';
import { hexDifficulty } from '../js/hexhint.js';
import { byTierScore, bookShares, tierQuotas, pickSpread, STAND_INS } from './quota.mjs';

const TIERS = ['Beginner', 'Medium', 'Hard', 'Expert'];

/** Canonical non-loop cell mask (holes = arrows + boxes, excluding outer voids) under all 12 D6 symmetries. */
function holePatternKey(p, radius) {
  const side = 2 * radius + 1, outer = hexPolygonVoids(radius), syms = hexPolygonSymmetries(radius);
  const holes = [];
  for (let i = 0; i < side * side; i++) {
    if (outer.has(i)) continue;
    const ch = p.solution[i];
    if (ch === 'x' || ch === '#') holes.push(i);
  }
  let best = null;
  for (const s of syms) {
    const bits = new Array(side * side).fill('0');
    for (const i of holes) {
      const [r, c] = s.cell((i / side) | 0, i % side);
      bits[r * side + c] = '1';
    }
    const key = bits.join('');
    if (best === null || key < best) best = key;
  }
  return best;
}

function makeOne(task) {
  const { radius, seed, targetTier } = task;
  const side = radius + 1;
  const keepArrows = targetTier === 'Beginner' ? (radius >= 3 ? 0.78 : 0.72)
    : targetTier === 'Medium' ? (radius >= 5 ? 0.70 : radius >= 4 ? 0.62 : 0.45)
    : targetTier === 'Hard' ? (radius >= 5 ? 0.48 : 0.0)
    : 0;
  const redirect = targetTier === 'Beginner' ? 0 : targetTier === 'Medium' && radius >= 4 ? 0 : targetTier === 'Hard' && radius >= 5 ? 1 : 2;
  const budgetMs = radius >= 5 ? 25000 : radius >= 4 ? 12000 : 6000;
  const g = generateHex(0, 0, makeRng(seed), { name: `HEX-SIDE-${side}-${seed}`, radius, keepArrows, redirect, budgetMs });
  if (g.fail) return { puzzle: null, targetTier };
  const P = g.puzzle;
  const d = hexDifficulty(P);
  if (!d) return { puzzle: null, targetTier };
  return {
    targetTier,
    puzzle: {
      name: P.name, grid: 'hex', rows: P.rows, cols: P.cols, clues: P.clues,
      solution: P.solution, rules: d.rules || '', tier: d.tier, score: d.score, boxes: [],
    },
  };
}

if (!isMainThread) {
  parentPort.on('message', (task) => parentPort.postMessage(makeOne(task)));
} else {
  const root = new URL('..', import.meta.url).pathname;
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? +process.argv[i + 1] : d; };
  const radius = arg('radius', 3);
  const side = radius + 1;
  const bookId = `hex-side-${side}`;
  const target = arg('count', 100);
  const jobs = Math.max(1, arg('jobs', Math.min(8, Math.max(1, os.availableParallelism() - 1))));
  const seed0 = arg('seed', 1);
  const maxPerHolePat = radius <= 2 ? 6 : 2;
  const shares = bookShares(bookId);
  const wantTier = tierQuotas(target, shares);
  const activeTiers = Object.keys(wantTier);
  const outPath = path.join(root, `data/${bookId}.csv`);
  const poolPath = path.join(root, `tools/library/hex_side_${side}.csv`);

  const poolSeen = new Set();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data/manifest.json'), 'utf8'));
  for (const b of manifest.books) {
    if (b.hidden || b.id === bookId) continue;
    const fp = path.join(root, b.file);
    if (!fs.existsSync(fp)) continue;
    for (const p of parseCsv(fs.readFileSync(fp, 'utf8'))) if (p.grid === 'hex' && p.rows === 2 * radius + 1 && p.cols === 2 * radius + 1) poolSeen.add(symmetryKey(p));
  }
  const patCounts = new Map();
  const poolByTier = Object.fromEntries(TIERS.map((t) => [t, []]));
  const allPool = [];

  const addToPool = (p, { verify = false } = {}) => {
    if (p.grid !== 'hex' || p.rows !== 2 * radius + 1 || p.cols !== 2 * radius + 1) return false;
    const k = symmetryKey(p);
    if (poolSeen.has(k)) return false;
    if (verify) {
      const d = hexDifficulty(compile(p));
      if (!d) return false;
      if (d.rules) p.rules = d.rules;
      p.tier = d.tier; p.score = d.score;
    }
    if (!TIERS.includes(p.tier)) return false;
    const hk = holePatternKey(p, radius);
    if ((patCounts.get(hk) || 0) >= maxPerHolePat) return false;
    poolSeen.add(k);
    patCounts.set(hk, (patCounts.get(hk) || 0) + 1);
    poolByTier[p.tier].push(p);
    allPool.push(p);
    return true;
  };

  let reused = 0;
  for (const fp of [outPath, poolPath]) {
    if (!fs.existsSync(fp)) continue;
    for (const p of parseCsv(fs.readFileSync(fp, 'utf8'))) if (addToPool(p, { verify: true })) reused++;
  }
  const summary = () => activeTiers.map((t) => `${t}:${poolByTier[t].length}/${wantTier[t]}`).join(' ');
  console.log(`[${bookId}] Reused ${reused} -> ${summary()}`);

  const savePool = () => {
    if (!allPool.length) return;
    fs.mkdirSync(path.dirname(poolPath), { recursive: true });
    fs.writeFileSync(poolPath, toCsv(allPool.slice().sort(byTierScore)));
  };

  // Cap futile chasing of ultra-scarce tiers on tiny Side-3 (19 cells rarely makes Hard/Expert)
  const tierAttempts = Object.fromEntries(TIERS.map((t) => [t, 0]));
  const maxTierAttempts = (t) => (radius <= 2 && (t === 'Hard' || t === 'Expert') ? 120 : target * 12);
  const inflightTier = Object.fromEntries(TIERS.map((t) => [t, 0]));
  const rng = makeRng(seed0 * 7919 + radius * 101);
  let attempts = 0, newAdded = 0, nextSeed = seed0 * 100000;
  const maxAttempts = target * 14;
  const start = Date.now();

  const pickTier = () => {
    const cands = [];
    for (const t of activeTiers) {
      if (tierAttempts[t] >= maxTierAttempts(t)) continue;
      const need = wantTier[t] - poolByTier[t].length - inflightTier[t] * 0.5;
      if (need > 0) cands.push({ t, score: need / Math.max(1, wantTier[t]) + rng() * 0.25 });
    }
    if (cands.length) { cands.sort((a, b) => b.score - a.score); return cands[0].t; }
    // If all non-capped tiers are satisfied, check if total available across activeTiers < target (backfill!)
    const totalAvail = activeTiers.reduce((s, t) => s + poolByTier[t].length, 0);
    if (totalAvail + Object.values(inflightTier).reduce((a, b) => a + b, 0) < target) {
      return radius <= 2 ? 'Medium' : 'Hard';
    }
    return null;
  };

  function nextTask() {
    if (attempts >= maxAttempts) return null;
    const t = pickTier();
    if (!t) return null;
    attempts++;
    tierAttempts[t]++;
    inflightTier[t]++;
    return { radius, seed: ++nextSeed, targetTier: t };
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
      for (const p of pickSpread(poolByTier[t], wantTier[t], { tieShift: ti })) {
        const k = symmetryKey(p);
        if (!used.has(k)) { used.add(k); chosen.push({ ...p }); }
      }
    }
    for (const t of STAND_INS.filter((x) => x in wantTier)) {
      if (chosen.length >= target) break;
      const rem = poolByTier[t].filter((p) => !used.has(symmetryKey(p)));
      for (const p of pickSpread(rem, target - chosen.length)) {
        const k = symmetryKey(p);
        if (!used.has(k)) { used.add(k); chosen.push({ ...p }); }
      }
    }
    chosen.sort(byTierScore);
    chosen.forEach((p, i) => { p.name = `HEX-SIDE-${side}-${String(i + 1).padStart(3, '0')}`; });
    fs.writeFileSync(outPath, toCsv(chosen));
    const sec = ((Date.now() - start) / 1000).toFixed(1);
    const uniquePats = new Set(chosen.map((p) => holePatternKey(p, radius))).size;
    console.log(`[${bookId}] Wrote ${chosen.length}/${target} to ${outPath} in ${sec}s (${attempts} tries, uniqHolePats=${uniquePats}/${chosen.length})`);
    console.log('Tiers:', activeTiers.map((t) => `${t}:${chosen.filter((p) => p.tier === t).length}/${wantTier[t]}`).join(' '));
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
      inflightTier[res.targetTier] = Math.max(0, inflightTier[res.targetTier] - 1);
      if (res.puzzle && addToPool(res.puzzle, { verify: false })) {
        newAdded++;
        if (newAdded % 25 === 0) savePool();
        if (allPool.length % 25 === 0) {
          console.log(`[${bookId} ${((Date.now() - start) / 1000).toFixed(0)}s] pool=${allPool.length} (${attempts} tries) ${summary()}`);
        }
      }
      dispatch(w);
    });
    w.on('error', (err) => { console.error(err); process.exit(1); });
    dispatch(w);
  }
}
