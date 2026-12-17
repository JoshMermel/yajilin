// Rates yajilin puzzles by the deduction rules a human needs to solve them. The same rule table will drive the
// Hint button, so ratings, hints and docs cannot drift apart (see docs/difficulty.md).
//
// The solver never looks at the stored solution. It tries the rules a tier at a time (see nextSteps), and a puzzle's `tier` is the hardest tier any of its
// steps needed ('Unsolved' if the rules got stuck); `rules` names the rule of that step, and `score`, which orders puzzles within a tier, is the weighted sum
// of the steps above Beginner (of every step for a Beginner puzzle; plus a penalty per cell left undetermined).
//
// The tiers:
//   Beginner  one rule applied directly: clue counting (clueDone, clueFull, clueTight, rangeSameOne), boxes never touch (shadedNeighbor), dead ends and
//             forced exits, corners and corridors (tightCell), not closing the loop early (noEarlyClose, sameSegmentExits, closingCell)
//   Medium    two things together: placing a clue's boxes (cluePlacements, placementDeadEnd), two clues on a line (rangeSame, rangeFacingKnown), and a
//             what-if (a box, a dot or a segment) that breaks after at most MEDIUM_LINES forced line
//   Hard      whole-area ideas (twoEndsJoin, chokepoint, parityPocket, crossingParity, parityForces, pairedEnds, chokepointArea, colorBalance), counting with
//             bounds (rangeFacing, regionPairs), uniqueRoute (assumes one solution), and what-ifs of up to HARD_LINES forced lines; a what-if ending in an
//             area argument, or in a clue running out of room, is Hard at least
//   Expert    longer what-ifs, and trial and error (tryCell, tryEdge)
// The rule table is at the bottom (each rule with its tier, cost and a one-line label); docs/difficulty.md lists the rules with an example each. A rule with
// `band` is also part of what the generator may use: `band` is where the rule sits in the generator's rule limits (js/generator.js), which are about the speed
// and strength of its solvability check and are kept apart from the tiers a player sees.
// The rules whose arguments grow add an extra cost per line, open end or step (the `extra` functions), and the costly "imagine" rules are
// left out of prefix closures (see closure()).
// Bookkeeping (cost 1, charged once per step in which it had something to do): a segment touching a shaded cell is off, a segment makes its
// two cells loop, a loop cell with two segments has no others.
import { UNKNOWN, SHADED, LOOP, E_UNKNOWN, E_ON, E_OFF, initialState, cloneState, checkSolved } from './logic.js';
import { onCount, applySets, validEdge, firing, setCell, setEdge, oddOpenGroup } from './rules/position.js';
import { contradiction } from './rules/contradiction.js';
import { bookkeepingShadedEdges, bookkeepingEdgeEnds, bookkeepingFullCells, clueDone, clueFull, shadedNeighbor, deadEnd, forcedExits, tightCell, deadEndNeighbor, boxStarvesClue, boxStarvesClueByLines } from './rules/counting.js';
import { clueTight, regionTight, cluePlacements, placementDeadEnd, dominoBlocks, regionBlocks, dominoExit, regionExit, regionLoopExit, rangeSameOne, rangeSame, rangeFacingKnown, rangeFacing, koburinDiff, regionPairs } from './rules/ranges.js';
import { shadeForcesLines, shadeClosesLoop, boxStarvesClueByPlacements, boxProof, SHORT_CHAIN, shadeShortChain, segmentForcesLines, segmentClosesLoop, FEW_LINES, segmentNeeded, segmentStarvesClue, cornerPinch, followLines, lineRoom } from './rules/lines.js';
import { sameSegmentExits, closingCell, closingNeighbor, uniqueRoute, noEarlyClose, twoEndsJoin, pairedEndsMany } from './rules/ends.js';
import { crossingParity, colorBalance, regionBalanceFirings, parityForces, POCKET_ENDS, parityPocket, CHOKE_AREA, chokepoint, chokepointArea, POCKET_AREA, balanceBroken, chokepointCheck } from './rules/areas.js';
import { bestImagine, setFullContradiction, setAreaContradictionDetail } from './imagine.js';

// The rules live in js/rules/, one file per family; what other modules use of them is passed on from here.
export { applySets, oddOpenEnds, oddOpenGroup } from './rules/position.js';
export { contradiction } from './rules/contradiction.js';
export { rangeBounds, rangeDeduce, regionDeduce, regionTight, dominoBlocks, regionBlocks, dominoExit, regionExit, regionLoopExit, koburinDiff, regionPairs } from './rules/ranges.js';
export { followLines, lineRoom, roomGroups, boxProof, hypothesisProof, SHORT_CHAIN, FEW_LINES } from './rules/lines.js';
export { colorBalanceFirings, regionBalanceFirings, POCKET_ENDS, chokepointCheck, balanceDetail, CHOKE_AREA, POCKET_AREA } from './rules/areas.js';

export const TIERS = ['Beginner', 'Medium', 'Hard', 'Expert', 'Unsolved'];

export const TIER_INFO = {
  Beginner: { name: 'Beginner', blurb: 'one rule at a time: clue counting, cells next to boxes, dead ends, corners and corridors, and not closing the loop early' },
  Medium: { name: 'Medium', blurb: "two things together: where a clue's boxes can go, two clues on one line, and a short what-if" },
  Hard: { name: 'Hard', blurb: 'arguments about whole areas (even numbers of line ends, one-cell gateways), counting along facing clues, and multi-line what-ifs' },
  Expert: { name: 'Expert', blurb: 'long or multi-clue what-ifs, cross-region color balance, and at worst trial and error' },
  Unsolved: { name: 'Unsolved', blurb: "the hint rules can't finish it: somewhere you have to look further ahead than Hint can explain" },
};

