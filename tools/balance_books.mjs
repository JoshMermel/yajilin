// Choose the puzzles of every listed book: its size and mix of tiers (bookSize and bookShares in quota.mjs). Run it after building books or growing their
// pools. It says which books miss their mix.
//
//   node tools/balance_books.mjs [--book id,...] [--from dir,...] [--dry-run] [--jobs N] [--cache file]
//
// A book's candidates are its own puzzles, then those of older copies of it (--from: directories holding files named like those in data/), then the pools in
// tools/library/ that belong to it (sources below). All are rated with the current rules (remembered in --cache, tools/library/ratings.jsonl). A puzzle above
// Beginner needs a least amount of work (minWork), no arrow may count nothing (emptyLineArrows), some books limit the arrows of a Beginner or of every puzzle, and no puzzle goes in two books, so the
// books are chosen together; with --book, the others stay as they are. A book keeps its own puzzles where the mix allows, thinned evenly by score. Places a
// tier cannot fill go to another (Hard first). Books are ordered by tier, then score, and renumbered; saved progress follows a puzzle's content. Hidden
// books and the all-Beginner gentle intro are left alone.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCsv, toCsv, symmetryKey, compile, emptyLineArrows } from '../js/logic.js';
import { classifyRegionalSymmetry, isSwastikaCenter } from '../js/generator_regional_symmetry.js';
import {
  chooseBooks, sizeKey, bookSize, bookShares, minWork, BEGINNER_ARROW_LIMIT, SPARSE_ARROW_LIMIT,
  REGIONAL_SYM_SHARES, REGIONAL_EXACT_SHARES_8, REGIONAL_EXACT_SHARES_10,
} from './quota.mjs';
import { rateAll } from './ratings.mjs';
import { sizeBlurb } from './bonus_manifest.mjs';

const root = new URL('..', import.meta.url).pathname, library = `${root}tools/library/`;
const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const only = arg('book', '') ? arg('book').split(',') : null, older = arg('from', '') ? arg('from').split(',') : [], dry = process.argv.includes('--dry-run');
const jobs = +arg('jobs', Math.max(1, os.availableParallelism() - 1)), cache = path.resolve(root, arg('cache', 'tools/library/ratings.jsonl'));
const EXEMPT = new Set(['bonus-intro', 'regional-gentle', 'koburin-gentle']); // all Beginner by design

const diag = (p) => p.clues.filter((c) => c.d >= 4).length;
const kindOf = (p) => (p.clues.every((c) => c.n < 0 || c.d < 4) ? 'orthogonal' : p.clues.every((c) => c.n < 0 || c.d >= 4) ? 'diagonal' : 'both');

/**
 * Where a book's candidates live: files (a pattern on the path under tools/library/), keep (is this puzzle of the book's kind?), group (kinds to hold in
 * balance) and cheapestBy (take the lowest, not a spread).
 */
