// Multi-threaded pool generator for Hex Regional, Square All-1s, and Square Gentle (Beginner) Regional puzzles.
//
//   node tools/generate_regional_pools.mjs hex    [--count 260] [--jobs N]
//   node tools/generate_regional_pools.mjs ones   [--count 240] [--jobs N]
//   node tools/generate_regional_pools.mjs gentle [--count 130] [--jobs N]
//
// Writes deduplicated pools into tools/library/regl_<mode>_<size>.csv (ready for tools/balance_books.mjs or direct assembly).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { toCsv, toCsvRow, parseCsv, symmetryKey, CSV_HEADER_REGIONAL, CSV_HEADER_HEX } from '../js/logic.js';
import { generateRegional, makeRng } from '../js/generator.js';
import { generateHexRegional } from '../js/generator_hex.js';
import { rate, BEGINNER_UPTO, RULES } from '../js/rating.js';
import { minWork } from './quota.mjs';

const MEDIUM_UPTO = RULES.findIndex((r) => r.band === 'Hard');

function makeOne(task) {
  const rng = makeRng(task.seed);
  if (task.mode === 'hex') {
    const res = generateHexRegional(task.rows, task.cols, rng, {
      name: task.name, kind: task.kind, avgSize: task.avgSize || 3.5, maxSize: 6,
      minHoleShare: task.minHoleShare || 0.24, keep: task.keep ?? 0, budgetMs: 12000,
    });
    if (!res) return null;
    const P = res.puzzle, d = res.difficulty;
    return { row: toCsvRow(P), key: symmetryKey(P), tier: d.tier, work: d.work, score: d.score, file: task.file };
  }
  if (task.mode === 'gentle') {
    const res = generateRegional(task.rows, task.cols, rng, {
      name: task.name, density: 0.22 + (task.seed % 5) * 0.015, avgSize: task.avgSize, maxSize: 7,
      spread: 0.35, upto: BEGINNER_UPTO, minNumbered: 0.35, budgetMs: 8000, restarts: 8,
    });
    if (!res) return null;
    const P = res.puzzle, r = rate(P);
    if (!r.solved || r.tier !== 'Beginner') return null;
    P.rules = r.rules; P.tier = r.tier; P.score = r.score;
    return { row: toCsvRow(P), key: symmetryKey(P), tier: r.tier, work: r.work, score: r.score, file: task.file };
  }
  if (task.mode === 'ones') {
    const res = generateRegional(task.rows, task.cols, rng, {
      name: task.name, exactCount: 1, density: task.density, maxSize: task.maxSize,
      minNumbered: task.minNumbered, upto: task.upto, budgetMs: task.budgetMs || 12000, restarts: 6,
    });
    if (!res) return null;
    const P = res.puzzle;
    if (!P.clues.every((c) => c.n === 1)) return null;
    const r = rate(P);
    if (!r.solved) return null;
    P.rules = r.rules; P.tier = r.tier; P.score = r.score;
    return { row: toCsvRow(P), key: symmetryKey(P), tier: r.tier, work: r.work, score: r.score, file: task.file };
  }
  return null;
}