// A what-if's tier is decided by the forced lines it needs before something breaks.
export const MEDIUM_LINES = 1, HARD_LINES = 3;
/** The tier of a what-if needing `lines` forced lines. `wide`: it ends in an argument about a whole area, or a clue running out of room: Hard at least. */
export const tierOfLines = (lines, wide = false) => (lines > HARD_LINES ? 'Expert' : wide || lines > MEDIUM_LINES ? 'Hard' : 'Medium');

export const beyondHints = (puzzle) => puzzle.rules === 'unsolved';

export const UNDETERMINED_WEIGHT = 100; // per cell the rules leave undecided (about one Hard step)

/** Try each undecided cell / segment both ways with the rules below this one; a contradiction decides it. */
function lookahead(kind) {
  return (P, st, ctx) => {
    const out = [];
    const upto = ctx.upto;
    const attempt = (set, other, info) => {
      const st2 = cloneState(st);
      applySets(st2, set);
      const r = closure(P, st2, upto);
      if (r.contradiction) out.push({ ...firing(other, info), cost: r.steps });
    };
    if (kind === 'cell') {
      for (let i = 0; i < P.N; i++) {
        if (st.cell[i] !== UNKNOWN) continue;
        attempt([setCell(i, SHADED)], [setCell(i, LOOP)], { cell: i, assumed: 'shaded' });
        attempt([setCell(i, LOOP)], [setCell(i, SHADED)], { cell: i, assumed: 'loop' });
      }
    } else {
      for (let x = 0; x < P.numEdges; x++) {
        if (st.e[x] !== E_UNKNOWN || !validEdge(P, x)) continue;
        const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
        if (st.cell[a] === SHADED || st.cell[b] === SHADED) continue;
        attempt([setEdge(x, E_ON)], [setEdge(x, E_OFF)], { edge: x, assumed: 'on' });
        attempt([setEdge(x, E_OFF)], [setEdge(x, E_ON)], { edge: x, assumed: 'off' });
      }
    }
    out.sort((p, q) => p.cost - q.cost);
    return out;
  };
}

// THE RULE TABLE: where rules are binned into tiers and given a cost. Costs are integers ("tokens"); every rule costs something,
// bookkeeping included (charged once per solving step in which it had something to do). The solver, the hints and the rating try
// the rules cheapest first (ties: table order), so the order a person meets them in IS the order of the costs. The array itself is
// sorted by tier and, within a tier, so that the cheap-to-compute rules come before the expensive ones: closure() and the generator
// use prefixes of it (everything before the lookahead rules; the generator's cheap phase stops before shadeForcesLines).
// Extra cost for the long cases of the rules that grow with the size of the argument (charged on top of the rule's cost, in the score only:
// the order a person meets the rules in is by the base cost). Two per line, end or step past what the rule's Medium split allows.
const extraShadeLines = (P, st, f) => { const pr = boxProof(P, st, f.info.cell); return 2 * Math.max(0, (pr ? pr.edges.length : f.info.forced) - FEW_LINES); };
const extraParity = (P, st, f) => 2 * Math.max(0, f.info.ends.length - POCKET_ENDS);
const extraRegionBalance = (_P, _st, f) => 6 * Math.max(0, (f.info.activeRegions || 2) - 2);
const extraTrial = (P, st, f) => 2 * (f.cost || 0);                  // trial and error: two per step of the chain it follows

