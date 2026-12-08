// Multi-threaded generator for the Regional: Symmetric books:
//   - Default (layout symmetry): symmetric region layouts with free clues/boxes/loop
//   - --exact (exact clue symmetry): symmetric region layouts AND identical clue numbers/boxes across orbits
//
//   node tools/generate_regional_symmetry.mjs --size 8x8  --count 100 --jobs 8
//   node tools/generate_regional_symmetry.mjs --size 8x8  --count 100 --jobs 8 --exact
//   node tools/generate_regional_symmetry.mjs --size 10x10 --count 100 --jobs 8 --exact
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { toCsv, parseCsv, compile, symmetryKey } from '../js/logic.js';
import { makeRng } from '../js/generator.js';
import { generateSymmetricRegional } from '../js/generator_regional_symmetry.js';
import { rate, BEGINNER_UPTO, RULES } from '../js/rating.js';
import { byTierScore, tierQuotas, TIER_SHARES, minWork } from './quota.mjs';

const TIERS = ['Beginner', 'Medium', 'Hard', 'Expert'];
const MEDIUM_UPTO = RULES.findIndex((r) => r.band === 'Hard');

// Symmetry family mix: ~50%+ primary (rot180, mirror, diagonal), ~18% translations (vsplit, hsplit, quadrants),
// ~30% hybrids (point symmetry + translation, plus double_mirror).
const FAMILIES = [
  // Primary point symmetries
  { id: 'rot180', sym: 'rot180', tile: 'none', weight: 3.4 },
  { id: 'mirror', sym: 'mirror', tile: 'none', weight: 3.4 },
  { id: 'diagonal', sym: 'diagonal', tile: 'none', weight: 3.4 },
  // Pure translations
  { id: 'vsplit', sym: 'none', tile: 'vsplit', weight: 0.7 },
  { id: 'hsplit', sym: 'none', tile: 'hsplit', weight: 0.7 },
  { id: 'quadrants', sym: 'none', tile: 'quadrants', weight: 0.7 },
  // Hybrids
  { id: 'mirror+vsplit', sym: 'mirror', tile: 'vsplit', weight: 0.6 },
  { id: 'rot180+hsplit', sym: 'rot180', tile: 'hsplit', weight: 0.6 },
  { id: 'hmirror+hsplit', sym: 'hmirror', tile: 'hsplit', weight: 0.5 },
  { id: 'mirror+quadrants', sym: 'mirror', tile: 'quadrants', weight: 0.5 },
  { id: 'rot180+quadrants', sym: 'rot180', tile: 'quadrants', weight: 0.5 },
  { id: 'diagonal+quadrants', sym: 'diagonal', tile: 'quadrants', weight: 0.6 },
  { id: 'double_mirror', sym: 'double_mirror', tile: 'none', weight: 0.5 },
];

// Exact-clue symmetry families (rot180, mirror, hmirror, twin halves vsplit/hsplit, plus 4-fold rot90 on 10x10+).
// (Exact diagonal without voids is mathematically infeasible for N >= 6.)
const EXACT_FAMILIES = [
  { id: 'rot180', sym: 'rot180', tile: 'none', weight: 2.8, minDim: 6 },
  { id: 'mirror', sym: 'mirror', tile: 'none', weight: 2.4, minDim: 6 },
  { id: 'hmirror', sym: 'hmirror', tile: 'none', weight: 1.4, minDim: 6 },
  { id: 'rot90', sym: 'rot90', tile: 'none', weight: 1.8, minDim: 10 },
  { id: 'vsplit', sym: 'none', tile: 'vsplit', weight: 1.4, minDim: 6 },
  { id: 'hsplit', sym: 'none', tile: 'hsplit', weight: 1.4, minDim: 6 },
];

