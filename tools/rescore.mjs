// Re-rate every puzzle in the given CSV files (default: all books in data/ and the pools in tools/library/ and experiments/) and
// rewrite their rules / tier / score columns in place. Run it after changing weights in js/rating.js. Row order is kept, except that a
// file whose rows were sorted by (cells, score) is sorted again the same way.
//
//   node tools/rescore.mjs [file.csv ...] [--dry] [--jobs N] [--cache FILE]
//
// Ratings are remembered in the cache that balance_books.mjs uses too (tools/ratings.mjs, by default tools/library/ratings.jsonl), so
// a puzzle is rated once per version of the rating code, whichever of the two meets it first. The rest are rated on N worker threads
// (default: one per core), biggest boards first; the result does not depend on N. The files are written when all are rated: a run
// that is stopped keeps its ratings in the cache and goes on from there. --dry writes no CSV (it still remembers the ratings).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCsv, toCsv } from '../js/logic.js';
import { TIERS } from '../js/rating.js';
import { rateAll } from './ratings.mjs';

const root = new URL('..', import.meta.url).pathname;
const manifest = fs.existsSync(root + 'data/manifest.json') ? JSON.parse(fs.readFileSync(root + 'data/manifest.json', 'utf8')) : { books: [] };
const keepOrderFiles = new Set(manifest.books.filter((b) => b.keepOrder || b.hidden).map((b) => path.resolve(root, b.file)));
const args = process.argv.slice(2), dry = args.includes('--dry');
const taken = new Set();                                    // the places of the arguments that are an option's value
const option = (name) => { const i = args.indexOf(`--${name}`); if (i < 0) return null; taken.add(i + 1); return args[i + 1]; };
const jobs = Math.max(1, +(option('jobs') ?? os.availableParallelism()));
const cache = path.resolve(root, option('cache') ?? 'tools/library/ratings.jsonl');
let files = args.filter((a, i) => !a.startsWith('--') && !taken.has(i));
if (!files.length) {
  const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.csv') ? [path.join(d, e.name)] : [])) : []);
  files = [...walk(root + 'data'), ...walk(root + 'tools/library'), ...walk(root + 'experiments')];
}
const tierRank = (t) => { const i = TIERS.indexOf(t); return i < 0 ? TIERS.length : i; };
const byCellScore = (a, b) => a.rows * a.cols - b.rows * b.cols || (a.score ?? 0) - (b.score ?? 0);
const byTierScore = (a, b) => tierRank(a.tier) - tierRank(b.tier) || (a.score ?? 0) - (b.score ?? 0);
const isSorted = (ps, cmp) => ps.every((p, i) => !i || cmp(ps[i - 1], p) <= 0);

// read everything first, so that all the puzzles to rate are shared out among the workers together
const books = files.map((f) => {
  const ps = parseCsv(fs.readFileSync(f, 'utf8'));
  const fixed = keepOrderFiles.has(path.resolve(f));
  const multiTier = new Set(ps.map((p) => p.tier)).size > 1;
  const sortMode = fixed ? null
    : (multiTier && isSorted(ps, byTierScore)) ? 'tier'
    : isSorted(ps, byCellScore) ? 'cells'
    : isSorted(ps, byTierScore) ? 'tier' : null;
  return { f, ps, sortMode };
}).filter((b) => b.ps.length);
const all = books.flatMap((b) => b.ps);
const ratings = await rateAll(all, { jobs, cache });

let at = 0;
for (const { f, ps, sortMode } of books) {
  let changed = 0, tierChanged = 0;
  for (const p of ps) {
    const r = ratings[at++];
    if (!r) continue;                                       // a hex puzzle the hints cannot finish keeps what it has
    if (p.score !== r.score) changed++;
    if (p.tier !== r.tier) tierChanged++;
    if (r.rules) p.rules = r.rules;
    p.tier = r.tier; p.score = r.score;
  }
  if (sortMode === 'tier') ps.sort(byTierScore);
  else if (sortMode === 'cells') ps.sort(byCellScore);
  if (sortMode && ps.length > 1) {
    const pat = /^(.*-)(\d+)$/.exec(ps[0].name);
    if (pat && ps.every((p) => p.name.startsWith(pat[1]) && /^\d+$/.test(p.name.slice(pat[1].length)))) {
      const width = pat[2].length;
      ps.forEach((p, i) => { p.name = `${pat[1]}${String(i + 1).padStart(width, '0')}`; });
    }
  }
  if (!dry) fs.writeFileSync(f, toCsv(ps));
  console.log(`${path.relative(root, f)}: ${ps.length} puzzles, ${changed} scores changed, ${tierChanged} tiers changed${sortMode ? `, sorted by ${sortMode}` : ''}`);
}
