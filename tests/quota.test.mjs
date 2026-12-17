import test from 'node:test';
import assert from 'node:assert/strict';
import { pickBySize, sizeKey, normSize, tierQuotas, chooseBooks, pickFrom, bookShares, bookSize, minWork, TIER_SHARES, NO_BEGINNER_SHARES } from '../tools/quota.mjs';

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
const fullMix = (from, n = 100) => ['Beginner', 'Medium', 'Hard', 'Expert'].flatMap((t) => tiered(t, n, from));
const one = (levels, { size = 100, shares = TIER_SHARES } = {}) => chooseBooks([{ id: 'a', size, shares, levels }], { key: (p) => p.tag }).get('a');

test('a book wants a tenth Beginner, four tenths each Medium and Hard, a tenth Expert; some kinds of board have no Beginners', () => {
  assert.deepEqual(tierQuotas(400), { Beginner: 40, Medium: 160, Hard: 160, Expert: 40 });
  assert.deepEqual(tierQuotas(100, bookShares('hex-side-5')), { Medium: 45, Hard: 45, Expert: 10 });
  assert.deepEqual(tierQuotas(24), { Beginner: 2, Medium: 10, Hard: 10, Expert: 2 });
  assert.deepEqual(['8x8', '20x36', 'sparse', 'bonus-onedir-8x8'].map(bookSize), [400, 400, 100, 100]);
});

test('every puzzle above Beginner needs a least amount of work, more of it on a bigger board for Hard and Expert', () => {
  assert.deepEqual([64, 144, 256, 400, 720].map((c) => minWork('Hard', c)), [3, 6, 10, 16, 29]);
  assert.deepEqual([64, 720].map((c) => minWork('Medium', c)), [2, 2]);
  assert.equal(minWork('Expert', 100), 4);
  assert.equal(minWork('Beginner', 720), 0);
});

test('a book keeps its own puzzles and asks later sources only for what is missing', () => {
  const book = [...tiered('Beginner', 40), ...tiered('Medium', 80), ...tiered('Hard', 10), ...tiered('Expert', 12)];
  const { chosen, got } = one([book, fullMix('pool', 60)]);
  assert.deepEqual(got, { Beginner: 10, Medium: 40, Hard: 40, Expert: 10 });
  assert.equal(chosen.filter((p) => p.tag.startsWith('pool')).length, 30);        // the book's 10 Hard stay
  assert.deepEqual(chosen.map((p) => p.tier), [...Array(10).fill('Beginner'), ...Array(40).fill('Medium'), ...Array(40).fill('Hard'), ...Array(10).fill('Expert')]);
});

test('the places a tier cannot fill go to Hard first, then Medium, then Expert', () => {
  const list = (b, m, h, e) => [[...tiered('Beginner', b), ...tiered('Medium', m), ...tiered('Hard', h), ...tiered('Expert', e)]];
  assert.deepEqual(one(list(50, 15, 90, 50)).got, { Beginner: 10, Medium: 15, Hard: 65, Expert: 10 });
  assert.deepEqual(one(list(50, 90, 20, 50)).got, { Beginner: 10, Medium: 60, Hard: 20, Expert: 10 });
  assert.deepEqual(one(list(50, 15, 20, 90)).got, { Beginner: 10, Medium: 15, Hard: 20, Expert: 55 });
  assert.equal(one(list(0, 30, 0, 0)).chosen.length, 30);
  assert.deepEqual(Object.keys(one([fullMix('x')], { shares: NO_BEGINNER_SHARES }).got), ['Medium', 'Hard', 'Expert']);
});

test('no puzzle goes in two books, and the book that is shortest of a tier chooses first', () => {
  const shared = tiered('Hard', 50, 'shared');
  const rich = [...tiered('Beginner', 10), ...tiered('Medium', 40), ...shared, ...tiered('Hard', 40, 'rich'), ...tiered('Expert', 10)];
  const poor = [...tiered('Beginner', 10, 'p'), ...tiered('Medium', 40, 'p'), ...shared, ...tiered('Expert', 10, 'p')];
  const out = chooseBooks([{ id: 'rich', size: 100, shares: TIER_SHARES, levels: [rich] }, { id: 'poor', size: 100, shares: TIER_SHARES, levels: [poor] }], { key: (p) => p.tag });
  const a = out.get('rich').chosen, b = out.get('poor').chosen;
  assert.equal(new Set([...a, ...b].map((p) => p.tag)).size, 200);
  assert.equal(b.filter((p) => p.tag.startsWith('shared')).length, 40);
});

test('pickFrom takes from a later level only what the earlier ones could not give, and nothing that is used', () => {
  const used = new Set(['book-Hard-0']);
  const got = pickFrom([tiered('Hard', 3), tiered('Hard', 10, 'pool')], 5, { used, key: (p) => p.tag });
  assert.deepEqual(got.map((p) => p.tag.split('-')[0]), ['book', 'book', 'pool', 'pool', 'pool']);
  assert.ok(used.has('book-Hard-1') && used.has(got.at(-1).tag));
});
