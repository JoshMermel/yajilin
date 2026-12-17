// Multi-threaded targeted book generator for Koburin books:
//   node tools/generate_koburin_books.mjs [bookId,...] [--jobs 8] [--size 100] [--seed 1]
//
// Books:
//   koburin-gentle            (6x6, 7x7, 8x8 Classic Koburin, all Beginner)
//   koburin-classic-8x8       (8x8 Classic Koburin, Beginner..Expert)
//   koburin-classic-12x12     (12x12 Classic Koburin, Beginner..Expert)
//   koburin-classic-16x16     (16x16 Classic Koburin, Beginner..Expert or Medium..Expert)
//   koburin-minesweeper-8x8   (8x8 Minesweeper Koburin, Beginner..Expert)
//   koburin-minesweeper-12x12 (12x12 Minesweeper Koburin, Beginner..Expert)
//   koburin-minesweeper-16x16 (16x16 Minesweeper Koburin, Beginner..Expert or Medium..Expert)
//   koburin-hex-side-4        (side-4 regular hexagon Koburin, Beginner..Expert)
//   koburin-hex-side-5        (side-5 regular hexagon Koburin, Medium..Expert)
import fs from 'node:fs';
import os from 'node:os';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { toCsv, parseCsv, compile, symmetryKey, storedSolution } from '../js/logic.js';
import { makeRng } from '../js/generator.js';
import { generateKoburin, generateHexKoburin } from '../js/generator_koburin.js';
import { rate, RULES } from '../js/rating.js';
import { hexDifficulty } from '../js/hexhint.js';
import { byTierScore, bookShares, tierQuotas, minWork, pickSpread, TIER_SHARES, NO_BEGINNER_SHARES } from './quota.mjs';

const MEDIUM_UPTO = RULES.findIndex((r) => r.band === 'Hard');
const root = new URL('..', import.meta.url).pathname;

export const KOBURIN_BOOKS = {
  'koburin-gentle': {
    kind: 'square', mode: 'ortho', sizes: [[6, 6], [7, 7], [8, 8]],
    shares: { Beginner: 1 }, prefix: 'KOB-GENTLE', defaultSize: 100,
  },
  'koburin-classic-8x8': {
    kind: 'square', mode: 'ortho', sizes: [[8, 8]],
    shares: TIER_SHARES, prefix: 'KOB-8x8', defaultSize: 100,
  },
  'koburin-classic-12x12': {
    kind: 'square', mode: 'ortho', sizes: [[12, 12]],
    shares: TIER_SHARES, prefix: 'KOB-12x12', defaultSize: 100,
  },
  'koburin-classic-16x16': {
    kind: 'square', mode: 'ortho', sizes: [[16, 16]],
    shares: NO_BEGINNER_SHARES, prefix: 'KOB-16x16', defaultSize: 100,
  },
  'koburin-minesweeper-8x8': {
    kind: 'square', mode: 'minesweeper', sizes: [[8, 8]],
    shares: TIER_SHARES, prefix: 'KOBM-8x8', defaultSize: 100,
  },
  'koburin-minesweeper-12x12': {
    kind: 'square', mode: 'minesweeper', sizes: [[12, 12]],
    shares: TIER_SHARES, prefix: 'KOBM-12x12', defaultSize: 100,
  },
  'koburin-minesweeper-16x16': {
    kind: 'square', mode: 'minesweeper', sizes: [[16, 16]],
    shares: NO_BEGINNER_SHARES, prefix: 'KOBM-16x16', defaultSize: 100,
  },
  'koburin-hex-side-4': {
    kind: 'hex', radius: 3,
    shares: TIER_SHARES, prefix: 'KOBH-S4', defaultSize: 100,
  },
  'koburin-hex-side-5': {
    kind: 'hex', radius: 4,
    shares: NO_BEGINNER_SHARES, prefix: 'KOBH-S5', defaultSize: 100,
  },
};