function sources(id) {
  let m;
  if (/^\d+x\d+$/.test(id)) return { files: new RegExp(`^(beginner|overnight)/${id}/`) };
  if ((m = id.match(/^diagonal-(all|mixed)-(\d+x\d+)$/))) {
    return m[1] === 'all'
      ? { files: new RegExp(`^(dg_all_|diag_(beginner|medium|hard)_|beginner/${id}/)`), keep: (p) => diag(p) === p.clues.length }
      : { files: new RegExp(`^(dg_mix|diag_(half|quarter)_|beginner/${id}/)`), keep: (p) => diag(p) > 0 && diag(p) < p.clues.length, group: (p) => Math.min(4, Math.floor((5 * diag(p)) / p.clues.length)) };
  }
  if ((m = id.match(/^bonus-(longway|onedir|zeros|nozeros)-(\d+x\d+)$/))) {
    const recipes = { longway: 'longway', onedir: 'onedir', zeros: 'zeros', nozeros: '(nz|nzd|t2|t2d)' }[m[1]];
    const keep = { onedir: (p) => p.clues.every((c) => c.d === p.clues[0].d), zeros: (p) => p.clues.every((c) => c.n === 0), nozeros: (p) => p.clues.every((c) => c.n !== 0) }[m[1]];
    return { files: new RegExp(`^(bs_${recipes}_${m[2]}_|beginner/${id}/)`), keep };
  }
  if ((m = id.match(/^bonus-skyscraper-(\d+x\d+)$/))) return { files: new RegExp(`^sky_[a-z]+_${m[1]}_`) };
  if ((m = id.match(/^bonus-(symmetric-layout|symmetry-mix)-(\d+x\d+)$/))) {
    const prefix = m[1] === 'symmetric-layout' ? 'lsym' : 'xsym', files = new RegExp(`^${prefix}_[a-z0-9]+_.*_${m[2]}_`);
    const modes = new Map();                           // which symmetry a puzzle has: from the name of the pool it came from
    for (const f of libraryFiles().filter((f) => files.test(f))) for (const p of parseCsv(fs.readFileSync(library + f, 'utf8'))) modes.set(symmetryKey(p), f.split('_')[1]);
    return { files, group: (p) => modes.get(symmetryKey(p)) || '' };
  }
  if (id === 'sparse') {                               // both sizes and all three kinds of arrow, evenly
    const name = (p) => `${sizeKey(p)} ${kindOf(p)}`;
    return { files: /^sp(t|q|d|m)?_/, keep: (p) => p.clues.length <= SPARSE_ARROW_LIMIT[name(p)], group: name };
  }
  if (id === 'regional-ones') return { files: /^regl_ones_\d+x\d+\.csv$/, keep: (p) => p.clues.every((c) => c.n === 1), group: (p) => sizeKey(p) };
  if (id === 'regional-pentominoes') return { files: /^regl_pentominoes_\d+x\d+\.csv$/, group: (p) => sizeKey(p) };
  if ((m = id.match(/^regional-sparse-(\d+x\d+)$/))) return { files: new RegExp(`^regl_sparse_${m[1]}\\.csv$`) };
  if ((m = id.match(/^regional-sparse-sym-(\d+x\d+)$/))) return { files: new RegExp(`^regl_sparse_sym_${m[1]}\\.csv$`) };
  if ((m = id.match(/^regional-hex-side-(\d+)$/))) return { files: new RegExp(`^regl_hex_side${m[1]}\\.csv$`) };
  if ((m = id.match(/^regional-hex-(\d+x\d+)$/))) return { files: new RegExp(`^regl_hex_${m[1]}\\.csv$`) };
  if ((m = id.match(/^regional-(symmetric|exact-sym)-(\d+x\d+)$/))) {
    const exact = m[1] === 'exact-sym', size = m[2], dim = +size.split('x')[0];
    const weights = exact ? (dim >= 10 ? REGIONAL_EXACT_SHARES_10 : REGIONAL_EXACT_SHARES_8) : REGIONAL_SYM_SHARES;
    const prefix = exact ? 'regl_xsym' : 'regl_sym';
    const bucket = (p) => classifyRegionalSymmetry(p.rows, p.cols, p.regions);
    return {
      files: new RegExp(`^${prefix}_${size}(_.*)?\\.csv$`),
      keep: (p) => { const b = bucket(p); return (weights[b] || 0) > 0 && !(b === 'rot90' && isSwastikaCenter(p.rows, p.cols, p.regions)); },
      group: bucket,
      weights,
    };
  }
  if ((m = id.match(/^regional-([a-z]+)$/))) return { files: new RegExp(`^regl_${m[1]}_\\d+x\\d+\\.csv$`) };
  if ((m = id.match(/^hex-side-(\d+)$/))) return { files: new RegExp(`^hex_side_${m[1]}\\.csv$`) };
  if ((m = id.match(/^hex-exact-sym-side-(\d+)$/))) return { files: new RegExp(`^hex_sym_arrow-side-${m[1]}\\.csv$`) };
  if ((m = id.match(/^hex-regional-sym-side-(\d+)$/))) return { files: new RegExp(`^hex_sym_regional-side-${m[1]}\\.csv$`) };
  if ((m = id.match(/^hex-(\d+x\d+)$/))) return { files: new RegExp(`^hex/hex-${m[1]}-`) };
  if ((m = id.match(/^koburin-(classic|minesweeper|hex)-(.+)$/))) return { files: new RegExp(`^koburin_${m[1]}_${m[2]}\\.csv$`) };
  return null;
}

let listed = null;
function libraryFiles() {
  const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.csv') ? [path.relative(library, path.join(d, e.name))] : [])) : []);
  return (listed ||= walk(library).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));
}

const manifestPath = `${root}data/manifest.json`;
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const read = (file) => parseCsv(fs.readFileSync(file, 'utf8'));
const chosenNow = (e) => !e.hidden && !e.keepOrder && !EXEMPT.has(e.id) && (!only || only.includes(e.id));