export const RULES = [
  { id: 'edgesOffShaded', tier: 'Beginner', band: 'Beginner', weight: 1, free: true, find: bookkeepingShadedEdges, label: 'segments touching a box are off' },
  { id: 'edgeEnds', tier: 'Beginner', band: 'Beginner', weight: 1, free: true, find: bookkeepingEdgeEnds, label: 'a segment makes both its cells loop cells' },
  { id: 'fullCells', tier: 'Beginner', band: 'Beginner', weight: 1, free: true, find: bookkeepingFullCells, label: 'a loop cell with two segments has no others' },
  { id: 'shadedNeighbor', tier: 'Beginner', band: 'Beginner', weight: 1, find: shadedNeighbor, label: 'cells next to a box are dots' },
  { id: 'clueDone', tier: 'Beginner', band: 'Beginner', weight: 2, find: clueDone, label: 'a clue has all its boxes: the rest of its line is dots' },
  { id: 'clueFull', tier: 'Beginner', band: 'Beginner', weight: 2, find: clueFull, label: 'a clue needs every open cell left in its line: they are boxes' },
  { id: 'clueTight', tier: 'Beginner', band: 'Beginner', weight: 3, find: clueTight, label: 'a clue needs as many more boxes as fit in the open cells left in its line (every other cell): those are boxes, the ones between are dots' },
  { id: 'regionTight', tier: 'Beginner', band: 'Beginner', weight: 3, find: regionTight, label: 'a region has only one way to fit its remaining boxes without touching' },
  { id: 'rangeSameOne', tier: 'Beginner', band: 'Beginner', weight: 3, find: rangeSameOne, label: 'two clues point the same way with one cell between them: the difference of their numbers (0 or 1) says if it is a box' },
  { id: 'deadEnd', tier: 'Beginner', band: 'Beginner', weight: 4, find: deadEnd, label: 'a cell with fewer than two exits is a box' },
  { id: 'forcedExits', tier: 'Beginner', band: 'Beginner', weight: 4, find: forcedExits, label: 'a loop cell with two exits left uses both' },
  { id: 'tightCell', tier: 'Beginner', band: 'Beginner', weight: 5, find: tightCell, label: 'a box here would turn a corner-like neighbor into a dot with just one way out: this cell is a dot' },
  { id: 'noEarlyClose', tier: 'Beginner', band: 'Beginner', weight: 5, find: noEarlyClose, label: 'a segment would close the loop too early' },
  { id: 'sameSegmentExits', tier: 'Beginner', band: 'Beginner', weight: 6, find: sameSegmentExits, label: 'two of a dot\'s three ways out lead to the ends of one path: it uses the third' },
  { id: 'closingCell', tier: 'Beginner', band: 'Beginner', weight: 6, find: closingCell, label: 'a cell whose only two ways out are the ends of one path would close the loop early: it is a box' },
  { id: 'dominoBlocks', tier: 'Beginner', band: 'Beginner', weight: 6, find: dominoBlocks, label: 'a cell touching both open cells of a 1-pair must be a dot' },
  { id: 'dominoExit', tier: 'Beginner', band: 'Beginner', weight: 6, find: dominoExit, label: 'the two adjacent open cells of a 1-pair cannot join each other, forcing a box or its two remaining exits as dots' },
  { id: 'deadEndNeighbor', superseded: true, tier: 'Medium', band: 'Medium', weight: 10, find: deadEndNeighbor, label: 'a box here would strand a neighbor: this cell is a dot' },
  { id: 'cornerPinch', tier: 'Medium', band: 'Medium', weight: 10, find: cornerPinch, label: 'a box here would leave two adjacent neighbours with only two ways out, forcing both into the shared opposite corner that already has a line: this cell is a dot' },
  { id: 'closingNeighbor', tier: 'Medium', band: 'Medium', weight: 11, find: closingNeighbor, label: 'a box here would turn a neighbor into a dot whose only two ways out are the ends of one path: this cell is a dot' },
  { id: 'cluePlacements', tier: 'Medium', band: 'Medium', weight: 12, find: cluePlacements, label: 'every way to place a clue\'s boxes includes (or leaves out) this cell' },
  { id: 'placementDeadEnd', tier: 'Medium', band: 'Medium', weight: 14, find: placementDeadEnd, label: 'every way to place a clue\'s boxes that leaves no neighbor stranded includes (or leaves out) this cell' },
  { id: 'koburinDiff', tier: 'Medium', band: 'Medium', weight: 14, find: koburinDiff, label: 'two overlapping Koburin clues differ by as many boxes as cells unique to one clue' },
  { id: 'regionBlocks', tier: 'Medium', band: 'Medium', weight: 15, find: regionBlocks, label: 'every way to place a region\'s boxes puts a box next to this cell: it is a dot' },
  { id: 'regionExit', tier: 'Medium', band: 'Medium', weight: 16, find: regionExit, label: 'a region\'s boxes block an adjacent cell inside it, leaving fewer than two ways out (a box) or just two (both dots)' },
  { id: 'regionLoopExit', tier: 'Medium', band: 'Medium', weight: 18, find: regionLoopExit, label: 'a region\'s boxes block some ways out of a loop cell, forcing the remaining line(s)' },
  { id: 'shadeShortChain', superseded: true, tier: 'Hard', band: 'Medium', weight: 15, find: shadeShortChain, label: `a box here would force a couple of lines (at most ${SHORT_CHAIN} that matter) that give some cell three lines: this cell is a dot` },
  { id: 'boxStarvesClue', superseded: true, tier: 'Medium', band: 'Medium', weight: 16, find: boxStarvesClue, label: 'a box here would turn its neighbors into dots and leave a clue no room for its number of boxes: this cell is a dot' },
  { id: 'rangeSame', tier: 'Medium', band: 'Medium', weight: 20, find: rangeSame, label: 'two clues point the same way: the cells between them hold the difference of their numbers' },
  { id: 'rangeFacingKnown', tier: 'Medium', band: 'Medium', weight: 22, find: rangeFacingKnown, label: 'two clues point at each other and one part of the line has a known number of boxes: that fixes the other two parts' },
  { id: 'boxStarvesClueByLines', superseded: true, tier: 'Hard', band: 'Medium', weight: 27, find: boxStarvesClueByLines, label: 'a box here would turn its neighbors into dots and force the lines of a neighbor left with two ways out, and that leaves a clue no room for its number: this cell is a dot' },
  { id: 'twoEndsJoin', tier: 'Hard', band: 'Medium', weight: 35, find: twoEndsJoin, label: 'a sealed-off area has just two open ends: they join each other, so their far ends cannot be joined' },
  { id: 'parityPocket', tier: 'Hard', band: 'Medium', weight: 40, costly: true, find: parityPocket, label: `a move here would cut off a small pocket (at most ${POCKET_AREA} cells) with an odd number of open ends` },
  { id: 'chokepoint', tier: 'Hard', band: 'Medium', weight: 38, costly: true, find: chokepoint, label: `a move here would leave one cell as the only way between two parts of the board that both hold loop cells (the smaller part at most ${CHOKE_AREA} cells): the loop could not get in and out` },
  { id: 'regionPairs', tier: 'Hard', band: 'Hard', weight: 48, find: regionPairs, label: 'two neighbouring numbered regions together: every way to place both numbers of boxes without touching includes (or leaves out) this cell' },
  { id: 'rangeFacing', tier: 'Hard', band: 'Hard', weight: 50, find: rangeFacing, label: 'two clues point at each other: how many boxes fit in each part of the line fixes how many it holds' },
  { id: 'colorBalance', tier: 'Hard', band: 'Hard', weight: 52, find: colorBalance, label: 'the loop alternates colors, so the boxes leave light and dark cells level: that fixes how many boxes each color holds' },
  { id: 'regionBalance', tier: 'Expert', band: 'Hard', weight: 95, find: regionBalanceFirings, extra: extraRegionBalance, label: 'chessboard color balance across multiple unconstrained regions narrows a region\'s placements' },
  { id: 'crossingParity', tier: 'Hard', band: 'Hard', weight: 62, find: crossingParity, label: 'the loop crosses the border of a rectangle an even number of times' },
  { id: 'pairedEnds', tier: 'Hard', band: 'Hard', weight: 70, find: pairedEndsMany, label: 'however the open ends of a sealed-off area pair up, two lines end up as one: their far ends cannot be joined' },
  { id: 'chokepointArea', tier: 'Hard', band: 'Hard', weight: 56, costly: true, find: chokepointArea, label: 'a move here would leave one cell as the only way between two large parts of the board that both hold loop cells: the loop could not get in and out' },
  { id: 'shadeForcesLines', superseded: true, tier: 'Hard', band: 'Hard', weight: 70, find: shadeForcesLines, extra: extraShadeLines, label: 'a box here would force lines that leave a cell with three lines or too few ways out: this cell is a dot' },
  { id: 'boxStarvesClueByPlacements', byLines: true, tier: 'Hard', band: 'Hard', weight: 55, find: boxStarvesClueByPlacements, label: 'a box here would force lines that leave a clue without room to place its boxes (counting the cells that would be left with one way out): this cell is a dot' },
  { id: 'segmentStarvesClue', byLines: true, tier: 'Hard', band: 'Hard', weight: 58, costly: true, find: segmentStarvesClue, label: 'a segment here (or its absence) would force lines that leave a clue without room to place its boxes' },
  { id: 'shadeClosesLoop', superseded: true, tier: 'Hard', band: 'Hard', weight: 75, find: shadeClosesLoop, label: 'a box here would force lines that close the loop early: this cell is a dot' },
  { id: 'segmentForcesLines', byLines: true, tier: 'Medium', band: 'Hard', weight: 18, find: segmentForcesLines, label: 'a segment here (or its absence) would force lines that leave a cell with three lines or too few ways out' },
  { id: 'segmentClosesLoop', byLines: true, tier: 'Medium', band: 'Hard', weight: 20, find: segmentClosesLoop, label: 'a segment here (or its absence) would force lines that close the loop early' },
  { id: 'parityForces', tier: 'Hard', band: 'Hard', weight: 66, find: parityForces, extra: extraParity, label: 'a move here would cut off a region with an odd number of open ends' },
  { id: 'tryCell', tier: 'Expert', band: 'Hard', weight: 140, lookahead: true, find: lookahead('cell'), extra: extraTrial, label: 'trying a cell one way leads to a contradiction' },
  { id: 'tryEdge', tier: 'Expert', band: 'Hard', weight: 160, lookahead: true, find: lookahead('edge'), extra: extraTrial, label: 'trying a segment one way leads to a contradiction' },
  { id: 'uniqueRoute', tier: 'Hard', band: 'Hard', weight: 75, assumesUnique: true, find: uniqueRoute, label: 'a way of joining the open ends here could be drawn two ways, which would give two solutions: so it is not the way' },
  // The cell-hypothesis rules above flagged `superseded` (a box here would..., a dot here would...) are what the generator's solvability check and closure()
  // still use (they are sound and fast). The human rating and Hint use ONE rule instead: imagine a box or a dot in a cell, follow the easy rules until
  // something breaks, and prune the chain to what matters (js/imagine.js). Cognitive complexity decides the tier, and the id says which tier that was:
  // `imagine` (Medium), `imagineLong` (Hard), `imagineDeep` (Expert); the step's cost lives inside its tier's disjoint weight band (whatIfCost). These sit after
  // the lookahead rules so that no prefix of the table includes them. The rules flagged `byLines` are what-ifs too: their `tier` here is the lowest they can have.
  { id: 'imagine', byLines: true, tier: 'Medium', band: 'Medium', weight: 16, virtual: true, costly: true, find: imagineFind, label: 'imagine a box (or a dot) here and follow the easy rules: after at most one forced line something breaks, so this cell is a dot (or a box)' },
  { id: 'imagineLong', byLines: true, tier: 'Hard', band: 'Hard', weight: 45, virtual: true, costly: true, find: imagineFind, label: 'imagine a box (or a dot) here and follow the easy rules through a few forced lines, or to an area that cannot work: something breaks, so this cell is a dot (or a box)' },
  { id: 'imagineDeep', byLines: true, tier: 'Expert', band: 'Hard', weight: 95, virtual: true, costly: true, find: imagineFind, label: 'imagine a box (or a dot) here and follow the easy rules through a long chain of forced lines: something breaks, so this cell is a dot (or a box)' },
];

