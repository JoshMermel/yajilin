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
/** Small-board starter share (e.g. 19-cell hex-side-3, which rarely reaches Hard/Expert). */
export const SMALL_HEX_SHARES = { Beginner: 0.25, Medium: 0.75 };
/** Natural Expert-heavier shares for large Regional / Regional-Hex books. */
export const REGIONAL_HEAVY_SHARES = { Beginner: 0.1, Medium: 0.35, Hard: 0.25, Expert: 0.3 };
export const REGIONAL_NO_BEG_HEAVY_SHARES = { Medium: 0.4, Hard: 0.3, Expert: 0.3 };
export const REGIONAL_HEX_4_SHARES = { Beginner: 0.15, Medium: 0.3, Hard: 0.25, Expert: 0.3 };
export const REGIONAL_HEX_5_SHARES = { Beginner: 0.1, Medium: 0.35, Hard: 0.35, Expert: 0.2 };
const CUSTOM_SHARES = {
  'hex-side-3': SMALL_HEX_SHARES,
  'regional-symmetric-8x8': REGIONAL_HEAVY_SHARES,
  'regional-symmetric-10x10': REGIONAL_HEAVY_SHARES,
  'regional-exact-sym-10x10': REGIONAL_HEAVY_SHARES,
  'regional-ones': REGIONAL_NO_BEG_HEAVY_SHARES,
  'regional-pentominoes': REGIONAL_NO_BEG_HEAVY_SHARES,
  'regional-hex-side-4': REGIONAL_HEX_4_SHARES,
  'regional-hex-side-5': REGIONAL_HEX_5_SHARES,
};
const NO_BEGINNERS = new Set(['regional-sparse-6x6', 'regional-sparse-8x8', 'regional-sparse-10x10', 'regional-sparse-sym-8x8', 'regional-sparse-sym-10x10', 'hex-regional-sym-side-5', 'hex-8x8', 'hex-10x10', 'hex-side-5', 'hex-side-6', 'koburin-classic-16x16', 'koburin-minesweeper-16x16', 'koburin-hex-side-5']);
export const bookShares = (id) => CUSTOM_SHARES[id] || (NO_BEGINNERS.has(id) ? NO_BEGINNER_SHARES : TIER_SHARES);
/** How many puzzles a book has: Classic 400, Regional symmetric layout 1000, Regional exact/hex/ones/pentominoes 500, others 100. */
export const bookSize = (id) => (
  /^\d+x\d+$/.test(id) ? 400
    : /^regional-symmetric-\d+x\d+$/.test(id) ? 1000
    : /^(regional-exact-sym-\d+x\d+|regional-hex-(?:side-\d+|\d+x\d+)|regional-ones|regional-pentominoes)$/.test(id) ? 500
    : 100
);

/** Integer symmetry bucket shares (Pure = 4, Hybrid = 2, Double-hybrid = 1), used per tier with proportional backfill. */
export const REGIONAL_SYM_SHARES = {
  rot180: 4, mirror: 4, diagonal: 4, halves: 4,
  quadrants: 2, double_mirror: 2, double_diagonal: 2, rot90: 2, 'mirror+halves': 2, 'rot180+halves': 2,
  octo: 1, 'mirror+quadrants': 1, 'rot180+quadrants': 1, 'diagonal+quadrants': 1,
};
export const REGIONAL_EXACT_SHARES_8 = { rot180: 4, mirror: 4, halves: 4 };
export const REGIONAL_EXACT_SHARES_10 = { rot180: 4, mirror: 4, halves: 4, rot90: 2 };

/** How many puzzles of each tier a book of n puzzles wants (Hard, or the highest tier present, takes the rounding). */
export function tierQuotas(n, shares = TIER_SHARES) {
  const out = Object.fromEntries(Object.entries(shares).map(([t, share]) => [t, Math.round(n * share)]));
  const sink = 'Hard' in out ? 'Hard' : Object.keys(out)[Object.keys(out).length - 1];
  out[sink] += n - Object.values(out).reduce((a, b) => a + b, 0);
  return out;
}

/**
 * The least work (steps above Beginner) a puzzle needs to go in a book, so that no book puzzle hangs on a single hard step among easy ones: a Medium puzzle
 * two steps; a Hard or Expert one a step for every 25 cells, and at least three.
 */