// a puzzle's fingerprint (the same for its turned and mirrored copies), worked out once
const prints = new WeakMap();
const print = (p) => { let k = prints.get(p); if (k === undefined) prints.set(p, (k = symmetryKey(p))); return k; };

// no book has an arrow that counts nothing (its line holds only arrows, or nothing at all)
const countsNothing = (p) => emptyLineArrows(compile({ ...p, clues: p.clues.map((c) => ({ ...c })) })).length > 0;

// the puzzles that are already somewhere else in the app are taken
const used = new Set();
for (const e of manifest.books) if (!chosenNow(e) && !e.hidden) for (const p of read(root + e.file)) used.add(print(p));

// every book's candidates, level by level
const books = manifest.books.filter(chosenNow).map((entry) => {
  const book = read(root + entry.file), from = sources(entry.id);
  if (!from) throw new Error(`${entry.id}: no sources are defined for this book`);
  const sizes = new Set(book.map(sizeKey)), seen = new Set();
  const fresh = (list) => list.filter((p) => { const k = print(p); if (seen.has(k) || !sizes.has(sizeKey(p))) return false; if (from.keep && !from.keep(p)) return false; if (countsNothing(p)) return false; seen.add(k); return true; });
  const levels = [
    fresh(book),
    ...older.map((dir) => { const f = path.join(dir, path.basename(entry.file)); return fs.existsSync(f) ? fresh(read(f)) : []; }),
    fresh(libraryFiles().filter((f) => from.files.test(f)).flatMap((f) => read(library + f))),
  ];
  return { entry, book, from, levels };
});

// rate them all, and keep those fit for their book
const all = books.flatMap((b) => b.levels.flat());
const ratings = await rateAll(all, { jobs, cache });
all.forEach((p, i) => Object.assign(p, ratings[i] || { tier: 'Unsolved', work: 0 }));
const fits = (id) => (p) => p.tier in bookShares(id) && p.work >= minWork(p.tier, p.rows * p.cols) && !(p.tier === 'Beginner' && p.clues.length > (BEGINNER_ARROW_LIMIT[id] ?? Infinity));
const result = chooseBooks(books.map(({ entry, from, levels }) => ({ id: entry.id, size: bookSize(entry.id), shares: bookShares(entry.id), levels: levels.map((l) => l.filter(fits(entry.id))), group: from.group, weights: from.weights, cheapestBy: from.cheapestBy })), { used, key: print });

const tally = (c) => ['Beginner', 'Medium', 'Hard', 'Expert'].map((t) => c[t] || 0).join('/');
const off = [];
for (const { entry, book } of books) {
  const { chosen, want, got } = result.get(entry.id);
  if (tally(got) !== tally(want) || chosen.length !== bookSize(entry.id)) off.push(`${entry.id.padEnd(28)} ${tally(got).padEnd(14)} wanted ${tally(want)}`);
  console.log(`${entry.id.padEnd(28)} ${String(book.length).padStart(4)} -> ${String(chosen.length).padStart(4)} puzzles, ${tally(got)}`);
  if (dry) continue;
  // names keep the book's pattern ("12X12-0001"), numbered in the new order
  const pattern = /^(.*-)(\d+)( \(.*\))?$/.exec(book[0].name);
  if (pattern) chosen.forEach((p, i) => { p.name = `${pattern[1]}${String(i + 1).padStart(pattern[2].length, '0')}`; });
  fs.writeFileSync(root + entry.file, toCsv(chosen));
  entry.count = chosen.length;
  const counts = chosen.reduce((a, p) => ({ ...a, [p.tier]: (a[p.tier] || 0) + 1 }), {});
  const blurb = entry.blurb?.match(/^(.*?)(\S+(?: and \S+)? boards)\. (?:All \w+|\w+ to \w+)\.$/);     // keep a blurb that names the tiers true
  if (blurb) entry.blurb = blurb[1] + sizeBlurb(blurb[2].replace(/ boards$/, ''), counts);
  const counted = entry.blurb?.match(/^(.*), \d+ puzzles from easy to hard\.(.*)$/);
  if (counted) entry.blurb = `${counted[1]}, ${chosen.length} puzzles from easy to hard.${counted[2]}`;
}
if (!dry) fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`\nBeginner/Medium/Hard/Expert. ${off.length ? `${off.length} books miss their mix:\n${off.join('\n')}` : 'Every book has its size and mix.'}`);