// The order a person (the rating, the hints) tries the rules in: bookkeeping first, then a tier at a time, cheapest first within a tier (ties: table order).
// The what-ifs are slotted between the tiers by their length (see nextSteps). Rules flagged assumesUnique are valid only if the puzzle has exactly one
// solution. They sit after the lookahead rules in the table so that everything that takes "solved by the rules" as proof of uniqueness (solvedByRules,
// closure, the generator) never uses them.
export const HUMAN_ORDER = RULES.map((r, i) => [r, i]).filter(([r]) => !r.free && !r.superseded && !r.virtual)
  .sort((p, q) => TIERS.indexOf(p[0].tier) - TIERS.indexOf(q[0].tier) || p[0].weight - q[0].weight || p[1] - q[1]).map(([r]) => r);
export const MEDIUM_UPTO = RULES.findIndex((r) => r.band === 'Hard');
const FIRST_LOOKAHEAD = RULES.findIndex((r) => r.lookahead);
export const RULE_IDS = RULES.map((r) => r.id);
export const tierOfRule = (id) => (id === 'unsolved' ? 'Unsolved' : RULES.find((r) => r.id === id).tier);
export const ruleLabel = (id) => (id === 'unsolved' ? 'none of the current rules finishes it' : RULES.find((r) => r.id === id).label);
const byId = (id) => RULES[RULE_IDS.indexOf(id)];
const patternsOf = (tier) => HUMAN_ORDER.filter((r) => r.tier === tier && !r.byLines);

/**
 * Apply every rule below index `upto` until nothing changes or a contradiction appears (the engine inside the
 * lookahead rules: "follow what it forces"). Mutates `st`. Returns { contradiction, steps }.
 */