function makeOne(task) {
  const { bookId, spec, seed, targetTier, size } = task;
  const rng = makeRng(seed);
  if (spec.kind === 'hex') {
    const budgetMs = spec.radius >= 4 ? 12000 : 7000;
    const res = generateHexKoburin(spec.radius, rng, {
      budgetMs,
      maxZeroShare: 0.42,
      name: `${spec.prefix}-${seed}`,
    });
    if (!res) return { puzzle: null };
    const p = res.puzzle;
    const P = compile(p);
    if (!storedSolution(P)) return { puzzle: null };
    return { puzzle: p, key: symmetryKey(p), work: res.diff.work ?? 99 };
  }

  const [rows, cols] = size;
  const beginnerOnly = targetTier === 'Beginner';
  const upto = targetTier === 'Medium' ? MEDIUM_UPTO : null;
  const budgetMs = rows >= 16 ? 12000 : rows >= 12 ? 7000 : 4500;
  const res = generateKoburin(rows, cols, rng, {
    mode: spec.mode,
    beginnerOnly,
    upto,
    maxClueShare: rows >= 16 ? (spec.mode === 'minesweeper' ? 0.34 : 0.40) : null,
    budgetMs,
    name: `${spec.prefix}-${rows}x${cols}-${seed}`,
  });
  if (!res || !res.rating) return { puzzle: null };
  const p = res.puzzle, r = res.rating;
  if (!r.solved || r.tier === 'Unsolved') return { puzzle: null };
  if (r.tier !== 'Beginner' && r.work < minWork(r.tier, rows * cols)) return { puzzle: null };
  if (!storedSolution(compile(p))) return { puzzle: null };
  return { puzzle: p, key: symmetryKey(p), work: r.work };
}