export const minWork = (tier, cells) => (tier === 'Beginner' ? 0 : tier === 'Medium' ? 2 : Math.max(3, Math.round(cells / 25)));

/**
 * Water-filling proportional allocation of `k` slots across buckets `{ key, avail, weight }`.
 * Any bucket whose available count is below its proportional target takes all it has and hands
 * its shortfall proportionally to the remaining healthy buckets (largest remainder breaks ties,
 * rotated by `tieShift` so split remainders balance across tiers).
 */
export function proportionalAlloc(entries, k, tieShift = 0) {
  const take = entries.map(() => 0);
  let active = entries.map((e, i) => ({ ...e, i })).filter((e) => e.avail > 0 && e.weight > 0);
  let rem = Math.min(k, active.reduce((s, e) => s + e.avail, 0));
  while (rem > 0 && active.length) {
    const totalW = active.reduce((s, e) => s + e.weight, 0);
    if (totalW <= 0) break;
    const scarce = active.filter((e) => e.avail <= (rem * e.weight) / totalW);
    if (scarce.length) {
      const scarceSet = new Set(scarce.map((e) => e.i));
      for (const e of scarce) { take[e.i] = e.avail; rem -= e.avail; }
      active = active.filter((e) => !scarceSet.has(e.i));
      continue;
    }
    const parts = active.map((e, pos) => {
      const exact = (rem * e.weight) / totalW;
      const base = Math.floor(exact);
      return { ...e, base, frac: exact - base, tie: (pos + tieShift) % active.length };
    });
    for (const p of parts) { take[p.i] = p.base; rem -= p.base; }
    parts.sort((a, b) => (b.frac - a.frac) || (a.tie - b.tie));
    for (let j = 0; j < rem && j < parts.length; j++) take[parts[j].i]++;
    rem = 0;
  }
  return take;
}

/**
 * k of the puzzles, spread evenly: the same (or weighted proportional) share from each group (a short group's
 * shortfall goes proportionally to the others), and within a group evenly along the scores.
 * `cheapestBy` replaces the even spread by "the k lowest" of that measure.
 */
export function pickSpread(list, k, { group = () => '', weights = null, cheapestBy = null, tieShift = 0 } = {}) {
  if (k >= list.length) return list.slice();
  if (k <= 0) return [];
  if (cheapestBy) return list.slice().sort((a, b) => cheapestBy(a) - cheapestBy(b) || (a.score ?? 0) - (b.score ?? 0)).slice(0, k);
  const groups = new Map();
  for (const p of list) { const g = group(p); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(p); }
  const keys = [...groups.keys()];
  const all = keys.map((key) => groups.get(key));
  const weightOf = (key) => (!weights ? 1 : typeof weights === 'function' ? (weights(key) ?? 0) : (weights[key] ?? 0));
  const take = weights
    ? proportionalAlloc(keys.map((key, j) => ({ key, avail: all[j].length, weight: weightOf(key) })), k, tieShift)
    : (() => {
      const t = all.map(() => 0);
      for (let left = k; left > 0;) for (let j = 0; j < all.length && left > 0; j++) if (t[j] < all[j].length) { t[j]++; left--; }
      return t;
    })();
  return all.flatMap((g, j) => {
    if (!take[j]) return [];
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
  const TIER_IDX = { Beginner: 0, Medium: 1, Hard: 2, Expert: 3 };
  for (const j of jobs.sort((x, y) => supply(x) - supply(y))) {
    const got = pickFrom(j.levels, j.n, { used, key, group: j.b.group, weights: j.b.weights, cheapestBy: j.b.cheapestBy, tieShift: TIER_IDX[j.tier] || 0 });
    out.get(j.b.id).chosen.push(...got);
    out.get(j.b.id).got[j.tier] = got.length;
  }
  for (const b of books) {
    const r = out.get(b.id);
    for (const tier of STAND_INS.filter((t) => t in r.want)) {
      if (r.chosen.length >= b.size) break;
      const more = pickFrom(b.levels.map((l) => l.filter((p) => p.tier === tier)), b.size - r.chosen.length, { used, key, group: b.group, weights: b.weights, cheapestBy: b.cheapestBy, tieShift: TIER_IDX[tier] || 0 });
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