function makeOne(task) {
  const { rows, cols, fam, seed, mode, minNumbered, exact } = task;
  const rng = makeRng(seed);
  const avgSize = fam.tile === 'quadrants'
    ? (rows <= 8 ? 3.2 : 3.8)
    : (rows <= 8 ? 4.0 : 4.5);
  const maxSize = fam.tile === 'quadrants' && rows <= 8 ? 6 : 8;
  const density = mode === 'easy' ? 0.23 : (0.19 + (seed % 5) * 0.015);
  const budgetMs = exact ? (rows <= 8 ? 14000 : 24000) : (rows <= 8 ? 10000 : 18000);
  const upto = mode === 'easy' ? BEGINNER_UPTO : mode === 'medium' ? MEDIUM_UPTO : undefined;
  const res = generateSymmetricRegional(rows, cols, rng, {
    sym: fam.sym, tile: fam.tile,
    exactSym: !!exact,
    density, avgSize, maxSize,
    minNumbered,
    upto,
    name: `REGL-${exact ? 'XSYM' : 'SYM'}-${rows}x${cols}-${seed}`,
    budgetMs,
    restarts: mode === 'easy' ? 24 : 30,
  });
  if (!res) return null;
  const P = res.puzzle;
  const r = rate(P);
  if (!r.solved || r.tier === 'Unsolved') return null;
  if (r.work < minWork(r.tier, rows * cols)) return null;
  P.rules = r.rules; P.tier = r.tier; P.score = r.score;
  return {
    puzzle: P,
    famId: fam.id,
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
  const target = Number(arg('count', 100));
  const jobs = Math.max(1, Number(arg('jobs', Math.min(8, Math.max(1, os.availableParallelism() - 1)))));
  const seed0 = Number(arg('seed', 1));
  const exact = process.argv.includes('--exact');
  const bookId = exact ? `regional-exact-sym-${sizeStr}` : `regional-symmetric-${sizeStr}`;
  const outPath = arg('out', path.join(root, `data/${bookId}.csv`));
  const poolPath = arg('pool', path.join(root, `tools/library/regl_${exact ? 'xsym' : 'sym'}_${sizeStr}.csv`));
  const activeFamilies = exact ? EXACT_FAMILIES.filter((f) => rows >= f.minDim) : FAMILIES;

  // Exact standard book tier quotas from tools/quota.mjs (10 Beginner / 40 Medium / 40 Hard / 10 Expert for 100)
  const want = tierQuotas(target, TIER_SHARES);

  // Deduplicate against all existing shipped books so audit_books never flags cross-book duplicates
  const seen = new Set();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data/manifest.json'), 'utf8'));
  for (const b of manifest.books) {
    if (b.hidden || b.id === bookId) continue;
    const fp = path.join(root, b.file);
    if (fs.existsSync(fp)) {
      for (const p of parseCsv(fs.readFileSync(fp, 'utf8'))) seen.add(symmetryKey(p));
    }
  }

  const buckets = Object.fromEntries(TIERS.map((t) => [t, []]));
  const famCount = new Map();
  let accepted = 0;

  // Optionally reuse already-generated valid puzzles from the pool that satisfy minWork
  if (process.argv.includes('--reuse') && fs.existsSync(poolPath)) {
    for (const p of parseCsv(fs.readFileSync(poolPath, 'utf8'))) {
      const k = symmetryKey(p);
      if (seen.has(k) || p.rows !== rows || p.cols !== cols) continue;
      const r = rate(compile(p));
      if (!r.solved || r.tier === 'Unsolved' || r.work < minWork(r.tier, rows * cols)) continue;
      if (buckets[r.tier].length >= want[r.tier]) continue;
      p.rules = r.rules; p.tier = r.tier; p.score = r.score;
      seen.add(k);
      buckets[r.tier].push(p);
      accepted++;
    }
    console.log(`Reused ${accepted}/${target} valid puzzles from ${poolPath}`);
  }

  const rng = makeRng(seed0 * 4999 + rows * 31);

  const pickFamily = (needBeginnerOnly) => {
    const elig = needBeginnerOnly
      ? activeFamilies.filter((f) => f.tile !== 'quadrants' || rows >= 10 || f.sym === 'none')
      : activeFamilies;
    const weights = elig.map((f) => f.weight / (1 + (famCount.get(f.id) || 0) * 0.5));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = rng() * total;
    for (let i = 0; i < elig.length; i++) { r -= weights[i]; if (r <= 0) return elig[i]; }
    return elig[elig.length - 1];
  };

  const neededTiers = () => TIERS.filter((t) => buckets[t].length < want[t]);
  let attempts = 0, nextSeed = seed0 * 100000;
  const maxAttempts = target * 30;
  const start = Date.now();
  const summary = () => TIERS.map((t) => `${t}:${buckets[t].length}/${want[t]}`).join(' ');

  function nextTask() {
    const need = neededTiers();
    if (!need.length || attempts >= maxAttempts) return null;
    attempts++;
    const needBeg = buckets.Beginner.length < want.Beginner;
    const needMed = buckets.Medium.length < want.Medium;
    const needHardOrExp = buckets.Hard.length < want.Hard || buckets.Expert.length < want.Expert;
    const mode = needBeg && (!needMed && !needHardOrExp || rng() < 0.22) ? 'easy'
      : needMed && (!needHardOrExp || rng() < 0.35) ? 'medium'
      : 'full';
    const fam = pickFamily(mode === 'easy');
    const minNumbered = mode === 'easy' ? 0.65 : mode === 'medium' ? 0.45 : (needHardOrExp && !needMed ? 0.20 : 0.35);
    return { rows, cols, fam, seed: ++nextSeed, mode, minNumbered, exact };
  }

  const workers = Array.from({ length: jobs }, () => new Worker(new URL(import.meta.url)));
  let inflight = 0, done = false;

  function finish() {
    if (done) return;
    done = true;
    for (const w of workers) w.terminate();
    const chosen = TIERS.flatMap((t) => buckets[t]).sort(byTierScore);
    const prefix = exact ? 'REGL-XSYM' : 'REGL-SYM';
    chosen.forEach((p, i) => { p.name = `${prefix}-${sizeStr}-${String(i + 1).padStart(3, '0')}`; });
    const csv = toCsv(chosen);
    fs.writeFileSync(outPath, csv);
    fs.writeFileSync(poolPath, csv);
    const sec = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`\nWrote ${chosen.length} puzzles to ${outPath} in ${sec}s (${attempts} attempts)`);
    console.log('Tiers:', summary());
    console.log('Families:', [...famCount.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(' '));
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
      if (res && !seen.has(res.key)) {
        const t = res.puzzle.tier;
        if (buckets[t].length < want[t]) {
          seen.add(res.key);
          buckets[t].push(res.puzzle);
          famCount.set(res.famId, (famCount.get(res.famId) || 0) + 1);
          accepted++;
          if (accepted % 10 === 0 || !neededTiers().length) {
            const sec = ((Date.now() - start) / 1000).toFixed(1);
            console.log(`[${sec}s] ${accepted}/${target} (${attempts} tries)  ${summary()}`);
          }
        }
      }
      if (!neededTiers().length || attempts >= maxAttempts) {
        if (inflight === 0) finish();
      } else {
        dispatch(w);
      }
    });
    w.on('error', (err) => { console.error(err); process.exit(1); });
    dispatch(w);
  }
}