if (!isMainThread) {
  parentPort.on('message', (task) => {
    parentPort.postMessage(makeOne(task));
  });
} else {
  const args = process.argv.slice(2);
  const flag = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
  const jobs = +flag('jobs', Math.max(2, os.cpus().length - 1));
  const sizeOverride = flag('size', null) ? +flag('size', null) : null;
  const seedBase = +flag('seed', 1);
  const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
  const bookIds = positional.length ? positional.flatMap((s) => s.split(',')) : Object.keys(KOBURIN_BOOKS);

  // Deduplicate across all Koburin books (and preserve existing books when resuming)
  const usedGlobal = new Set();
  for (const id of Object.keys(KOBURIN_BOOKS)) {
    const file = `${root}data/${id}.csv`;
    if (fs.existsSync(file) && !bookIds.includes(id)) {
      for (const p of parseCsv(fs.readFileSync(file, 'utf8'))) usedGlobal.add(symmetryKey(p));
    }
  }

  const workers = Array.from({ length: jobs }, () => new Worker(new URL(import.meta.url)));

  async function buildBook(bookId) {
    const spec = KOBURIN_BOOKS[bookId];
    if (!spec) throw new Error(`Unknown Koburin book "${bookId}"`);
    const targetSize = sizeOverride ?? spec.defaultSize;
    const shares = spec.shares;
    const want = shares.Beginner === 1 ? { Beginner: targetSize } : tierQuotas(targetSize, shares);
    const tiers = Object.keys(want);
    const buckets = Object.fromEntries(tiers.map((t) => [t, []]));
    const localUsed = new Set(usedGlobal);

    // Load any existing puzzles in data/<bookId>.csv so interrupted runs resume cleanly
    const outFile = `${root}data/${bookId}.csv`;
    if (fs.existsSync(outFile)) {
      for (const p of parseCsv(fs.readFileSync(outFile, 'utf8'))) {
        const k = symmetryKey(p);
        if (localUsed.has(k) || !buckets[p.tier]) continue;
        if (spec.kind === 'square' && p.tier !== 'Beginner') {
          const r = rate(compile(p));
          if (!r.solved || r.tier !== p.tier || r.work < minWork(r.tier, p.rows * p.cols)) continue;
        }
        localUsed.add(k);
        buckets[p.tier].push(p);
      }
    }

    const totalNeed = () => tiers.reduce((s, t) => s + Math.max(0, want[t] - buckets[t].length), 0);
    // Keep a small oversample buffer (1.15x) for score spread where cheap, or exact target on big boards
    const capOf = (t) => (spec.kind === 'square' && spec.sizes[0][0] >= 16 ? want[t] : Math.ceil(want[t] * 1.15));
    const isDone = () => tiers.every((t) => buckets[t].length >= want[t]);

    let nextSeed = seedBase * 100000 + Object.keys(KOBURIN_BOOKS).indexOf(bookId) * 10000 + 1;
    let tried = 0, accepted = 0;
    const t0 = Date.now();

    const pickNextTask = () => {
      // Prioritize tiers that are furthest behind their quota
      const needy = tiers
        .filter((t) => buckets[t].length < want[t])
        .sort((a, b) => (buckets[a].length / want[a]) - (buckets[b].length / want[b]));
      if (!needy.length) return null;
      let targetTier = needy[0];
      // Expert and Hard share the unrestricted generator; request 'Hard' when Expert or Hard is needed
      if (targetTier === 'Expert') targetTier = 'Hard';
      let size = null;
      if (spec.kind === 'square') {
        // Balance multi-size books (e.g. koburin-gentle: 6x6, 7x7, 8x8)
        if (spec.sizes.length > 1) {
          const counts = spec.sizes.map(([r, c]) => buckets[needy[0]].filter((p) => p.rows === r && p.cols === c).length);
          const minC = Math.min(...counts);
          size = spec.sizes[counts.indexOf(minC)];
        } else {
          size = spec.sizes[0];
        }
      }
      return { bookId, spec, seed: nextSeed++, targetTier, size };
    };

    const statusLine = () => tiers.map((t) => `${t}:${buckets[t].length}/${want[t]}`).join(' ');
    console.log(`[${bookId}] start (${statusLine()})`);

    await new Promise((resolve) => {
      let inflight = 0;
      const dispatch = (w) => {
        if (isDone()) {
          if (inflight === 0) resolve();
          return;
        }
        const task = pickNextTask();
        if (!task) { if (inflight === 0) resolve(); return; }
        inflight++;
        w.postMessage(task);
      };
      for (const w of workers) {
        w.removeAllListeners('message');
        w.on('message', (msg) => {
          inflight--;
          tried++;
          if (msg && msg.puzzle) {
            const p = msg.puzzle;
            if (!localUsed.has(msg.key) && buckets[p.tier] && buckets[p.tier].length < capOf(p.tier)) {
              localUsed.add(msg.key);
              buckets[p.tier].push(p);
              accepted++;
              if (accepted % 10 === 0 || isDone()) {
                const sec = ((Date.now() - t0) / 1000).toFixed(1);
                console.log(`[${bookId}] ${sec}s tried=${tried} ${statusLine()}`);
              }
            }
          }
          if (isDone()) {
            if (inflight === 0) resolve();
          } else {
            dispatch(w);
          }
        });
        dispatch(w);
      }
    });

    // Pick final spread per tier (balanced by size for multi-size books), sort by tier & score, renumber cleanly
    const chosen = [];
    for (const t of tiers) {
      const picked = pickSpread(buckets[t], want[t], {
        group: (p) => `${p.rows}x${p.cols}`,
      });
      chosen.push(...picked);
    }
    chosen.sort(byTierScore);
    chosen.forEach((p, idx) => {
      p.name = `${spec.prefix}-${String(idx + 1).padStart(3, '0')}`;
      usedGlobal.add(symmetryKey(p));
    });

    fs.writeFileSync(outFile, toCsv(chosen));
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[${bookId}] WROTE ${chosen.length} puzzles to data/${bookId}.csv in ${sec}s (${statusLine()})`);
  }

  try {
    for (const id of bookIds) await buildBook(id);
  } finally {
    for (const w of workers) await w.terminate();
  }
}
