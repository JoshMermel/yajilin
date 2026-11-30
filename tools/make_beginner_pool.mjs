// Pools of large Beginner puzzles with the usual number of arrows (js/generator_beginner.js), on several processes.
//
//   caffeinate -i node tools/make_beginner_pool.mjs --size 16x16 --count 100 [--workers 8] [--hours 8] [--seed 1]
//   ... --book bonus-onedir-16x16 ...   (instead of --size: a themed Bonus or a Diagonal book, whose size and theme the pool then has)
//        [--max-arrows N] [--target N] [--plant 3.5] [--budget 600] [--out tools/library/beginner/16x16]
//
// --size is COLSxROWS; --budget is the time limit in seconds for each half of an attempt (generating, squeezing). A puzzle is kept when
// it has at most --max-arrows arrows (default: the book's fixed limit in tools/quota.mjs if it has one, else the median of the book's
// puzzles above Beginner (data/<size>.csv), or 15.2% of the cells); the squeeze aims one below that, or at --target (--target equal to the
// maximum is quicker: it stops sooner). Each seed is one attempt: a kept puzzle goes to <out>/s<seed>.csv, and every attempt adds a line
// to <out>/attempts.jsonl (what came of it and how long it took). It stops at --count kept puzzles or when no more attempts may start
// (--hours). Re-running goes on from where it stopped: seeds already in attempts.jsonl are not tried again.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseCsv, toCsvRow, CSV_HEADER } from '../js/logic.js';
import { makeRng } from '../js/generator.js';
import { generateBeginner, PLANT_PER_100, THEMES } from '../js/generator_beginner.js';
import { BEGINNER_ARROW_LIMIT } from './quota.mjs';

const root = new URL('..', import.meta.url).pathname;
const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const book = arg('book', ''), themed = book.match(/^(?:bonus|diagonal)-(\w+)-(\d+x\d+)$/);
const themeName = themed && (book === `diagonal-all-${themed[2]}` ? 'diagonal' : themed[1]);
if (book && !(themed && THEMES[themeName])) throw new Error(`--book takes a themed Bonus book or a Diagonal book (bonus-onedir-12x12, diagonal-mixed-16x16, ...), not "${book}"`);
const size = themed ? themed[2] : arg('size', '16x16'), [cols, rows] = size.split('x').map(Number), theme = THEMES[themed ? themeName : 'plain'];
const id = book || size;                                   // the book whose arrow count the pool matches
const out = path.resolve(root, arg('out', `tools/library/beginner/${id}`));
const plant = +arg('plant', theme.plant ?? PLANT_PER_100), budgetMs = 1000 * +arg('budget', 600);
const usual = () => {
  const file = `${root}data/${id}.csv`;
  if (!fs.existsSync(file)) return Math.floor(0.152 * rows * cols);
  const n = parseCsv(fs.readFileSync(file, 'utf8')).filter((p) => p.tier !== 'Beginner').map((p) => p.clues.length).sort((a, b) => a - b);
  return n[n.length >> 1];
};
const maxClues = +arg('max-arrows', 0) || BEGINNER_ARROW_LIMIT[id] || usual();
const target = +arg('target', 0) || maxClues - 1;
const log = path.join(out, 'attempts.jsonl');
const attempts = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

if (process.argv.includes('--attempt')) {                 // a child process: one seed
  const seed = +arg('attempt'), name = `B${cols}x${rows}_s${seed}`, t0 = Date.now(), trace = [];
  const r = generateBeginner(rows, cols, makeRng(seed * 1000003 + cols * 101 + rows), {
    name, theme, plant, target, maxClues, genBudgetMs: budgetMs, budgetMs, onImprove: (clues, checks) => trace.push([clues, checks, Math.round((Date.now() - t0) / 1000)]),
  });
  if (r.puzzle) fs.writeFileSync(path.join(out, `s${seed}.csv`), `${CSV_HEADER}\n${toCsvRow(r.puzzle)}\n`);
  fs.appendFileSync(log, `${JSON.stringify({ seed, result: r.reason, clues: r.clues, maxClues, plant, checks: r.checks, seconds: (Date.now() - t0) / 1000, trace: trace.filter(([c]) => c <= maxClues + 3) })}\n`);
  console.log(`${name}: ${r.reason}${r.clues ? `, ${r.clues} arrows` : ''}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
} else {
  fs.mkdirSync(out, { recursive: true });
  const count = +arg('count', 100), workers = +arg('workers', Math.max(1, os.cpus().length - 2)), stopAt = Date.now() + 3600e3 * +arg('hours', 8);
  const tried = new Set(attempts().map((a) => a.seed));
  let kept = attempts().filter((a) => a.result === 'ok').length, seed = +arg('seed', 1);
  console.log(`${id}: ${kept} of ${count} puzzles already there, at most ${maxClues} arrows, ${workers} processes`);
  const running = new Set();
  const done = () => kept >= count || Date.now() >= stopAt;
  await new Promise((resolve) => {
    const next = () => {
      while (running.size < workers && !done()) {
        while (tried.has(seed)) seed++;
        const s = seed++; tried.add(s);
        const child = spawn(process.execPath, [new URL(import.meta.url).pathname, ...process.argv.slice(2), '--max-arrows', String(maxClues), '--attempt', String(s)], { stdio: ['ignore', 'pipe', 'inherit'] });
        running.add(child);
        child.stdout.on('data', (d) => process.stdout.write(d));
        child.on('exit', (code) => {
          running.delete(child);
          if (code) { console.error(`seed ${s} failed (exit ${code})`); process.exitCode = 1; }
          kept = attempts().filter((a) => a.result === 'ok').length;
          if (kept >= count) for (const c of running) c.kill();      // enough: the attempts still running are not needed
          next();
        });
      }
      if (!running.size) resolve();
    };
    next();
  });
  console.log(`${id}: ${kept} puzzles in ${path.relative(root, out)}`);
}