// COSTLY rules (flag `costly`) imagine a move and follow it for every cell or segment: dotShortChain, dotForcesLines, shadeFewLines,
// segmentShortChain, parityPocket, segmentStarvesClue, chokepoint, chokepointArea. closure() with a prefix (`upto` a number: the generator's solvability check, solvedByRules,
// and the inner closure of tryCell / tryEdge) leaves them out, which keeps generation and trial and error as fast as before 2026-11-21; they are
// sound, so leaving them out only makes those checks a little more conservative. The rating and the hints (nextSteps) use every rule.
export function closure(P, st, upto = FIRST_LOOKAHEAD) {
  // `upto` is a prefix length of the rule table, or a list of rule ids (then exactly those rules, plus the bookkeeping, are used)
  const allowed = Array.isArray(upto) ? new Set(upto) : null;
  let steps = 0;
  for (let guard = 0; guard < 5000; guard++) {
    if (contradiction(P, st)) return { contradiction: true, steps };
    let fired = false;
    for (let r = 0; r < (allowed ? RULES.length : upto); r++) {
      if (allowed && !(RULES[r].free || allowed.has(RULES[r].id))) continue;   // a chosen set of rules instead of a prefix of the table
      if (!allowed && RULES[r].costly) continue;   // a prefix leaves out the costly "imagine" rules (see COSTLY below): rate() and Hint still use them
      const fs = RULES[r].find(P, st, { upto: r });
      if (!fs.length) continue;
      for (const f of fs) if (!applySets(st, f.sets)) return { contradiction: true, steps };
      steps++; fired = true;
      break;
    }
    if (!fired) return { contradiction: false, steps };
  }
  throw new Error('closure did not settle');
}

// ---- the what-ifs: an imagined box or dot (js/imagine.js), a segment imagined drawn or missing, and a clue left short of room
setFullContradiction(contradiction);
setAreaContradictionDetail((P, st) => {
  const g = oddOpenGroup(P, st);
  if (g) return { kind: 'area', subkind: 'oddEnds', ends: g.ends, area: g.cells };
  const c = chokepointCheck(P, st);
  if (c) return { kind: 'area', subkind: 'chokepoint', cut: c.cut, area: c.part, samePath: c.samePath, trapEnds: c.trapEnds };
  if (balanceBroken(P, st)) return { kind: 'area', subkind: 'balanceBroken' };
  return null;
});
/**
 * Monotonic cognitive score for an imagined chain, mapped cleanly into its tier's disjoint weight band:
 *   Medium: 16..24, Hard: 45..74, Expert: 95+
 * When `cls` is omitted (e.g. hex `imagineEffort`), derives the tier via `tierOfLines(nE, area)`.
 */
