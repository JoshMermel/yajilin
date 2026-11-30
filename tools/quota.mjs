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
 * later level is only asked for while some tier is still short). The places of a tier that cannot be filled are shared among the tiers
 * with puzzles to spare, in proportion to their shares (55 Hard short: 10 more Beginner and 45 more Medium). Returns { chosen, want, got };
 * chosen is in book order, and shorter than n only if there are not n puzzles.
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
    const due = (t) => (extra[t] + 0.5) / TIER_SHARES[t];       // the tier furthest behind its proportion of the empty places
    const t = tiers.filter((t) => extra[t] < spare[t].length).sort((a, b) => due(a) - due(b) || TIER_SHARES[b] - TIER_SHARES[a])[0];
    if (!t) break;
    extra[t]++;
  }
  for (const t of tiers) chosen[t].push(...pickSpread(spare[t], extra[t], options));
  return { chosen: tiers.flatMap((t) => chosen[t]).sort(byTierScore), want, got: Object.fromEntries(tiers.map((t) => [t, chosen[t].length])) };
}

/** The most arrows a Beginner may have in these books: the median of their Medium and Hard puzzles on 2026-11-29, fixed since. */
export const BEGINNER_ARROW_LIMIT = {
  'diagonal-all-8x8': 11, 'diagonal-all-12x12': 24, 'diagonal-all-16x16': 44, 'diagonal-all-20x20': 68, 'diagonal-all-20x36': 118,
  'diagonal-mixed-8x8': 9, 'diagonal-mixed-12x12': 22, 'diagonal-mixed-16x16': 39, 'diagonal-mixed-20x20': 62, 'diagonal-mixed-20x36': 109,
};

/**
 * pickTierMix where a Beginner may have at most `limit` arrows: one over it is not taken from anywhere. Only when the book (levels[0], a
 * list) cannot otherwise keep its size do as many of its own over-limit Beginners stay as are missing, fewest arrows first. Also returns
 * `over`, how many of those stayed.
 */
export function pickWithinLimit([own, ...others], n, limit = Infinity, options = {}) {
  const heavy = (p) => p.tier === 'Beginner' && (p.clues?.length ?? 0) > limit;
  const within = (level) => () => (typeof level === 'function' ? level() : level).filter((p) => !heavy(p));
  const mix = pickTierMix([own, ...others].map(within), n, options);
  const kept = own.filter(heavy).sort((a, b) => a.clues.length - b.clues.length || (a.score ?? 0) - (b.score ?? 0)).slice(0, n - mix.chosen.length);
  mix.got.Beginner += kept.length;
  return { ...mix, chosen: [...mix.chosen, ...kept].sort(byTierScore), over: kept.length };
}