if (!isMainThread) {
  parentPort.on('message', (task) => parentPort.postMessage(makeOne(task)));
} else {
  const root = new URL('..', import.meta.url).pathname;
  const mode = process.argv[2];
  if (!['hex', 'ones', 'gentle'].includes(mode)) {
    console.error('usage: node tools/generate_regional_pools.mjs hex|ones|gentle [--count N] [--jobs N] [--start S]');
    process.exit(1);
  }
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? +process.argv[i + 1] : d; };
  const target = arg('count', mode === 'gentle' ? 120 : 240);
  const jobs = Math.max(1, arg('jobs', Math.max(1, os.availableParallelism() - 1)));
  const startSeed = arg('start', 1);

  const tasks = [];
  const totalTasks = target * 3;
  for (let idx = 0; idx < totalTasks; idx++) {
    const seed = startSeed + idx;
    if (mode === 'hex') {
      // mix 6x6 (trihex, tetrahex, symmetric, blobs) and 7x7 (symmetric, blobs)
      const specs = [
        [6, 6, 'trihex', 3, 0.25, 0],
        [6, 6, 'tetrahex', 4, 0.25, 0],
        [6, 6, 'symmetric', 3.5, 0.24, 0],
        [6, 6, 'blobs', 3.5, 0.24, 0],
        [7, 7, 'symmetric', 4, 0.25, 0],
        [7, 7, 'blobs', 4, 0.25, 0],
        [6, 6, 'symmetric', 3.5, 0.26, 0.75],    // higher keep yields more Beginner/Medium
        [6, 6, 'trihex', 3, 0.26, 0.8],
      ];
      const [rows, cols, kind, avgSize, minHoleShare, keep] = specs[idx % specs.length];
      tasks.push({ mode, seed, rows, cols, kind, avgSize, minHoleShare, keep, name: `REGL-HEX-${rows}x${cols}-${seed}`, file: `tools/library/regl_hex_${rows}x${cols}.csv` });
    } else if (mode === 'gentle') {
      const [rows, cols, avgSize] = idx % 2 === 0 ? [6, 6, 3.5] : [8, 8, 4];
      tasks.push({ mode, seed, rows, cols, avgSize, name: `REGL-GENTLE-${rows}x${cols}-${seed}`, file: `tools/library/regl_gentle_${rows}x${cols}.csv` });
    } else if (mode === 'ones') {
      // 6x8 and 8x8 All-1s boards (full sound rules, no MEDIUM_UPTO bottleneck -> ~1-3s per puzzle, great Medium/Hard/Expert spread)
      const specs = [
        [6, 8, 0.24, 9, 1.0, undefined, 8000],
        [6, 8, 0.24, 9, 0.85, undefined, 8000],
        [6, 8, 0.25, 8, 0.75, undefined, 8000],
        [8, 8, 0.24, 10, 1.0, undefined, 10000],
        [8, 8, 0.24, 10, 0.85, undefined, 10000],
        [8, 8, 0.25, 9, 0.75, undefined, 10000],
      ];
      const [rows, cols, density, maxSize, minNumbered, upto, budgetMs] = specs[idx % specs.length];
      tasks.push({ mode, seed, rows, cols, density, maxSize, minNumbered, upto, budgetMs, name: `REGL-ONES-${rows}x${cols}-${seed}`, file: `tools/library/regl_ones_${rows}x${cols}.csv` });
    }
  }

  const seen = new Set();
  const files = [...new Set(tasks.map((t) => t.file))];
  for (const rel of files) {
    const abs = path.join(root, rel);
    if (fs.existsSync(abs)) {
      for (const p of parseCsv(fs.readFileSync(abs, 'utf8'))) seen.add(symmetryKey(p));
    }
  }
  const tiers = {};
  let next = 0, added = 0, tried = 0;
  const t0 = Date.now();
  await Promise.all(Array.from({ length: jobs }, () => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url));
    const send = () => {
      if (added >= target || next >= tasks.length) { w.terminate(); resolve(); return; }
      w.postMessage(tasks[next++]);
    };
    w.on('message', (res) => {
      tried++;
      if (res && !seen.has(res.key)) {
        seen.add(res.key);
        const abs = path.join(root, res.file);
        if (!fs.existsSync(abs)) fs.writeFileSync(abs, (mode === 'hex' ? CSV_HEADER_HEX : CSV_HEADER_REGIONAL) + '\n');
        fs.appendFileSync(abs, res.row + '\n');
        added++;
        tiers[res.tier] = (tiers[res.tier] || 0) + 1;
        if (added % 20 === 0 || added === target) {
          console.log(`[${mode}] ${added}/${target} (${tried} tried, ${((Date.now() - t0) / 1000).toFixed(1)}s) tiers=${JSON.stringify(tiers)}`);
        }
      }
      send();
    });
    w.on('error', reject);
    send();
  })));
  console.log(`[${mode}] DONE: +${added} puzzles (${tried} tried, ${((Date.now() - t0) / 1000).toFixed(1)}s) tiers=${JSON.stringify(tiers)}`);
}
