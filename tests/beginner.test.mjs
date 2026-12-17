import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, compile } from '../js/logic.js';
import { solvedByRules, solvedByBeginnerRules, BEGINNER_UPTO, rate, TIERS } from '../js/rating.js';
import { makeRng } from '../js/generator.js';
import { generateBeginner, forcedArrows, THEMES } from '../js/generator_beginner.js';
import { tierQuotas, bookShares, bookSize, minWork, BEGINNER_ARROW_LIMIT } from '../tools/quota.mjs';

const root = new URL('..', import.meta.url).pathname;
const book = (id) => parseCsv(fs.readFileSync(`${root}data/${id}.csv`, 'utf8'));

test('the faster Beginner check reaches the same position as the rule engine, solved or stuck', () => {
  const puzzles = [8, 12].flatMap((n) => { const b = book(`${n}x${n}`); return Array.from({ length: 12 }, (_, k) => b[k * 30]); }).map(compile);
  let solved = 0, stuck = 0;
  for (const P of puzzles) {
    const slow = solvedByRules(P, BEGINNER_UPTO), fast = solvedByBeginnerRules(P);
    assert.equal(fast.solved, slow.solved, P.name);
    assert.deepEqual(fast.state.cell, slow.state.cell, P.name);
    assert.deepEqual(fast.state.e, slow.state.e, P.name);
    if (slow.solved) solved++; else stuck++;
  }
  assert.ok(solved && stuck, `both kinds seen (${solved} solved, ${stuck} stuck)`);
});

test('generateBeginner makes Beginner puzzles with no more arrows than allowed, nearly all with forced arrows', () => {
  let withForced = 0;
  for (const seed of [5, 6, 7, 8, 9]) {
    const r = generateBeginner(8, 8, makeRng(seed), { target: 12, maxClues: 14, name: 'beg' });
    assert.equal(r.reason, 'ok');
    assert.ok(r.puzzle.clues.length <= 14);
    assert.equal(rate(compile(r.puzzle)).tier, 'Beginner');
    if (forcedArrows(r.puzzle).clues.size > 0) withForced++;
  }
  assert.ok(withForced >= 4, `${withForced} of 5 have forced arrows`);   // (a planted arrow can be pruned away: one in twenty or so loses them all)
});

test('generateBeginner says why when only a puzzle with too many arrows comes out', () => {
  const r = generateBeginner(8, 8, makeRng(5), { target: 1, maxClues: 1, name: 'beg', maxChecks: 200 });
  assert.equal(r.puzzle, null);
  assert.equal(r.reason, 'arrows');
});

test('each theme makes a Beginner puzzle inside the theme', () => {
  for (const [name, theme] of Object.entries(THEMES)) {
    const r = generateBeginner(8, 8, makeRng(11), { theme, target: 30, maxClues: 30, name });
    assert.equal(r.reason, 'ok', name);
    assert.equal(theme.violations?.(r.puzzle) || 0, 0, name);
    assert.equal(rate(compile(r.puzzle)).tier, 'Beginner', name);
  }
});

const manifest = JSON.parse(fs.readFileSync(new URL('../data/manifest.json', import.meta.url), 'utf8'));
const chosen = manifest.books.filter((b) => !b.hidden && !b.keepOrder && b.id !== 'bonus-intro' && b.id !== 'regional-gentle' && b.id !== 'koburin-gentle');

test('every book has its size and its mix of tiers, in order, with enough work in every puzzle above Beginner', () => {
  assert.equal(chosen.length, 63);
  for (const { id, count } of chosen) {
    const ps = book(id), want = tierQuotas(bookSize(id), bookShares(id));
    assert.equal(ps.length, bookSize(id), id);
    assert.equal(count, ps.length, id);
    assert.deepEqual(ps.map((p) => p.tier), Object.entries(want).flatMap(([tier, n]) => Array(n).fill(tier)), id);
    for (let i = 1; i < ps.length; i++) {
      const t0 = TIERS.indexOf(ps[i - 1].tier), t1 = TIERS.indexOf(ps[i].tier);
      assert.ok(t0 < t1 || (t0 === t1 && (ps[i - 1].score ?? 0) <= (ps[i].score ?? 0)), `${id}: out of (tier, score) order at #${i + 1}`);
    }
    // the least puzzle of each tier by score matches live rate() and has the work a book asks for (full audit: tools/audit_books.mjs --rate)
    for (const tier of id.startsWith('hex-') || id.startsWith('regional-hex') || id.startsWith('koburin-hex') ? [] : Object.keys(want).filter((t) => t !== 'Beginner')) {
      const p = ps.find((q) => q.tier === tier), r = rate(compile(p));
      assert.equal(r.tier, tier, p.name);
      assert.equal(r.score, p.score, p.name);
      assert.ok(r.work >= minWork(tier, p.rows * p.cols), `${p.name}: ${r.work} steps`);
    }
  }
});

test('the themed Beginner puzzles stay solvable by the Beginner rules and inside their theme', () => {
  for (const id of ['12x12', '16x16', '20x20', ...['longway', 'onedir', 'nozeros'].flatMap((t) => ['12x12', '16x16'].map((z) => `bonus-${t}-${z}`))]) {
    const theme = THEMES[id.split('-')[1] || 'plain'];
    for (const p of book(id).filter((q) => q.tier === 'Beginner')) {
      const P = compile(p);
      assert.ok(solvedByBeginnerRules(P).solved, p.name);
      assert.equal(theme.violations?.(P) || 0, 0, p.name);
    }
  }
});

test('no diagonal book has a Beginner over the arrow limit', () => {
  for (const [id, limit] of Object.entries(BEGINNER_ARROW_LIMIT)) {
    for (const p of book(id).filter((q) => q.tier === 'Beginner')) assert.ok(p.clues.length <= limit, `${p.name}: ${p.clues.length} arrows`);
  }
});