export function whatIfCost({ nE = 0, nB = 0, nD = 0 }, area = false, cls = null) {
  const tier = (cls && cls.tier) || tierOfLines(nE, area);
  if (tier === 'Medium') {
    return Math.min(24, 16 + 3 * nE + Math.min(5, nB + nD));
  }
  if (tier === 'Hard') {
    if (area) {
      const areaLen = cls && cls.broke && cls.broke.area ? cls.broke.area.length : 6;
      return Math.min(74, 52 + 4 * nE + Math.min(10, areaLen) + Math.min(6, nB + nD));
    }
    const clues = cls ? (cls.clueCount || 0) : 0;
    const early = cls && cls.broke && cls.broke.kind === 'earlyClose' ? 5 : 0;
    return Math.min(74, 45 + 4 * nE + 3 * clues + early + Math.min(6, nB + nD));
  }
  const clues = cls ? (cls.clueCount || 0) : 0;
  const jumps = cls ? ((cls.disjointJumps || 0) + (cls.tipSwitches || 0)) : 0;
  const specDot = cls && cls.specDotForced ? 10 : 0;
  const ms = cls ? Math.max(0, (cls.mentalSteps || 1) - 1) : 0;
  const areaBonus = area ? (cls && cls.areaSimple ? 10 : 20) : 0;
  return 95 + 15 * Math.max(0, clues - 1) + 12 * jumps + specDot + 8 * ms + areaBonus + 5 * nE + (nB + nD);
}
const WIDE = 2.5;                                    // where an area argument or a starved clue comes in the order: after two forced lines, before three
const IMAGINE_ID = { Medium: 'imagine', Hard: 'imagineLong', Expert: 'imagineDeep' };
/** The firing for an imagined chain found by bestImagine: a box imagined means the cell is a dot, a dot imagined means it is a box. */
const imagineFiring = (f) => {
  const cls = f.cls || f.pr.cls;
  return {
    sets: [setCell(f.cell, f.pol === SHADED ? LOOP : SHADED)],
    info: {
      cell: f.cell,
      hyp: f.pol === SHADED ? 'box' : 'dot',
      cost: whatIfCost(f.pr, f.area, cls),
      area: f.area,
      nE: f.pr.nE, nB: f.pr.nB, nD: f.pr.nD,
      mentalSteps: cls ? cls.mentalSteps : 0,
      clueCount: cls ? cls.clueCount : 0,
      disjointJumps: cls ? cls.disjointJumps : 0,
      tipSwitches: cls ? cls.tipSwitches : 0,
      specDotForced: cls ? !!cls.specDotForced : false,
      areaSimple: cls ? !!cls.areaSimple : false,
      facts: f.pr.facts.map(({ k, i, v, rule, clue, src }) => ({ k, i, v, rule, ...(clue !== undefined ? { clue } : {}), ...(src !== undefined ? { src } : {}) })),
      forbid: f.pr.forbid,
    },
  };
};
/** The `find` of the imagine rules: the first chain, as a firing (or none). Needs a position the easy rules have nothing more to do in. */
function imagineFind(P, st) {
  const f = bestImagine(P, st);
  return f ? [imagineFiring(f)] : [];
}
function imagineStep(P, st) {
  const f = bestImagine(P, st);
  if (!f) return null;
  const cls = f.cls || f.pr.cls;
  const tier = cls ? cls.tier : tierOfLines(f.pr.nE, f.area);
  const rank = tier === 'Medium' ? Math.min(MEDIUM_LINES, f.pr.nE)
    : tier === 'Hard'
      ? (!f.area && cls && cls.mentalSteps <= 1 && cls.clueCount === 0 && f.pr.nE <= 2 ? 2 : (f.area ? WIDE : HARD_LINES))
      : Math.max(HARD_LINES + 1, f.pr.nE + (cls && cls.clueCount > 1 ? 2 : 0) + (cls ? (cls.disjointJumps + cls.tipSwitches) : 0));
  const firing0 = imagineFiring(f);
  return { rule: IMAGINE_ID[tier], tier, lines: f.pr.nE, rank, weight: firing0.info.cost, firings: [firing0] };
}
/** The lines a segment move needs before the loop closes early: the new lines on the cycle and what they rest on. */
function closingLines(P, st, info) {
  const s2 = cloneState(st); s2.e[info.edge] = info.assumed === 'off' ? E_OFF : E_ON;
  const why = { off: new Map(), ev: new Map(), events: [] };
  if (followLines(P, s2, Infinity, why) < 0 || !s2.closedEarly) return info.forced;
  const parent = Array.from({ length: P.N }, (_, i) => i);
  const find = (a) => { while (parent[a] !== a) a = parent[a] = parent[parent[a]]; return a; };
  let root = -1;
  for (let x = 0; x < P.numEdges; x++) {
    if (s2.e[x] !== E_ON) continue;
    const a = x >> 1, ra = find(a), rb = find((x & 1) ? a + P.cols : a + 1);
    if (ra === rb) root = a; else parent[ra] = rb;
  }
  if (root < 0) return info.forced;
  const stack = [], need = new Set(), seen = new Set();
  for (let x = 0; x < P.numEdges; x++) if (s2.e[x] === E_ON && find(x >> 1) === find(root)) stack.push(x);
  while (stack.length) {
    const x = stack.pop(); if (seen.has(x)) continue; seen.add(x);
    if (st.e[x] === E_UNKNOWN && x !== info.edge) need.add(x);
    const id = why.ev.get(x); if (id !== undefined) stack.push(...why.events[id].deps);
  }
  return need.size;
}
const SEGMENT_LOOKS = 60;                            // the segment moves measured per rule (those that force the fewest lines)
/** The shortest segment move that breaks something (segmentForcesLines, segmentClosesLoop), or null. */
function segmentStep(P, st, skip) {
  let best = null;
  for (const id of ['segmentForcesLines', 'segmentClosesLoop']) {
    if (skip.has(id)) continue;
    const rule = byId(id), found = rule.find(P, st).sort((a, b) => a.info.forced - b.info.forced).slice(0, SEGMENT_LOOKS);
    for (const f of found) {
      if (best && best.rank <= MEDIUM_LINES) break;
      const n = Math.min(id === 'segmentForcesLines' ? segmentNeeded(P, st, f.info) : closingLines(P, st, f.info), f.info.forced);
      const tier = n <= MEDIUM_LINES ? 'Medium' : n <= 2 ? 'Hard' : 'Expert';
      const rank = tier === 'Expert' ? Math.max(HARD_LINES + 1, n) : n;
      const weight = tier === 'Medium' ? (id === 'segmentClosesLoop' ? 20 : 18)
        : tier === 'Hard' ? (id === 'segmentClosesLoop' ? 54 : 50)
          : 95 + 10 * (n - 3);
      if (!best || rank < best.rank) best = { rule: id, tier, lines: n, rank, weight, firings: [f] };
    }
  }
  return best;
}
/** The fewest forced lines (drawn in the order they are forced) after which the clue is short of room. */
function starvingLines(P, st, [kind, index, value], clue) {
  const starves = (cap) => {
    const probe = cloneState(st); (kind === 'c' ? probe.cell : probe.e)[index] = value;
    followLines(P, probe, cap);
    const { room, shaded } = lineRoom(P, probe, clue);
    return P.lo[clue] - shaded > room;
  };
  if (starves(0)) return 0;
  if (!starves(60)) return 61;
  let lo = 1, hi = 60;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starves(mid)) hi = mid; else lo = mid + 1;
  }
  return lo;
}
const STARVE_LOOKS = 40;
/** A short enough move that leaves a clue without room (boxStarvesClueByPlacements, segmentStarvesClue), or null. */
function starveStep(P, st, skip) {
  let best = null;
  for (const id of ['boxStarvesClueByPlacements', 'segmentStarvesClue']) {
    if (skip.has(id)) continue;
    const rule = byId(id);
    for (const f of rule.find(P, st).slice(0, STARVE_LOOKS)) {
      const set = id === 'boxStarvesClueByPlacements' ? ['c', f.info.cell, SHADED] : ['e', f.info.edge, f.info.assumed === 'off' ? E_OFF : E_ON];
      const n = starvingLines(P, st, set, f.info.clue), rank = Math.max(n, WIDE);
      const tier = n <= 2 ? 'Hard' : 'Expert';
      const weight = tier === 'Hard' ? (id === 'segmentStarvesClue' ? 58 : 55) + 4 * n : 95 + 10 * (n - 3);
      if (!best || rank < best.rank) best = { rule: id, tier, lines: n, rank, weight, firings: [f] };
      if (best.rank <= WIDE) return best;
    }
  }
  return best;
}

/**
 * The easiest step there is in `st`: { rule, tier, weight, firings: [{sets, info}] } (a what-if also has `lines`), or null if the rules are stuck.
 * Bookkeeping is applied to `st` first (silently), so `st` is the position the rules saw. The order: the Beginner rules; the Medium rules; a what-if of one
 * line (imagined cell, then segment); one of two lines; the Hard rules; a what-if of up to three lines (or an area argument); the shortest of all the longer
 * ones, with the starved clues; trial and error. A pattern rule's step has every firing of that rule; a what-if's step has the one move.
 */
