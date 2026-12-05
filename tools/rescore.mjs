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
import { rateAll } from './ratings.mjs';

const root = new URL('..', import.meta.url).pathname;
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
const key = (p) => [p.rows * p.cols, p.score ?? 0];
const sortedBy = (ps) => ps.every((p, i) => !i || key(ps[i - 1])[0] < key(p)[0] || (key(ps[i - 1])[0] === key(p)[0] && key(ps[i - 1])[1] <= key(p)[1]));

// read everything first, so that all the puzzles to rate are shared out among the workers together
const books = files.map((f) => { const ps = parseCsv(fs.readFileSync(f, 'utf8')); return { f, ps, wasSorted: sortedBy(ps) }; }).filter((b) => b.ps.length);
const all = books.flatMap((b) => b.ps);
const ratings = await rateAll(all, { jobs, cache });

let at = 0;
for (const { f, ps, wasSorted } of books) {
  let changed = 0;
  for (const p of ps) {
    const r = ratings[at++];
    if (!r) continue;                                       // a hex puzzle the hints cannot finish keeps what it has
    if (p.score !== r.score) changed++;
    if (p.grid !== 'hex') p.rules = r.rules;                // a hex puzzle's rules column is its builder's, not the rating's
    p.tier = r.tier; p.score = r.score;
  }
  if (wasSorted) ps.sort((a, b) => a.rows * a.cols - b.rows * b.cols || a.score - b.score);
  if (!dry) fs.writeFileSync(f, toCsv(ps));
  console.log(`${path.relative(root, f)}: ${ps.length} puzzles, ${changed} scores changed${wasSorted ? ', kept sorted by (cells, score)' : ''}`);
}
