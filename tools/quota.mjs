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

/** The mix every book aims for (tools/balance_books.mjs). */
export const TIER_SHARES = { Beginner: 0.1, Medium: 0.45, Hard: 0.45 };

/** How many puzzles of each tier a book of n puzzles wants (Hard takes the rounding). */
export function tierQuotas(n) {
  const Beginner = Math.round(n * TIER_SHARES.Beginner), Medium = Math.round(n * TIER_SHARES.Medium);
  return { Beginner, Medium, Hard: n - Beginner - Medium };
}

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
 * A book of n puzzles in the wanted mix. `levels` are candidate lists in order of preference, each a list or a function returning one (a
 * later level is only asked for while some tier is still short). A tier that cannot be filled hands its places to Medium and Hard,
 * whichever is further below its share, and only when neither has any left to Beginner. Returns { chosen, want, got }; chosen is in book
 * order, and shorter than n only if there are not n puzzles.
 */
export function pickTierMix(levels, n, options = {}) {
  const want = tierQuotas(n), tiers = Object.keys(want);
  const chosen = Object.fromEntries(tiers.map((t) => [t, []])), spare = Object.fromEntries(tiers.map((t) => [t, []]));
  for (const level of levels) {
    if (tiers.every((t) => chosen[t].length >= want[t])) break;
    const list = typeof level === 'function' ? level() : level;
    for (const t of tiers) {
      const have = list.filter((p) => p.tier === t), took = new Set(pickSpread(have, want[t] - chosen[t].length, options));
      chosen[t].push(...took);
      spare[t].push(...have.filter((p) => !took.has(p)));
    }
  }
  const extra = Object.fromEntries(tiers.map((t) => [t, 0]));
  for (let left = n - tiers.reduce((a, t) => a + chosen[t].length, 0); left > 0; left--) {
    const room = (t) => extra[t] < spare[t].length;
    const fill = (t) => (chosen[t].length + extra[t]) / Math.max(1, want[t]);
    const t = ['Medium', 'Hard'].filter(room).sort((a, b) => fill(a) - fill(b))[0] || (room('Beginner') ? 'Beginner' : null);
    if (!t) break;
    extra[t]++;
  }
  for (const t of tiers) chosen[t].push(...pickSpread(spare[t], extra[t], options));
  return { chosen: tiers.flatMap((t) => chosen[t]).sort(byTierScore), want, got: Object.fromEntries(tiers.map((t) => [t, chosen[t].length])) };
}
