// Ratings of many puzzles at once, on worker threads, remembered in a cache that balance_books.mjs and rescore.mjs share. A cache entry holds for one version of
// the rating code only: change a rule and everything is rated afresh. (Rating all the pools takes hours of CPU time.)
//
//   const rated = await rateAll(puzzles, { jobs, cache: 'tools/library/ratings.jsonl' });   // -> the same order: { rules, tier, score, work } or null
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { compile, toCsvRow } from '../js/logic.js';
import { rate } from '../js/rating.js';
import { hexDifficulty } from '../js/hexhint.js';

const js = new URL('../js/', import.meta.url);

/** A stamp of the code a rating comes from. */
export function ratingStamp() {
  const files = ['logic.js', 'rating.js', 'imagine.js', 'hexhint.js', 'hexwhy.js', ...fs.readdirSync(new URL('rules/', js)).sort().map((f) => `rules/${f}`)];
  const h = crypto.createHash('sha1');
  for (const f of files) h.update(fs.readFileSync(new URL(f, js)));
  return h.digest('hex').slice(0, 12);
}

/** What a rating depends on: the board and its clues. */
export const ratingKey = (p) => toCsvRow({ ...p, name: '', solution: '', rules: '', tier: '', score: '' });

/** One puzzle's rating: { rules, tier, score, work }, or null for a hex puzzle the hints cannot finish. */
export function rateOne(p) {
  const P = compile({ ...p, clues: p.clues.map((c) => ({ ...c })) });
  if (P.hex) { const d = hexDifficulty(P); return d ? { rules: d.rules || '', tier: d.tier, score: d.score, work: d.work } : null; }
  const r = rate(P);
  return { rules: r.rules, tier: r.tier, score: r.score, work: r.work };
}

export async function rateAll(puzzles, { jobs = Math.max(1, os.availableParallelism() - 1), cache = null, quiet = false } = {}) {
  const stamp = ratingStamp(), known = new Map();
  if (cache && fs.existsSync(cache)) {
    for (const line of fs.readFileSync(cache, 'utf8').split('\n')) {
      if (!line) continue;
      try { const e = JSON.parse(line); if (e.stamp === stamp) known.set(e.key, e.rating); } catch { /* a line cut short by a stop */ }
    }
  }
  const keys = puzzles.map(ratingKey), todo = [], asked = new Set();
  puzzles.forEach((p, i) => { if (!known.has(keys[i]) && !asked.has(keys[i])) { asked.add(keys[i]); todo.push({ key: keys[i], p }); } });
  todo.sort((a, b) => b.p.rows * b.p.cols - a.p.rows * a.p.cols);          // biggest first, so nobody waits at the end
  if (todo.length) {
    if (!quiet) console.error(`rating ${todo.length} puzzles (${puzzles.length - todo.length} known already)`);
    if (cache) fs.mkdirSync(path.dirname(cache), { recursive: true });
    const stream = cache ? fs.createWriteStream(cache, { flags: 'a' }) : null;
    let next = 0, done = 0;
    const t0 = Date.now();
    try {
      await Promise.all(Array.from({ length: Math.min(jobs, todo.length) }, () => new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: 'rate' });
        const give = () => { if (next >= todo.length) { worker.terminate(); resolve(); return; } const i = next++; worker.postMessage({ i, p: todo[i].p }); };
        worker.on('message', ({ i, rating }) => {
          known.set(todo[i].key, rating);
          if (stream) stream.write(`${JSON.stringify({ stamp, key: todo[i].key, rating })}\n`);
          if (!quiet && ++done % 1000 === 0) console.error(`  ${done} of ${todo.length}, ${((Date.now() - t0) / 60e3).toFixed(0)} min`);
          give();
        });
        worker.on('error', reject);
        give();
      })));
    } finally {
      if (stream) await new Promise((res, rej) => { stream.on('finish', res); stream.on('error', rej); stream.end(); });
    }
  }
  return keys.map((k) => known.get(k));
}

if (!isMainThread && workerData === 'rate') parentPort.on('message', ({ i, p }) => parentPort.postMessage({ i, rating: rateOne(p) }));
