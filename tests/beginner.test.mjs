import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, compile } from '../js/logic.js';
import { solvedByRules, solvedByBeginnerRules, BEGINNER_UPTO, rate } from '../js/rating.js';
import { makeRng } from '../js/generator.js';
import { generateBeginner, forcedArrows, THEMES } from '../js/generator_beginner.js';
import { tierQuotas, BEGINNER_ARROW_LIMIT } from '../tools/quota.mjs';

const root = new URL('..', import.meta.url).pathname;
const book = (id) => parseCsv(fs.readFileSync(`${root}data/${id}.csv`, 'utf8'));

test('the faster Beginner check reaches the same position as the rule engine, solved or stuck', () => {
  const puzzles = [8, 12].flatMap((n) => { const b = book(`${n}x${n}`); return Array.from({ length: 12 }, (_, k) => b[k * 80]); }).map(compile);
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

test('generateBeginner makes a Beginner puzzle with forced arrows and no more arrows than allowed', () => {
  const r = generateBeginner(8, 8, makeRng(5), { target: 12, maxClues: 14, name: 'beg' });
  assert.equal(r.reason, 'ok');
  assert.ok(r.puzzle.clues.length <= 14);
  assert.equal(rate(compile(r.puzzle)).tier, 'Beginner');
  assert.ok(forcedArrows(r.puzzle).clues.size > 0);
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

test('the large books open with a tenth of Beginner puzzles, keep their size and keep their theme', () => {
  const sized = { '12x12': 1000, '16x16': 1000, '20x20': 1000 };
  for (const t of ['longway', 'onedir', 'nozeros']) for (const z of ['12x12', '16x16']) sized[`bonus-${t}-${z}`] = 250;
  for (const [id, size] of Object.entries(sized)) {
    const ps = book(id), theme = THEMES[id.split('-')[1] || 'plain'], n = tierQuotas(size).Beginner;
    assert.equal(ps.length, size, id);
    assert.ok(ps.slice(0, n).every((p) => p.tier === 'Beginner'), id);
    assert.ok(ps.slice(n).every((p) => p.tier !== 'Beginner'), id);
    for (const p of ps.slice(0, n)) {
      const P = compile(p);
      assert.ok(solvedByBeginnerRules(P).solved, p.name);
      assert.equal(theme.violations?.(P) || 0, 0, p.name);
    }
  }
});

test('every diagonal book has its mix, with no Beginner over the arrow limit', () => {
  for (const [id, limit] of Object.entries(BEGINNER_ARROW_LIMIT)) {
    const ps = book(id);
    for (const [tier, n] of Object.entries(tierQuotas(250))) assert.equal(ps.filter((p) => p.tier === tier).length, n, `${id} ${tier}`);
    for (const p of ps.filter((q) => q.tier === 'Beginner')) assert.ok(p.clues.length <= limit, `${p.name}: ${p.clues.length} arrows`);
  }
});
