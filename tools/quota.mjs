// Shared by the book builders: keep only the wanted board sizes and take an even share of `limit` puzzles from each, thinned evenly by
// rated score within a size. A size that has fewer puzzles than its share gives the unused part to the sizes that have more.
// Sizes are written "10x10", "4x36": the order of the two numbers does not matter (a 36x4 board counts as 4x36).
import { compareRatings } from '../js/rating.js';

/** The order of every book: easiest tier first, then lowest score (the rated difficulty) within a tier. */
export const byTierScore = (a, b) => compareRatings({ tier: a.tier, score: a.score ?? 0 }, { tier: b.tier, score: b.score ?? 0 });
export const sizeKey = (p) => `${Math.min(p.rows, p.cols)}x${Math.max(p.rows, p.cols)}`;
export const normSize = (s) => { const [a, b] = s.split('x').map(Number); return `${Math.min(a, b)}x${Math.max(a, b)}`; };

export function pickBySize(puzzles, sizes, limit) {
  const want = sizes.map(normSize);
  const groups = new Map(want.map((k) => [k, []]));
  for (const p of puzzles) if (groups.has(sizeKey(p))) groups.get(sizeKey(p)).push(p);
  for (const g of groups.values()) g.sort((a, b) => (a.score ?? 0) - (b.score ?? 0));
  const take = new Map(want.map((k) => [k, 0]));
  let left = limit || Infinity;
  for (let progress = true; progress && left > 0;) {            // hand out one puzzle at a time, round-robin, to sizes that still have some
    progress = false;
    for (const k of want) if (left > 0 && take.get(k) < groups.get(k).length) { take.set(k, take.get(k) + 1); left--; progress = true; }
  }
  const out = [];
  for (const k of want) {
    const g = groups.get(k), c = take.get(k);
    for (let j = 0; j < c; j++) out.push(g[Math.floor(((j + 0.5) * g.length) / c)]);
  }
  out.sort(byTierScore);
  return out;
}

/** Sizes spoken as the generator's COLSxROWS from the command line: "--sizes 10x10,12x12" -> ['10x10','12x12'] (or null if not given). */
export const sizesArg = (argv) => { const i = argv.indexOf('--sizes'); return i > 0 ? argv[i + 1].split(',') : null; };

/** The mix every book aims for (tools/balance_books.mjs): mostly Medium and Hard, a few Beginner for new players and a few Expert for strong ones. */
export const TIER_SHARES = { Beginner: 0.1, Medium: 0.4, Hard: 0.4, Expert: 0.1 };
/** ... and in the books whose kind of board has almost no Beginner puzzles. */
export const NO_BEGINNER_SHARES = { Medium: 0.45, Hard: 0.45, Expert: 0.1 };
const NO_BEGINNERS = new Set(['regional-pentominoes', 'regional-mixed', 'regional-ones', 'hex-8x8', 'hex-10x10']);
export const bookShares = (id) => (NO_BEGINNERS.has(id) ? NO_BEGINNER_SHARES : TIER_SHARES);
/** How many puzzles a book has: the five Default board sizes 400, every other book 100. */
export const bookSize = (id) => (/^\d+x\d+$/.test(id) ? 400 : 100);

/** How many puzzles of each tier a book of n puzzles wants (Hard takes the rounding). */
export function tierQuotas(n, shares = TIER_SHARES) {
  const out = Object.fromEntries(Object.entries(shares).map(([t, share]) => [t, Math.round(n * share)]));
  out.Hard += n - Object.values(out).reduce((a, b) => a + b, 0);
  return out;
}

/**
 * The least work (steps above Beginner) a puzzle needs to go in a book, so that no book puzzle hangs on a single hard step among easy ones: a Medium puzzle
 * two steps; a Hard or Expert one a step for every 25 cells, and at least three.
 */
export const minWork = (tier, cells) => (tier === 'Beginner' ? 0 : tier === 'Medium' ? 2 : Math.max(3, Math.round(cells / 25)));

/**
 * k of the puzzles, spread evenly: the same number from each group (a short group's part goes to the others), and within a group evenly
 * along the scores. `cheapestBy` replaces the even spread by "the k lowest" of that measure.
 */
