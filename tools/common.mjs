// Shared CLI, manifest-dedup, worker-pool, and canonical hole-pattern helpers for tools/*.mjs.
// Never loaded by the browser (Node-only build and audit scripts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { parseCsv, symmetryKey, hexPolygonVoids, hexPolygonSymmetries } from '../js/logic.js';

/** Read the value following `--<name>` in `argv` (works with both `process.argv` and sliced args). */
export function cliArg(name, def = undefined, argv = process.argv) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def;
}

/** Read a numeric `--<name>` CLI option, falling back to `def`. */
export function cliNum(name, def, argv = process.argv) {
  const v = cliArg(name, null, argv);
  return v === null ? def : Number(v);
}

/** Default worker thread count (all cores minus one, optionally capped). */
export function defaultJobs(cap = Infinity) {
  return Math.min(cap, Math.max(1, os.availableParallelism() - 1));
}

/**
 * Load canonical symmetry keys from all non-hidden books in `data/manifest.json`
 * (optionally excluding `excludeBook` — a string id or Set/Array of ids — and filtering puzzles).
 */
export function loadManifestSeen(root, { excludeBook = null, filter = null } = {}) {
  const excluded = excludeBook == null ? null : (typeof excludeBook === 'string' ? new Set([excludeBook]) : new Set(excludeBook));
  const seen = new Set();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data/manifest.json'), 'utf8'));
  for (const b of manifest.books) {
    if (b.hidden || (excluded && excluded.has(b.id))) continue;
    const fp = path.join(root, b.file);
    if (!fs.existsSync(fp)) continue;
    for (const p of parseCsv(fs.readFileSync(fp, 'utf8'))) {
      if (!filter || filter(p)) seen.add(symmetryKey(p));
    }
  }
  return seen;
}

/**
 * Run a dynamic work-stealing pool of worker_threads until `nextTask()` returns null/undefined and all inflight jobs finish.
 * Pass `workers` to reuse an existing worker array across phases (caller owns termination); otherwise spawns and terminates `jobs` workers.
 */
export async function runWorkerPool(scriptUrl, jobs, { nextTask, onResult, workerData, workers: existingWorkers } = {}) {
  const own = !existingWorkers;
  const workers = existingWorkers || Array.from(
    { length: Math.max(1, jobs) },
    () => new Worker(scriptUrl, workerData !== undefined ? { workerData } : undefined),
  );
  try {
    await new Promise((resolve, reject) => {
      let inflight = 0, settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      const fail = (err) => { if (!settled) { settled = true; reject(err); } };
      const dispatch = (w) => {
        if (settled) return;
        const task = nextTask();
        if (!task) {
          if (inflight === 0) done();
          return;
        }
        inflight++;
        w.postMessage(task);
      };
      for (const w of workers) {
        w.removeAllListeners('message');
        w.removeAllListeners('error');
        w.on('message', (res) => {
          inflight--;
          try {
            if (onResult) onResult(res);
          } catch (err) {
            fail(err);
            return;
          }
          dispatch(w);
        });
        w.on('error', fail);
        dispatch(w);
      }
    });
  } finally {
    if (own) await Promise.all(workers.map((w) => w.terminate()));
  }
}

/**
 * Canonical non-loop cell mask for a regular-hexagon puzzle under all 12 D6 symmetries.
 * When `includeClues` is true (arrow hex), counts both boxes (`x`) and arrows (`#`); otherwise boxes (`x`) only.
 */
export function hexHolePatternKey(p, radius, { includeClues = false } = {}) {
  const side = 2 * radius + 1, outer = hexPolygonVoids(radius), syms = hexPolygonSymmetries(radius);
  const holes = [];
  for (let i = 0; i < side * side; i++) {
    if (outer.has(i)) continue;
    const ch = p.solution[i];
    if (ch === 'x' || (includeClues && ch === '#')) holes.push(i);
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