export function nextSteps(P, st, bookkeeping = null, without = null) {
  for (;;) {
    let any = false;
    for (const r of RULES) {
      if (!r.free) continue;
      let changed = false;
      for (const f of r.find(P, st, {})) { if (applySets(st, f.sets)) { any = true; changed = true; } else return null; }
      if (changed && bookkeeping) bookkeeping[r.id] = true;   // the caller charges the rule's cost: bookkeeping is not free
    }
    if (!any) break;
  }
  const skip = new Set(without || []);                              // (tests and tools: rate as if a rule did not exist)
  const first = (rules) => {
    for (const rule of rules) {
      if (skip.has(rule.id)) continue;
      const firings = rule.find(P, st, { upto: FIRST_LOOKAHEAD });
      if (firings.length) return { rule: rule.id, tier: rule.tier, weight: rule.weight, firings };
    }
    return null;
  };
  const shortest = (...steps) => steps.filter(Boolean).sort((a, b) => a.rank - b.rank)[0] || null;       // (ties: the first named)
  const upTo = (rank, step) => (step && step.rank <= rank ? step : null);
  const easy = first(patternsOf('Beginner')) || first(patternsOf('Medium'));
  if (easy) return easy;
  const cell = Object.values(IMAGINE_ID).some((id) => skip.has(id)) ? null : imagineStep(P, st);
  if (upTo(MEDIUM_LINES, cell)) return cell;
  const segment = segmentStep(P, st, skip);
  // Prefer clean structural Hard patterns (parity pockets, chokepoints, region pairs, etc.) ahead of Hard supposition chains
  const hardPure = patternsOf('Hard').filter((r) => !r.assumesUnique);
  const hardUnique = patternsOf('Hard').filter((r) => r.assumesUnique);
  const brief = upTo(MEDIUM_LINES, segment)
    || first(hardPure)
    || shortest(upTo(HARD_LINES, cell), upTo(HARD_LINES, segment))
    || first(hardUnique);
  if (brief) return brief;
  return shortest(cell, segment, starveStep(P, st, skip)) || first(patternsOf('Expert'));
}

/** The first step of nextSteps with its first move: { rule, tier, weight, extra, sets, info }, or null. */
export function nextStep(P, st, bookkeeping = null, without = null) {
  const r = nextSteps(P, st, bookkeeping, without);
  if (!r) return null;
  const rule = byId(r.rule), f = r.firings[0];
  const extra = rule.extra ? rule.extra(P, st, f) : 0;                // the long cases cost more (see the extra* functions)
  return { rule: r.rule, tier: r.tier, weight: r.weight, extra, sets: f.sets, info: f.info, lines: r.lines };
}

/** Fully decided? Every cell known, every loop cell has two segments. */
export function isComplete(P, st) {
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] === UNKNOWN) return false;
    if (st.cell[i] === LOOP && onCount(P, st, i) !== 2) return false;
  }
  return true;
}

/**
 * Score a sequence of steps with harmonic diminishing returns on repeated Medium rules (100% / 50% / 33% / 25% floor per rule ID)
 * so repeated Medium busywork never drowns out genuine Hard/Expert steps. Beginner puzzles count all steps; above Beginner leaves Beginner out.
 */
export function scoreSteps(steps, tier) {
  const counted = tier === 'Beginner' ? steps : steps.filter((s) => s.tier !== 'Beginner');
  const seenMed = {};
  let total = 0;
  for (const s of counted) {
    const p = s.weight + (s.extra || 0);
    if (s.tier === 'Medium') {
      const k = (seenMed[s.rule] = (seenMed[s.rule] || 0) + 1);
      total += Math.round(p * Math.max(0.25, 1 / k));
    } else {
      total += p;
    }
  }
  return total;
}

/**
 * Solve like a human. Returns { solved, rules (the rule of the hardest step, or 'unsolved'), tier, score, work (steps above Beginner), steps, counts, state }.
 * `without`: rule ids to leave out. `steps` lists every counted step { rule, tier, weight, sets, info }; `counts` maps rule id -> times used.
 */
export function rate(P, { without = null } = {}) {
  const st = initialState(P);
  const steps = [];
  const counts = {};
  for (let guard = 0; guard < 3000; guard++) {
    if (!contradiction(P, st) && isComplete(P, st)) break;
    const bk = {};
    const step = nextStep(P, st, bk, without);
    for (const id of Object.keys(bk)) {          // bookkeeping that had something to do costs its price, once per step
      const rule = byId(id);
      steps.push({ rule: id, tier: rule.tier, weight: rule.weight, sets: [], info: { bookkeeping: true } });
      counts[id] = (counts[id] || 0) + 1;
    }
    if (!step) break;
    if (!applySets(st, step.sets)) break;
    steps.push(step);
    counts[step.rule] = (counts[step.rule] || 0) + 1;
  }
  // run the bookkeeping one last time so the final state is tidy
  beginnerBookkeeping(P, st);
  const shaded = Uint8Array.from(st.cell, (v) => (v === SHADED ? 1 : 0));
  const edges = Int8Array.from(st.e, (v) => (v === E_ON ? 1 : 0));
  const solved = isComplete(P, st) && checkSolved(P, shaded, edges);
  const price = (s) => s.weight + (s.extra || 0);
  let hardest = null;                            // the step of the highest tier (ties: the dearest)
  for (const s of steps) if (!hardest || (TIERS.indexOf(s.tier) - TIERS.indexOf(hardest.tier) || price(s) - price(hardest)) > 0) hardest = s;
  const tier = !solved ? 'Unsolved' : hardest ? hardest.tier : 'Beginner';
  const rules = !solved ? 'unsolved' : hardest ? hardest.rule : 'clueDone';
  const work = steps.filter((s) => s.tier !== 'Beginner').length;
  let unknown = 0;
  for (let i = 0; i < P.N; i++) if (st.cell[i] === UNKNOWN) unknown++;
  const score = scoreSteps(steps, tier) + (solved ? 0 : unknown * UNDETERMINED_WEIGHT);
  return { solved, rules, tier, score, work, steps, counts, state: st };
}

