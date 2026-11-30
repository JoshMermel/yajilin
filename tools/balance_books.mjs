// Give every listed book the same mix of tiers, 10% Beginner, 45% Medium and 45% Hard (TIER_SHARES in quota.mjs), at the size it has.
// Run it after building books. It says which books fall short.
//
//   node tools/balance_books.mjs [--book id,...] [--from dir,...] [--dry-run] [--jobs N]
//
// A book's puzzles are kept where the mix allows, thinned evenly by score. A tier that is short is filled from older copies of the books
// (--from: directories holding files named like those in data/), then from the pools in tools/library/ that belong to the book (POOLS
// below); those candidates are rated afresh. The book's own puzzles are taken at their stored rating: run tools/rescore.mjs first if the
// rules have changed. The places no source can fill are shared among the other tiers in proportion to their shares. Some books limit the
// arrows of a Beginner (BEGINNER_ARROW_LIMIT): one over the limit comes in from nowhere, and stays only where the book would otherwise
// shrink. Books keep their order (tier, then score), are renumbered, and saved progress follows a puzzle's content. Hidden books and the
// all-Beginner gentle intro are left alone.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseCsv, toCsv, symmetryKey, compile } from '../js/logic.js';
import { rate } from '../js/rating.js';
import { hexDifficulty, hexTier } from '../js/hexhint.js';
import { pickWithinLimit, sizeKey, BEGINNER_ARROW_LIMIT } from './quota.mjs';
import { sizeBlurb } from './bonus_manifest.mjs';

const root = new URL('..', import.meta.url).pathname, library = `${root}tools/library/`;
const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const only = arg('book', '') ? arg('book').split(',') : null, older = arg('from', '') ? arg('from').split(',') : [], dry = process.argv.includes('--dry-run');
const jobs = arg('jobs', String(Math.max(1, os.availableParallelism() - 1)));
const EXEMPT = new Set(['bonus-intro']);                 // all Beginner by design

const diag = (p) => p.clues.filter((c) => c.d >= 4).length;
const noTrial = (p) => { const r = rate(compile({ ...p, clues: p.clues.map((c) => ({ ...c })) })); return r.solved && !r.steps.some((s) => s.rule === 'tryCell' || s.rule === 'tryEdge'); };
const kindOf = (p) => (p.clues.every((c) => c.n < 0 || c.d < 4) ? 'orthogonal' : p.clues.every((c) => c.n < 0 || c.d >= 4) ? 'diagonal' : 'both');

/**
 * Where a book's other candidates live: files (a pattern on the path under tools/library/), keep (is this puzzle of the book's kind?),
 * group (kinds to hold in balance) and cheapestBy (take the lowest, not a spread).
 */
function sources(id, book) {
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
  if ((m = id.match(/^sparse-\d+x\d+-(\w+)$/))) {      // sparse books stay sparse: no more arrows than the book has now, fewest first
    const most = Math.max(...book.map((p) => p.clues.length));
    return { files: /^sp(t|q|d|m)?_/, keep: (p) => kindOf(p) === m[1] && p.clues.length <= most, cheapestBy: (p) => p.clues.length };
  }
  if ((m = id.match(/^regional-([a-z]+)(-(\d+x\d+))?$/))) return { files: new RegExp(`^regl_${m[1]}_${m[3] || '\\d+x\\d+'}\\.csv$`), keep: noTrial };
  if ((m = id.match(/^hex-(\d+x\d+)$/))) return { files: new RegExp(`^hex/hex-${m[1]}-`), hex: true };
  if ((m = id.match(/^ineq-(\d+x\d+)$/))) return { files: new RegExp(`^ineq/ineq_${m[1]}_`), keep: noTrial };
  return null;
}

let listed = null;
function libraryFiles() {
  const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.csv') ? [path.relative(library, path.join(d, e.name))] : [])) : []);
  return (listed ||= walk(library).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));
}

