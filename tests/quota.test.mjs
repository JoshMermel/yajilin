import test from 'node:test';
import assert from 'node:assert/strict';
import { pickBySize, sizeKey, normSize, tierQuotas, pickTierMix, pickWithinLimit } from '../tools/quota.mjs';

const mk = (rows, cols, score, tag) => ({ rows, cols, score, tag });
const pool = (rows, cols, n) => Array.from({ length: n }, (_, i) => mk(rows, cols, i * 10, `${rows}x${cols}#${i}`));
const count = (ps, key) => ps.filter((p) => sizeKey(p) === key).length;

test('sizes are compared whichever way round they are written', () => {
  assert.equal(normSize('36x4'), '4x36');
  assert.equal(sizeKey(mk(36, 4)), '4x36');
});

test('an even share from each wanted size; other sizes are ignored', () => {
  const ps = [...pool(10, 10, 50), ...pool(12, 12, 50), ...pool(14, 14, 50), ...pool(9, 11, 50)];
  const got = pickBySize(ps, ['10x10', '12x12', '14x14'], 99);
  assert.equal(got.length, 99);
  for (const k of ['10x10', '12x12', '14x14']) assert.equal(count(got, k), 33);
  assert.equal(count(got, '9x11'), 0);
});

test('a size that is short hands its unused share to the others', () => {
  const ps = [...pool(10, 10, 9), ...pool(12, 12, 46), ...pool(14, 14, 20)];
  const got = pickBySize(ps, ['10x10', '12x12', '14x14'], 100);
  assert.equal(got.length, 75);                      // 9 + 46 + 20: not enough, and the book says so rather than padding
  const big = pickBySize([...ps, ...pool(12, 12, 40)], ['10x10', '12x12', '14x14'], 100);
  assert.equal(big.length, 100);
  assert.equal(count(big, '10x10'), 9);
  assert.equal(count(big, '14x14'), 20);
  assert.equal(count(big, '12x12'), 71);
});

test('thinning inside a size keeps the spread of scores and never repeats a puzzle', () => {
  const got = pickBySize(pool(10, 10, 40), ['10x10'], 10);
  assert.equal(new Set(got.map((p) => p.tag)).size, 10);
  const scores = got.map((p) => p.score);
  assert.ok(scores[0] <= 50 && scores[9] >= 300, scores.join(','));
});

const tiered = (tier, n, from = 'book') => Array.from({ length: n }, (_, i) => ({ rows: 10, cols: 10, tier, score: i, tag: `${from}-${tier}-${i}` }));
const tallyTiers = (ps) => ps.reduce((a, p) => ({ ...a, [p.tier]: (a[p.tier] || 0) + 1 }), {});

test('a book wants 10% Beginner, 45% Medium and the rest Hard', () => {
  assert.deepEqual(tierQuotas(1000), { Beginner: 100, Medium: 450, Hard: 450 });
  assert.deepEqual(tierQuotas(250), { Beginner: 25, Medium: 113, Hard: 112 });
  assert.deepEqual(tierQuotas(24), { Beginner: 2, Medium: 11, Hard: 11 });
});

test('the mix keeps the book\'s own puzzles and asks later sources only for what is missing', () => {
  let asked = 0;
  const book = [...tiered('Beginner', 40), ...tiered('Medium', 80), ...tiered('Hard', 10)];
  const { chosen, got } = pickTierMix([book, () => { asked++; return tiered('Hard', 60, 'pool'); }], 100);
  assert.deepEqual(got, { Beginner: 10, Medium: 45, Hard: 45 });
  assert.equal(asked, 1);
  assert.equal(chosen.filter((p) => p.tag.startsWith('pool')).length, 35);        // the book's 10 Hard stay
  assert.deepEqual(chosen.map((p) => p.tier), [...Array(10).fill('Beginner'), ...Array(45).fill('Medium'), ...Array(45).fill('Hard')]);
  pickTierMix([[...tiered('Beginner', 10), ...tiered('Medium', 45), ...tiered('Hard', 45)], () => { asked++; return []; }], 100);
  assert.equal(asked, 1, 'a full book asks no other source');
});

test('the places of a short tier are shared among the others in proportion', () => {
  const got = (list, n = 100) => pickTierMix([list], n).got;
  // 40 Hard short: shared 10 to 45 between Beginner and Medium
  assert.deepEqual(got([...tiered('Beginner', 50), ...tiered('Medium', 90), ...tiered('Hard', 5)]), { Beginner: 17, Medium: 78, Hard: 5 });
  // 10 Beginner short: Medium and Hard have the same share
  assert.deepEqual(got([...tiered('Medium', 80), ...tiered('Hard', 80)]), { Beginner: 0, Medium: 50, Hard: 50 });
  assert.deepEqual(got([...tiered('Beginner', 90), ...tiered('Medium', 5), ...tiered('Hard', 5)]), { Beginner: 90, Medium: 5, Hard: 5 });
  assert.equal(pickTierMix([tiered('Medium', 30)], 100).chosen.length, 30);
});

const arrows = (ps, n) => ps.map((p) => ({ ...p, clues: Array(n) }));

test('a Beginner over the arrow limit comes in from nowhere, and stays only where the book would shrink, fewest arrows first', () => {
  const heavy = [...arrows(tiered('Beginner', 20, 'twelve'), 12), ...arrows(tiered('Beginner', 20, 'fifteen'), 15)];
  const light = arrows(tiered('Beginner', 30, 'light'), 9), rest = [...arrows(tiered('Medium', 25), 9), ...arrows(tiered('Hard', 20), 9)];
  const mix = pickWithinLimit([[...heavy, ...rest], light, arrows(tiered('Beginner', 40, 'extra-heavy'), 11)], 100, 10);
  assert.equal(mix.chosen.length, 100);
  assert.equal(mix.over, 100 - 30 - 45);
  assert.equal(mix.got.Beginner, 55);
  assert.ok(!mix.chosen.some((p) => p.tag.startsWith('extra-heavy')), 'another source gives no over-limit Beginner');
  assert.equal(mix.chosen.filter((p) => p.tag.startsWith('twelve')).length, 20);
  assert.equal(mix.chosen.filter((p) => p.tag.startsWith('fifteen')).length, 5);
  // with enough light ones, none over the limit stays
  const enough = pickWithinLimit([[...heavy, ...rest], arrows(tiered('Beginner', 60, 'light'), 10)], 100, 10);
  assert.equal(enough.over, 0);
  assert.ok(enough.chosen.every((p) => p.clues.length <= 10));
  assert.equal(enough.chosen.length, 100);
});
