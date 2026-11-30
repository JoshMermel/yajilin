// Build the review book data/draft-easy-large.csv from pools made by make.mjs: for each board size and planting rate, the TYPICAL puzzle
// of its pool (closest to the medians among those that reached the arrow target), not the best one, so a play-through compares recipes.
//
//   node experiments/easy-large/build_draft.mjs <pool dir> --pick 16x16:0,2,3.5 --pick 20x20:0,3.5 [--arrows 0.15] [--summary]
import fs from 'node:fs';
import path from 'node:path';
import { parseCsv, toCsv, CSV_HEADER } from '../../js/logic.js';

const root = new URL('../..', import.meta.url).pathname;
const args = process.argv.slice(2), dir = args[0];
const target = args.includes('--arrows') ? +args[args.indexOf('--arrows') + 1] : 0.15;
const picks = args.flatMap((a, i) => (a === '--pick' ? [args[i + 1]] : []));
const pool = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
  .flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1]; };
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const atTarget = (p) => p.arrowsAfter <= Math.floor(target * p.size.split('x').reduce((a, b) => a * +b, 1));

if (args.includes('--summary')) {
  const keys = ['arrowPct', 'boxPct', 'zeroPct', 'forced', 'forcedBoxPct', 'choices', 'pinches', 'traceOnly', 'score', 'seconds'];
  const groups = new Map();
  for (const p of pool) { const k = `${p.size} plant ${p.plant}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
  console.log(['recipe', 'made', 'at target', ...keys].join('\t'));
  for (const [k, g] of [...groups].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true }))) {
    console.log([k, g.length, g.filter(atTarget).length, ...keys.map((q) => mean(g.map((p) => p[q])).toFixed(1))].join('\t'));
  }
}

const out = [];
for (const pick of picks) {
  const [size, rates] = pick.split(':');
  for (const rate of rates.split(',').map(Number)) {
    const group = pool.filter((p) => p.size === size && p.plant === rate);
    const good = group.filter(atTarget);
    const from = good.length ? good : group;
    if (!from.length) { console.error(`no puzzle for ${size} plant ${rate}`); continue; }
    // typical on every measure at once: the least total distance from the pool's medians, each in units of its spread
    const measures = ['choices', 'pinches', 'traceOnly', 'score', 'boxPct'].map((q) => {
      const xs = from.map((p) => p[q]), m = mean(xs);
      return { q, mid: median(xs), spread: Math.sqrt(mean(xs.map((x) => (x - m) ** 2))) || 1 };
    });
    const far = (p) => measures.reduce((a, { q, mid, spread }) => a + Math.abs(p[q] - mid) / spread, 0);
    const best = [...from].sort((a, b) => far(a) - far(b))[0];
    const p = parseCsv(`${CSV_HEADER}\n${best.row}`)[0];
    p.name = `${size}-plant${rate}`;
    out.push(p);
    console.log(`${p.name}: arrows ${best.arrowPct.toFixed(1)}%, boxes ${best.boxPct.toFixed(1)}%, forced ${best.forced}, choices ${best.choices}, pinches ${best.pinches}, tracing-only steps ${best.traceOnly}, score ${best.score} (typical of ${from.length})`);
  }
}
if (out.length) {
  fs.writeFileSync(`${root}data/draft-easy-large.csv`, toCsv(out));
  const file = `${root}data/manifest.json`, manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  const entry = { id: 'draft-easy-large', name: 'Draft: large Beginner', file: 'data/draft-easy-large.csv', count: out.length, hidden: true, keepOrder: true, blurb: 'Drafts to review: large Beginner puzzles with more or fewer forced edge arrows.' };
  const at = manifest.books.findIndex((b) => b.id === entry.id);
  if (at >= 0) manifest.books[at] = entry; else manifest.books.push(entry);
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
}