export function pickSpread(list, k, { group = () => '', cheapestBy = null } = {}) {
  if (k >= list.length) return list.slice();
  if (k <= 0) return [];
  if (cheapestBy) return list.slice().sort((a, b) => cheapestBy(a) - cheapestBy(b) || (a.score ?? 0) - (b.score ?? 0)).slice(0, k);
  const groups = new Map();
  for (const p of list) { const g = group(p); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(p); }
  const all = [...groups.values()], take = all.map(() => 0);
  for (let left = k; left > 0;) for (let j = 0; j < all.length && left > 0; j++) if (take[j] < all[j].length) { take[j]++; left--; }
  return all.flatMap((g, j) => {
    const sorted = g.slice().sort((a, b) => (a.score ?? 0) - (b.score ?? 0));
    return Array.from({ length: take[j] }, (_, i) => sorted[Math.floor(((i + 0.5) * sorted.length) / take[j])]);
  });
}

/**
 * k puzzles from `levels` (candidate lists in order of preference), taking from a level only what the ones before it could not give, spread by score (see
 * pickSpread). None whose `key` is in `used`; the keys of those taken are added to it.
 */
export function pickFrom(levels, k, { used = new Set(), key = (p) => p, ...options } = {}) {
  const got = [];
  for (const level of levels) {
    if (got.length >= k) break;
    for (const p of pickSpread(level.filter((p) => !used.has(key(p))), k - got.length, options)) if (!used.has(key(p))) { used.add(key(p)); got.push(p); }
  }
  return got;
}

/** The tiers that take the places another tier cannot fill, in order. */
export const STAND_INS = ['Hard', 'Medium', 'Expert', 'Beginner'];

/**
 * Choose the puzzles of several books at once, no puzzle in two of them. books: [{ id, size, shares, levels, group, cheapestBy }], every candidate rated
 * (`tier`) and already fit for its book. The tiers that are scarcest for what their book wants are filled first. Places a tier cannot fill go to the
 * STAND_INS of the same book, as far as its shares allow that tier at all. Returns a Map id -> { chosen (in book order), want, got }.
 */
export function chooseBooks(books, { used = new Set(), key = (p) => p } = {}) {
  const out = new Map(books.map((b) => [b.id, { chosen: [], want: tierQuotas(b.size, b.shares), got: {} }]));
  const jobs = books.flatMap((b) => Object.entries(out.get(b.id).want).map(([tier, n]) => ({ b, tier, n, levels: b.levels.map((l) => l.filter((p) => p.tier === tier)) })));
  const supply = (j) => new Set(j.levels.flat().map(key)).size / (j.n || 1);
  for (const j of jobs.sort((x, y) => supply(x) - supply(y))) {
    const got = pickFrom(j.levels, j.n, { used, key, group: j.b.group, cheapestBy: j.b.cheapestBy });
    out.get(j.b.id).chosen.push(...got);
    out.get(j.b.id).got[j.tier] = got.length;
  }
  for (const b of books) {
    const r = out.get(b.id);
    for (const tier of STAND_INS.filter((t) => t in r.want)) {
      if (r.chosen.length >= b.size) break;
      const more = pickFrom(b.levels.map((l) => l.filter((p) => p.tier === tier)), b.size - r.chosen.length, { used, key, group: b.group, cheapestBy: b.cheapestBy });
      r.chosen.push(...more);
      r.got[tier] += more.length;
    }
    r.chosen.sort(byTierScore);
  }
  return out;
}

/** The most arrows a Beginner may have in these books: the median of their Medium and Hard puzzles on 2026-11-29, fixed since. */
export const BEGINNER_ARROW_LIMIT = {
  'diagonal-all-8x8': 11, 'diagonal-all-12x12': 24, 'diagonal-all-16x16': 44, 'diagonal-all-20x20': 68, 'diagonal-all-20x36': 118,
  'diagonal-mixed-8x8': 9, 'diagonal-mixed-12x12': 22, 'diagonal-mixed-16x16': 39, 'diagonal-mixed-20x20': 62, 'diagonal-mixed-20x36': 109,
};

/** The Sparse book stays sparse: the most arrows a puzzle may have, by board size and kind of arrow. */
export const SPARSE_ARROW_LIMIT = { '8x8 orthogonal': 7, '8x8 diagonal': 6, '8x8 both': 5, '12x12 orthogonal': 17, '12x12 diagonal': 15, '12x12 both': 13 };