/** Rate candidates afresh (square boards on all cores through rescore.mjs). */
function rerate(list, hex) {
  if (!list.length) return list;
  if (hex) return list.flatMap((p) => { const d = hexDifficulty(compile({ ...p, clues: p.clues.map((c) => ({ ...c })) })); return d ? [Object.assign(p, { score: d.imagine, tier: hexTier(d.imagine) })] : []; });
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'yajilin-')), 'candidates.csv');
  fs.writeFileSync(tmp, toCsv(list.map((p, i) => ({ ...p, name: String(i) }))));   // (named by position, to find each one again)
  execFileSync(process.execPath, [`${root}tools/rescore.mjs`, tmp, '--jobs', jobs], { stdio: 'ignore' });
  const out = parseCsv(fs.readFileSync(tmp, 'utf8')).map((q) => Object.assign(list[+q.name], { rules: q.rules, tier: q.tier, score: q.score }));
  fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  return out;
}

const manifestPath = `${root}data/manifest.json`;
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const tally = (c) => `${c.Beginner || 0}/${c.Medium || 0}/${c.Hard || 0}`;
const count = (ps) => ps.reduce((a, p) => ({ ...a, [p.tier]: (a[p.tier] || 0) + 1 }), {});
const short = [];
for (const entry of manifest.books) {
  if (entry.hidden || entry.keepOrder || EXEMPT.has(entry.id) || (only && !only.includes(entry.id))) continue;
  const book = parseCsv(fs.readFileSync(root + entry.file, 'utf8'));
  const from = sources(entry.id, book);
  if (!from) throw new Error(`${entry.id}: no sources are defined for this book`);
  const sizes = new Set(book.map(sizeKey));
  const seen = new Set(book.map(symmetryKey));
  const fresh = (list) => list.filter((p) => { const k = symmetryKey(p); if (seen.has(k) || !sizes.has(sizeKey(p))) return false; seen.add(k); return !from.keep || from.keep(p); });
  const levels = [
    book,
    ...older.map((dir) => () => { const f = path.join(dir, path.basename(entry.file)); return fs.existsSync(f) ? rerate(fresh(parseCsv(fs.readFileSync(f, 'utf8'))), from.hex) : []; }),
    () => rerate(fresh(libraryFiles().filter((f) => from.files.test(f)).flatMap((f) => parseCsv(fs.readFileSync(library + f, 'utf8')))), from.hex),
  ];
  const { chosen, want, got, over } = pickWithinLimit(levels, book.length, BEGINNER_ARROW_LIMIT[entry.id], from);
  const lacking = Object.keys(want).filter((t) => got[t] < want[t]);
  if (lacking.length) short.push(`${entry.id.padEnd(28)} ${tally(got).padEnd(12)} wanted ${tally(want).padEnd(12)} short of ${lacking.map((t) => `${want[t] - got[t]} ${t}`).join(' and ')}`);
  const heavy = over ? `   (${over} Beginners over the arrow limit of ${BEGINNER_ARROW_LIMIT[entry.id]} stay)` : '';
  console.log(`${entry.id.padEnd(28)} ${tally(count(book)).padEnd(12)} -> ${tally(got)}${heavy}`);
  if (dry) continue;
  // names keep the book's pattern ("12X12-0001"), numbered in the new order
  const pattern = /^(.*-)(\d+)( \(.*\))?$/.exec(book[0].name);
  if (pattern) chosen.forEach((p, i) => { p.name = `${pattern[1]}${String(i + 1).padStart(pattern[2].length, '0')}`; });
  fs.writeFileSync(root + entry.file, toCsv(chosen));
  entry.count = chosen.length;
  const blurb = entry.blurb?.match(/^(.*?)(\S+(?: and \S+)? boards)\. (?:All \w+|\w+ to \w+)\.$/);     // keep a blurb that names the tiers true
  if (blurb) entry.blurb = blurb[1] + sizeBlurb(blurb[2].replace(/ boards$/, ''), count(chosen));
}
if (!dry) fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`\nBeginner/Medium/Hard. ${short.length ? `${short.length} books fall short:\n${short.join('\n')}` : 'Every book has its mix.'}`);