/** Rate a CSV-style puzzle object in place (rules, tier, score), as the library tools do. */
export function ratePuzzle(P) {
  const r = rate(P);
  P.rules = r.rules; P.tier = r.tier; P.score = r.score;
  return r;
}

export const compareRatings = (a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || a.score - b.score;

/**
 * Do the rules below the lookahead rules solve the puzzle (no trial and error)? Used by the generator: the rules are
 * sound, so a puzzle they solve has exactly one solution without any exhaustive search. `upto` limits the rules used
 * (default: all but the lookahead rules). Returns { solved, state, steps }.
 */
export function solvedByRules(P, upto = FIRST_LOOKAHEAD) {
  const st = initialState(P);
  const r = closure(P, st, upto);
  return { solved: !r.contradiction && isComplete(P, st), state: st, steps: r.steps };
}

/** The Beginner prefix of the rule table: the `upto` that limits the generator (and solvedByRules) to Beginner puzzles. */
export const BEGINNER_UPTO = RULES.findIndex((r) => r.band === 'Medium');
const BEGINNER_FREE = RULES.slice(0, BEGINNER_UPTO).filter((r) => r.free), BEGINNER_REAL = RULES.slice(0, BEGINNER_UPTO).filter((r) => !r.free);

/**
 * Apply a deduction and carry out the bookkeeping it starts (boxes switch their segments off, a drawn segment makes both its cells loop
 * cells, a cell with two segments has no others), looking only at what changed. Starting from a position where the bookkeeping rules have
 * nothing to do, it ends in one again: the same one that running those rules over the whole board would reach. False on a conflict.
 */
function applyTidy(P, st, sets) {
  const { cell, e } = st, { ed, cols } = P, boxes = [], lines = [];
  for (const [k, i, v] of sets) {
    const arr = k === 'c' ? cell : e;
    if (arr[i] === v) continue;
    if (arr[i] !== 0) return false;
    arr[i] = v;
    if (k === 'c') { if (v === SHADED) boxes.push(i); } else if (v === E_ON) lines.push(i);
  }
  while (boxes.length) { const i = boxes.pop(); for (let d = 0; d < 4; d++) { const x = ed[i * 4 + d]; if (x < 0) continue; if (e[x] === E_ON) return false; e[x] = E_OFF; } }
  while (lines.length) {
    const x = lines.pop(), a = x >> 1, b = (x & 1) ? a + cols : a + 1;
    for (let c = a; ; c = b) {
      if (cell[c] === UNKNOWN) cell[c] = LOOP; else if (cell[c] !== LOOP) return false;
      const on = onCount(P, st, c);
      if (on > 2) return false;
      if (on === 2) for (let d = 0; d < 4; d++) { const y = ed[c * 4 + d]; if (y >= 0 && e[y] === E_UNKNOWN) e[y] = E_OFF; }
      if (c === b) break;
    }
  }
  return true;
}
/** Apply the firings; true if anything changed, null on a conflict. */
function applyFirings(st, firings) {
  let changed = false;
  for (const f of firings) {
    for (const [k, i, v] of f.sets) if ((k === 'c' ? st.cell : st.e)[i] !== v) { changed = true; break; }
    if (!applySets(st, f.sets)) return null;
  }
  return changed;
}
/** The bookkeeping rules to a fixed point; false on a conflict. */
export function beginnerBookkeeping(P, st) {
  for (let any = true; any;) { any = false; for (const r of BEGINNER_FREE) { const c = applyFirings(st, r.find(P, st, {})); if (c === null) return false; any ||= c; } }
  return true;
}

/**
 * solvedByRules(P, BEGINNER_UPTO), 3 to 4 times faster: the same fixed point, reached by applying every rule's firings in one sweep
 * instead of starting again from the first rule after each one that fires. For puzzles whose stored solution is valid (the generator's);
 * it does not look for contradictions beyond two deductions that disagree. Returns { solved, state }.
 */
export function solvedByBeginnerRules(P) {
  const st = initialState(P);
  if (!beginnerBookkeeping(P, st)) return { solved: false, state: st };
  for (let any = true; any;) {
    any = false;
    for (const r of BEGINNER_REAL) {
      for (const f of r.find(P, st, {})) {
        if (!any) for (const [k, i, v] of f.sets) if ((k === 'c' ? st.cell : st.e)[i] !== v) { any = true; break; }
        if (!applyTidy(P, st, f.sets)) return { solved: false, state: st };
      }
    }
  }
  return { solved: isComplete(P, st), state: st };
}

/**
 * solvedByRules(P, upto) for a puzzle built from a solution (the generator's), several times faster and with the same answer: such a
 * position can never become impossible, so that is checked once at the end instead of before every rule, and the bookkeeping follows only
 * what changed. The other rules still run in table order, starting again from the first after each one that fires.
 */
export function solvedByGeneratorRules(P, upto = FIRST_LOOKAHEAD) {
  const st = initialState(P);
  const stuck = () => ({ solved: false, state: st });
  if (!beginnerBookkeeping(P, st)) return stuck();
  next: for (;;) {
    for (let r = 0; r < upto; r++) {
      if (RULES[r].free || RULES[r].costly) continue;
      const found = RULES[r].find(P, st, { upto: r });
      if (!found.length) continue;
      for (const f of found) if (!applyTidy(P, st, f.sets)) return stuck();
      continue next;
    }
    return { solved: isComplete(P, st) && !contradiction(P, st), state: st };
  }
}

export { FIRST_LOOKAHEAD };
