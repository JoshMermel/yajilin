// Make large Beginner puzzles: forced edge arrows planted before the loop, the ordinary generator capped to the Beginner rules, then arrows
// squeezed back down to the usual density. One line of JSON per puzzle (the CSV row and its play metrics) is appended to --out.
//
//   node experiments/easy-large/make.mjs --size 16x16 --seeds 1-8 --out pool.jsonl [--plant 2] [--arrows 0.15] [--keep-forced]
//        [--gen-budget 90] [--squeeze-budget 60]
//
// --size is COLSxROWS; --plant is forced arrows per 100 cells (0: none); budgets are seconds per puzzle. Run several processes with
// different --seeds to use more cores.
import fs from 'node:fs';
import { compile, parseCsv, toCsvRow, solve, CSV_HEADER } from '../../js/logic.js';
import { generatePuzzle, makeRng } from '../../js/generator.js';
import { ratePuzzle, solvedByRules } from '../../js/rating.js';
import { BEGINNER_UPTO, squeeze, forcedArrows, playMetrics } from './lib.mjs';

const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const [cols, rows] = arg('size', '16x16').split('x').map(Number);
const [from, to = from] = arg('seeds', '1').split('-').map(Number);
const plant = +arg('plant', 2), arrows = +arg('arrows', 0.15), keepForced = process.argv.includes('--keep-forced');
const genBudget = +arg('gen-budget', 90), squeezeBudget = +arg('squeeze-budget', 60);
const out = arg('out', 'pool.jsonl');

for (let seed = from; seed <= to; seed++) {
  const t0 = Date.now(), name = `E${cols}x${rows}_p${plant}_s${seed}`;
  const r = generatePuzzle(rows, cols, makeRng(seed * 1000003 + cols * 101 + rows), {
    name, upto: BEGINNER_UPTO, edgeBias: 0.8, shadeShare: 0.7, tightArrows: Math.round((plant * rows * cols) / 100), budgetMs: genBudget * 1000,
  });
  if (!r) { console.log(`${name}: no puzzle within ${genBudget} s`); continue; }
  const P0 = compile(parseCsv(`${CSV_HEADER}\n${toCsvRow(r.puzzle)}`)[0]);
  const keep = new Set();
  if (keepForced) { const f = forcedArrows(P0); for (const k of f.clues) keep.add(P0.clues[k].r * cols + P0.clues[k].c); for (const i of f.boxes) keep.add(i); }
  const P = squeeze(P0, makeRng(seed * 7919 + 1), { target: Math.floor(arrows * rows * cols), budgetMs: squeezeBudget * 1000, keep }).puzzle;
  // the stored answer must be the only one: the sound rules prove it (checked again here with the ordinary, slower closure)
  if (!solvedByRules(P, BEGINNER_UPTO).solved) throw new Error(`${name}: the Beginner rules do not solve the finished puzzle`);
  const search = solve(P, { limit: 2, maxNodes: 200000, state: solvedByRules(P, BEGINNER_UPTO).state });
  if (search.count !== 1) throw new Error(`${name}: ${search.count} solutions`);
  ratePuzzle(P);
  if (P.tier !== 'Beginner') throw new Error(`${name}: rated ${P.tier}`);
  const m = playMetrics(P);
  fs.appendFileSync(out, JSON.stringify({ name, size: `${cols}x${rows}`, plant, seed, seconds: (Date.now() - t0) / 1000, arrowsBefore: P0.clues.length, arrowsAfter: P.clues.length, score: P.score, ...m, row: toCsvRow(P) }) + '\n');
  console.log(`${name}: ${P0.clues.length} -> ${P.clues.length} arrows (${m.arrowPct.toFixed(1)}%), forced ${m.forced}, choices ${m.choices}, pinches ${m.pinches}, score ${P.score}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
