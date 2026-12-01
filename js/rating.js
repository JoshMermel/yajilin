// Rates yajilin puzzles by the deduction rules a human needs to solve them. The same rule table will drive the
// Hint button, so ratings, hints and docs cannot drift apart (see docs/difficulty.md).
//
// The solver always applies the easiest applicable rule and never looks at the stored solution. A puzzle's `rules`
// value is the hardest rule it needed ('unsolved' if the rules got stuck); its `tier` is that rule's tier and its
// `score` the weighted sum of every step taken (plus a penalty per cell left undetermined).
//
// The rules are in the RULES table at the bottom (each with its tier, cost and a one-line label) and in docs/difficulty.md, which
// lists them in the order a person meets them (cheapest first) with an example each. In short, by tier:
//   Beginner  clue counting (clueDone, clueFull, clueTight, rangeSameOne), boxes never touch (shadedNeighbor), dead ends and forced exits,
//             corners and corridors (tightCell), not closing the loop early (noEarlyClose, sameSegmentExits, closingCell)
//   Medium    placing a clue's boxes (cluePlacements, placementDeadEnd, rangeSame, rangeFacingKnown), and imagining ONE box, dot or segment
//             and following a short chain: deadEndNeighbor, shadeShortChain, boxStarvesClue, closingNeighbor, dotShortChain, twoEndsJoin,
//             shadeFewLines, segmentShortChain, boxStarvesClueByLines, parityPocket, chokepoint
//   Hard      counting with bounds (rangeFacing), colour balance, chokepoints around large areas (chokepointArea), the long chains (shadeForcesLines, boxStarvesClueByPlacements,
//             segmentStarvesClue, shadeClosesLoop, dotForcesLines, segmentForcesLines, segmentClosesLoop), parity of large areas
//             (crossingParity, parityForces), pairing four or six open ends (pairedEnds), uniqueRoute (assumes one solution), and trial
//             and error (tryCell, tryEdge)
// The rules whose arguments grow add an extra cost per line, open end or step (the `extra` functions), and the costly "imagine" rules are
// left out of prefix closures (see closure()).
// Bookkeeping (cost 1, charged once per step in which it had something to do): a segment touching a shaded cell is off, a segment makes its
// two cells loop, a loop cell with two segments has no others.
import { UNKNOWN, SHADED, LOOP, E_UNKNOWN, E_ON, E_OFF, initialState, cloneState, checkSolved } from './logic.js';
import { onCount, applySets, validEdge, firing, setCell, setEdge } from './rules/position.js';
import { contradiction } from './rules/contradiction.js';
import { bookkeepingShadedEdges, bookkeepingEdgeEnds, bookkeepingFullCells, clueDone, clueNot, clueFull, shadedNeighbor, deadEnd, forcedExits, tightCell, deadEndNeighbor, boxStarvesClue, boxStarvesClueByLines } from './rules/counting.js';
import { clueTight, cluePlacements, placementDeadEnd, rangeSameOne, rangeSame, rangeFacingKnown, rangeFacing, regionPairs } from './rules/ranges.js';
import { shadeForcesLines, shadeClosesLoop, boxStarvesClueByPlacements, boxProof, SHORT_CHAIN, shadeShortChain, segmentForcesLines, segmentClosesLoop, FEW_LINES, shadeFewLines, segmentNeeded, SEGMENT_SHORT, segmentShortChain, segmentStarvesClue } from './rules/lines.js';
import { sameSegmentExits, closingCell, closingNeighbor, uniqueRoute, noEarlyClose, twoEndsJoin, pairedEndsMany } from './rules/ends.js';
import { crossingParity, colorBalance, parityForces, POCKET_ENDS, parityPocket, CHOKE_AREA, chokepoint, chokepointArea, POCKET_AREA } from './rules/areas.js';
import { bestImagine, setFullContradiction, MEDIUM_MAX } from './imagine.js';

// The rules live in js/rules/, one file per family; what other modules use of them is passed on from here.
export { applySets, oddOpenEnds, oddOpenGroup } from './rules/position.js';
export { contradiction } from './rules/contradiction.js';
export { rangeBounds, rangeDeduce, regionDeduce, regionPairs } from './rules/ranges.js';
export { followLines, lineRoom, roomGroups, boxProof, hypothesisProof, SHORT_CHAIN, FEW_LINES, SEGMENT_SHORT } from './rules/lines.js';
export { colorBalanceFirings, POCKET_ENDS, chokepointCheck, CHOKE_AREA, POCKET_AREA } from './rules/areas.js';

export const TIERS = ['Beginner', 'Medium', 'Hard', 'Expert'];

export const TIER_INFO = {
  Beginner: { name: 'Beginner', blurb: 'clue counting, cells next to boxes, dead ends, corners and corridors, and not closing the loop early' },
  Medium: { name: 'Medium', blurb: "placing a clue's boxes, and imagining one box, dot or segment and following a short chain of forced lines" },
  Hard: { name: 'Hard', blurb: 'long chains of forced lines, counting with bounds along facing clues, parity of large areas, and at worst trial and error' },
  Expert: { name: 'Expert', blurb: "the hint rules can't finish it: somewhere you have to look further ahead than Hint can explain" },
};

export const beyondHints = (puzzle) => puzzle.rules === 'unsolved';

export const UNDETERMINED_WEIGHT = 100; // per cell the rules leave undecided (about one Hard step)

// ---- imagine a dot
//
// The mirror of the "imagine a box" rules: put a dot on a cell that a clue counts, follow the easy consequences (a clue then needing every
// open cell it has left, or exactly every other one; dots next to boxes; dead ends; a cell with two ways out using both), and if that ends in a
// contradiction the cell is a box (or, when the dot only forces the clue's one other open cell to be its last box, that cell is a dot: info.box).
// dotShortChain allows DOT_SHORT steps (Medium); dotForcesLines follows them to the end (Hard).

const DOT_RULES = ['shadedNeighbor', 'clueDone', 'clueFull', 'clueTight', 'deadEnd', 'forcedExits'];
export const DOT_SHORT = 4;
/**
 * Put a dot at `cell` and apply DOT_RULES (with the bookkeeping) until they stop, a contradiction appears, or `cap` steps are taken.
 * Returns { contradiction, steps, trace: [{ rule, sets, infos }], s2 }.
 */
export function dotTrace(P, st, cell, cap = Infinity) {
  const s2 = cloneState(st); s2.cell[cell] = LOOP;
  const trace = [];
  let steps = 0;
  for (let guard = 0; guard < 500; guard++) {
    if (contradiction(P, s2)) return { contradiction: true, steps, trace, s2 };
    let fired = false;
    for (const r of RULES) {
      if (!(r.free || DOT_RULES.includes(r.id))) continue;
      const fs = r.find(P, s2, {});
      if (!fs.length) continue;
      const sets = fs.flatMap((f) => f.sets).filter(([k, i, v]) => (k === 'c' ? s2.cell : s2.e)[i] !== v);
      let ok = true;
      for (const f of fs) if (!applySets(s2, f.sets)) ok = false;
      if (!r.free) { steps++; trace.push({ rule: r.id, sets, infos: fs.map((f) => f.info) }); }
      if (!ok) return { contradiction: true, steps, trace, s2 };
      fired = true;
      break;
    }
    if (!fired || steps > cap) return { contradiction: false, steps, trace, s2 };
  }
  return { contradiction: false, steps, trace, s2 };
}

/** The cells some clue counts (where a dot changes what a clue can do). */
const countedCells = (P) => {
  if (P._counted) return P._counted;
  const c = new Uint8Array(P.N);
  P.clues.forEach((cl, k) => { if (cl.n >= 0) for (const i of P.rays[k]) c[i] = 1; });
  return (P._counted = c);
};

function dotChain(P, st, cap) {
  const out = [], counted = countedCells(P);
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN || !counted[i]) continue;
    const t = dotTrace(P, st, i, cap);
    if (!t.contradiction || t.steps > cap) continue;
    // A dot whose first consequence is "the clue's only other open cell is its last box" is the same thing as imagining that box: it makes
    // the clue complete, so `i` is a dot again and the rest follows. A person finds that one the other way round ("a box at X is
    // impossible, so X is a dot"), and then the clue itself makes `i` a box as a next step, so that is how it is reported.
    const first = t.trace[0], f = first && first.rule === 'clueFull' && first.infos.length === 1 ? first.infos[0] : null;
    if (f && f.cells.length === 1 && P.rays[f.clue].includes(i)) out.push(firing([setCell(f.cells[0], LOOP)], { cell: i, box: f.cells[0], steps: t.steps }));
    else out.push(firing([setCell(i, SHADED)], { cell: i, steps: t.steps }));
  }
  return out.sort((a, b) => a.info.steps - b.info.steps || a.info.cell - b.info.cell);
}
const dotShortChain = (P, st) => dotChain(P, st, DOT_SHORT);
const dotForcesLines = (P, st) => dotChain(P, st, Infinity);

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
const extraSegmentLines = (P, st, f) => 2 * Math.max(0, Math.min(segmentNeeded(P, st, f.info), f.info.forced ?? Infinity) - SEGMENT_SHORT);
const extraParity = (P, st, f) => 2 * Math.max(0, f.info.ends.length - POCKET_ENDS);
const extraDotSteps = (P, st, f) => 2 * Math.max(0, f.info.steps - DOT_SHORT);
const extraTrial = (P, st, f) => 2 * (f.cost || 0);                  // trial and error: two per step of the chain it follows

export const RULES = [
  { id: 'edgesOffShaded', tier: 'Beginner', weight: 1, free: true, find: bookkeepingShadedEdges, label: 'segments touching a box are off' },
  { id: 'edgeEnds', tier: 'Beginner', weight: 1, free: true, find: bookkeepingEdgeEnds, label: 'a segment makes both its cells loop cells' },
  { id: 'fullCells', tier: 'Beginner', weight: 1, free: true, find: bookkeepingFullCells, label: 'a loop cell with two segments has no others' },
  { id: 'shadedNeighbor', tier: 'Beginner', weight: 1, find: shadedNeighbor, label: 'cells next to a box are dots' },
  { id: 'clueDone', tier: 'Beginner', weight: 2, find: clueDone, label: 'a clue has all its boxes: the rest of its line is dots' },
  { id: 'clueFull', tier: 'Beginner', weight: 2, find: clueFull, label: 'a clue needs every open cell left in its line: they are boxes' },
  { id: 'clueNot', tier: 'Beginner', weight: 3, find: clueNot, label: 'a "not n" clue has one open cell left: it may not make the count n' },
  { id: 'clueTight', tier: 'Beginner', weight: 3, find: clueTight, label: 'a clue needs as many more boxes as fit in the open cells left in its line (every other cell): those are boxes, the ones between are dots' },
  { id: 'rangeSameOne', tier: 'Beginner', weight: 3, find: rangeSameOne, label: 'two clues point the same way with one cell between them: the difference of their numbers (0 or 1) says if it is a box' },
  { id: 'deadEnd', tier: 'Beginner', weight: 4, find: deadEnd, label: 'a cell with fewer than two exits is a box' },
  { id: 'forcedExits', tier: 'Beginner', weight: 4, find: forcedExits, label: 'a loop cell with two exits left uses both' },
  { id: 'tightCell', tier: 'Beginner', weight: 5, find: tightCell, label: 'a box here would turn a corner-like neighbor into a dot with just one way out: this cell is a dot' },
  { id: 'noEarlyClose', tier: 'Beginner', weight: 6, find: noEarlyClose, label: 'a segment would close the loop too early' },
  { id: 'sameSegmentExits', tier: 'Beginner', weight: 7, find: sameSegmentExits, label: 'two of a dot\'s three ways out lead to the ends of one path: it uses the third' },
  { id: 'closingCell', tier: 'Beginner', weight: 7, find: closingCell, label: 'a cell whose only two ways out are the ends of one path would close the loop early: it is a box' },
  { id: 'deadEndNeighbor', superseded: true, tier: 'Medium', weight: 10, find: deadEndNeighbor, label: 'a box here would strand a neighbor: this cell is a dot' },
  { id: 'cluePlacements', tier: 'Medium', weight: 12, find: cluePlacements, label: 'every way to place a clue\'s boxes includes (or leaves out) this cell' },
  { id: 'placementDeadEnd', tier: 'Medium', weight: 14, find: placementDeadEnd, label: 'every way to place a clue\'s boxes that leaves no neighbor stranded includes (or leaves out) this cell' },
  { id: 'shadeShortChain', superseded: true, tier: 'Medium', weight: 15, find: shadeShortChain, label: `a box here would force a couple of lines (at most ${SHORT_CHAIN} that matter) that give some cell three lines: this cell is a dot` },
  { id: 'boxStarvesClue', superseded: true, tier: 'Medium', weight: 16, find: boxStarvesClue, label: 'a box here would turn its neighbors into dots and leave a clue no room for its number of boxes: this cell is a dot' },
  { id: 'closingNeighbor', superseded: true, tier: 'Medium', weight: 20, find: closingNeighbor, label: 'a box here would turn a neighbor into a dot whose only two ways out are the ends of one path: this cell is a dot' },
  { id: 'rangeSame', tier: 'Medium', weight: 24, find: rangeSame, label: 'two clues point the same way: the cells between them hold the difference of their numbers' },
  { id: 'rangeFacingKnown', tier: 'Medium', weight: 28, find: rangeFacingKnown, label: 'two clues point at each other and one part of the line has a known number of boxes: that fixes the other two parts' },
  { id: 'boxStarvesClueByLines', superseded: true, tier: 'Medium', weight: 27, find: boxStarvesClueByLines, label: 'a box here would turn its neighbors into dots and force the lines of a neighbor left with two ways out, and that leaves a clue no room for its number: this cell is a dot' },
  { id: 'twoEndsJoin', tier: 'Medium', weight: 22, find: twoEndsJoin, label: 'a sealed-off area has just two open ends: they join each other, so their far ends cannot be joined' },
  { id: 'parityPocket', tier: 'Medium', weight: 28, costly: true, find: parityPocket, label: `a move here would cut off a small pocket (at most ${POCKET_AREA} cells) with an odd number of open ends` },
  { id: 'shadeFewLines', superseded: true, tier: 'Medium', weight: 25, costly: true, find: shadeFewLines, label: `a box here would force lines, at most ${FEW_LINES} of which lead to a cell with three lines or too few ways out: this cell is a dot` },
  { id: 'segmentShortChain', tier: 'Medium', weight: 26, costly: true, find: segmentShortChain, label: `a segment here (or its absence) would force at most ${SEGMENT_SHORT} lines that leave a cell with three lines or too few ways out` },
  { id: 'dotShortChain', superseded: true, tier: 'Medium', weight: 21, costly: true, find: dotShortChain, label: `a dot here would, within a few easy steps (at most ${DOT_SHORT}: a clue needing all its open cells, dots by boxes, dead ends, cells with two ways out), break something: this cell is a box` },
  { id: 'chokepoint', tier: 'Medium', weight: 23, costly: true, find: chokepoint, label: `a move here would leave one cell as the only way between two parts of the board that both hold loop cells (the smaller part at most ${CHOKE_AREA} cells): the loop could not get in and out` },
  { id: 'regionPairs', tier: 'Hard', weight: 45, find: regionPairs, label: 'two neighbouring numbered regions together: every way to place both numbers of boxes without touching includes (or leaves out) this cell' },
  { id: 'rangeFacing', tier: 'Hard', weight: 48, find: rangeFacing, label: 'two clues point at each other: how many boxes fit in each part of the line fixes how many it holds' },
  { id: 'colorBalance', tier: 'Hard', weight: 50, find: colorBalance, label: 'the loop alternates colours, so the boxes leave light and dark cells level: that fixes how many boxes each colour holds' },
  { id: 'crossingParity', tier: 'Hard', weight: 90, find: crossingParity, label: 'the loop crosses the border of a rectangle an even number of times' },
  { id: 'pairedEnds', tier: 'Hard', weight: 110, find: pairedEndsMany, label: 'however the open ends of a sealed-off area pair up, two lines end up as one: their far ends cannot be joined' },
  { id: 'chokepointArea', tier: 'Hard', weight: 62, costly: true, find: chokepointArea, label: 'a move here would leave one cell as the only way between two large parts of the board that both hold loop cells: the loop could not get in and out' },
  { id: 'shadeForcesLines', superseded: true, tier: 'Hard', weight: 70, find: shadeForcesLines, extra: extraShadeLines, label: 'a box here would force lines that leave a cell with three lines or too few ways out: this cell is a dot' },
  { id: 'boxStarvesClueByPlacements', tier: 'Hard', weight: 72, find: boxStarvesClueByPlacements, label: 'a box here would force lines that leave a clue without room to place its boxes (counting the cells that would be left with one way out): this cell is a dot' },
  { id: 'segmentStarvesClue', tier: 'Hard', weight: 74, costly: true, find: segmentStarvesClue, label: 'a segment here (or its absence) would force lines that leave a clue without room to place its boxes' },
  { id: 'shadeClosesLoop', superseded: true, tier: 'Hard', weight: 75, find: shadeClosesLoop, label: 'a box here would force lines that close the loop early: this cell is a dot' },
  { id: 'dotForcesLines', superseded: true, tier: 'Hard', weight: 78, extra: extraDotSteps, costly: true, find: dotForcesLines, label: 'a dot here would, by easy steps (a clue needing all its open cells, dots by boxes, dead ends, cells with two ways out), break something: this cell is a box' },
  { id: 'segmentForcesLines', tier: 'Hard', weight: 80, find: segmentForcesLines, extra: extraSegmentLines, label: 'a segment here (or its absence) would force lines that leave a cell with three lines or too few ways out' },
  { id: 'segmentClosesLoop', tier: 'Hard', weight: 85, find: segmentClosesLoop, label: 'a segment here (or its absence) would force lines that close the loop early' },
  { id: 'parityForces', tier: 'Hard', weight: 95, find: parityForces, extra: extraParity, label: 'a move here would cut off a region with an odd number of open ends' },
  { id: 'tryCell', tier: 'Hard', weight: 140, lookahead: true, find: lookahead('cell'), extra: extraTrial, label: 'trying a cell one way leads to a contradiction' },
  { id: 'tryEdge', tier: 'Hard', weight: 160, lookahead: true, find: lookahead('edge'), extra: extraTrial, label: 'trying a segment one way leads to a contradiction' },
  { id: 'uniqueRoute', tier: 'Hard', weight: 125, assumesUnique: true, find: uniqueRoute, label: 'a way of joining the open ends here could be drawn two ways, which would give two solutions: so it is not the way' },
  // The cell-hypothesis rules above flagged `superseded` (a box here would..., a dot here would...) are what the generator's solvability check and closure()
  // still use (they are sound and fast). The human rating and Hint use ONE rule instead: imagine a box or a dot in a cell, follow the easy rules until
  // something breaks, and price the pruned chain the same for both (js/imagine.js). Its price is the step's weight (so it varies), and the tier says
  // how long the chain was: `imagine` up to MEDIUM_MAX, `imagineLong` above. These two sit after the lookahead rules so that no prefix of the table includes them.
  { id: 'imagine', tier: 'Medium', weight: MEDIUM_MAX, virtual: true, costly: true, find: imagineFind, label: 'imagine a box (or a dot) here and follow the easy rules: within a few steps something breaks, so this cell is a dot (or a box)' },
  { id: 'imagineLong', tier: 'Hard', weight: 64, virtual: true, costly: true, find: imagineFind, label: 'imagine a box (or a dot) here and follow the easy rules through a long chain of lines: something breaks, so this cell is a dot (or a box)' },
];

// The order a person (the rating, the hints) tries the rules in: bookkeeping first, then cheapest first (ties: table order).
// Rules flagged assumesUnique are valid only if the puzzle has exactly one solution. They sit after the lookahead rules in the table
// so that everything that takes "solved by the rules" as proof of uniqueness (solvedByRules, closure, the generator) never uses them.
export const HUMAN_ORDER = RULES.map((r, i) => [r, i]).filter(([r]) => !r.free && !r.superseded && !r.virtual).sort((p, q) => p[0].weight - q[0].weight || p[1] - q[1]).map(([r]) => r);
const FIRST_LOOKAHEAD = RULES.findIndex((r) => r.lookahead);
export const RULE_IDS = RULES.map((r) => r.id);
export const tierOfRule = (id) => (id === 'unsolved' ? 'Expert' : RULES.find((r) => r.id === id).tier);
export const ruleLabel = (id) => (id === 'unsolved' ? 'none of the current rules finishes it' : RULES.find((r) => r.id === id).label);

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

// ---- the imagined box or dot (js/imagine.js)
setFullContradiction(contradiction);
const IMAGINE_AFTER = 12;      // the rules priced up to this are tried before imagining anything (they are all cheap to see)
/** The firing for the cheapest imagined chain found by bestImagine: a box imagined means the cell is a dot, a dot imagined means it is a box. */
const imagineFiring = (f) => ({
  sets: [setCell(f.cell, f.pol === SHADED ? LOOP : SHADED)],
  info: { cell: f.cell, hyp: f.pol === SHADED ? 'box' : 'dot', cost: f.cost, area: f.area, nE: f.pr.nE, nB: f.pr.nB, nD: f.pr.nD, facts: f.pr.facts.map(({ k, i, v, rule }) => ({ k, i, v, rule })), forbid: f.pr.forbid },
});
const imagineStep = (f) => {
  const tier = f.cost <= MEDIUM_MAX ? 'Medium' : 'Hard';
  return { rule: tier === 'Medium' ? 'imagine' : 'imagineLong', tier, weight: f.cost, firings: [imagineFiring(f)] };
};
/** The `find` of the two imagine rules: the cheapest chain, as a firing (or none). Needs a position the easy rules have nothing more to do in. */
function imagineFind(P, st) {
  const f = bestImagine(P, st);
  return f ? [imagineFiring(f)] : [];
}

/**
 * The easiest rule that has a deduction in `st`, with every firing of it: { rule, tier, weight, firings: [{sets, info}] },
 * or null if the rules are stuck. Bookkeeping is applied to `st` first (silently), so `st` is the position the rules saw.
 * The imagined box or dot (imagine / imagineLong) takes part by its price: once the rules priced up to IMAGINE_AFTER have found nothing,
 * the cheapest imagined chain is searched, and it is the step unless a rule priced at most as much (extra included) has a deduction.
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
  const noImagine = !!without && (without.includes('imagine') || without.includes('imagineLong'));
  let found;                                                       // undefined: not searched yet; null: nothing found
  const imagined = () => { if (found === undefined) found = noImagine ? null : bestImagine(P, st); return found; };
  // cheapest first; the rules that assume a unique solution come in at their price, trial and error last
  for (const rule of HUMAN_ORDER) {
    if (without && without.includes(rule.id)) continue;         // (tests and tools: rate as if a rule did not exist)
    if (rule.weight > IMAGINE_AFTER) { const f = imagined(); if (f && rule.weight > f.cost) return imagineStep(f); }
    const firings = rule.find(P, st, { upto: FIRST_LOOKAHEAD });
    if (firings.length) {
      if (rule.weight > IMAGINE_AFTER) {
        const f = imagined();
        if (f && f.cost < rule.weight + (rule.extra ? rule.extra(P, st, firings[0]) : 0)) return imagineStep(f);
      }
      return { rule: rule.id, tier: rule.tier, weight: rule.weight, firings };
    }
  }
  const f = imagined();
  return f ? imagineStep(f) : null;
}

/** The easiest deduction available in `st`, or null: { rule, tier, weight, sets, info }. */
export function nextStep(P, st, bookkeeping = null, without = null) {
  const r = nextSteps(P, st, bookkeeping, without);
  if (!r) return null;
  const rule = RULES[RULE_IDS.indexOf(r.rule)], f = r.firings[0];
  const extra = rule.extra ? rule.extra(P, st, f) : 0;                // the long cases cost more (see the extra* functions)
  return { rule: r.rule, tier: r.tier, weight: r.weight, extra, sets: f.sets, info: f.info };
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
 * Solve like a human. Returns { solved, rules (hardest rule id or 'unsolved'), tier, score, steps, counts, state }. `without`: rule ids to leave out.
 * `steps` lists every counted step { rule, tier, weight, sets, info }; `counts` maps rule id -> times used.
 */
export function rate(P, { without = null } = {}) {
  const st = initialState(P);
  const steps = [];
  const counts = {};
  for (let guard = 0; guard < 2000; guard++) {
    if (!contradiction(P, st) && isComplete(P, st)) break;
    const bk = {};
    const step = nextStep(P, st, bk, without);
    for (const id of Object.keys(bk)) {          // bookkeeping that had something to do costs its price, once per step
      const rule = RULES.find((q) => q.id === id);
      steps.push({ rule: id, tier: rule.tier, weight: rule.weight, sets: [], info: { bookkeeping: true } });
      counts[id] = (counts[id] || 0) + 1;
    }
    if (!step) break;
    if (!applySets(st, step.sets)) break;
    steps.push(step);
    counts[step.rule] = (counts[step.rule] || 0) + 1;
  }
  // run the bookkeeping one last time so the final state is tidy
  nextStep(P, st);
  const shaded = Uint8Array.from(st.cell, (v) => (v === SHADED ? 1 : 0));
  const edges = Int8Array.from(st.e, (v) => (v === E_ON ? 1 : 0));
  const solved = isComplete(P, st) && checkSolved(P, shaded, edges);
  let hardest = 'unsolved';
  if (solved) {
    const rank = (id) => RULES[RULE_IDS.indexOf(id)].weight * 1000 + RULE_IDS.indexOf(id);   // the heaviest rule used (ties: later in the table)
    hardest = steps.length ? steps.reduce((best, s) => (rank(s.rule) > rank(best) ? s.rule : best), steps[0].rule) : 'clueDone';
  }
  let unknown = 0;
  for (let i = 0; i < P.N; i++) if (st.cell[i] === UNKNOWN) unknown++;
  const score = steps.reduce((a, s) => a + s.weight + (s.extra || 0), 0) + (solved ? 0 : unknown * UNDETERMINED_WEIGHT);
  return { solved, rules: hardest, tier: tierOfRule(hardest), score, steps, counts, state: st };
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
export const BEGINNER_UPTO = RULES.findIndex((r) => r.tier === 'Medium');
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

/**
 * Like solvedByRules, but also with the rules that assume a unique solution: what a person solving a (unique) puzzle may use short of
 * trial and error. NOT a proof of uniqueness. Used to decide where a person is stuck. Returns { solved, state, steps }.
 */
export function solvedByHumanRules(P) {
  const st = initialState(P);
  const order = [...RULES.slice(0, FIRST_LOOKAHEAD), ...RULES.filter((r) => r.assumesUnique)];
  let steps = 0;
  for (let guard = 0; guard < 5000; guard++) {
    if (contradiction(P, st)) return { solved: false, state: st, steps };
    let fired = false;
    for (const rule of order) {
      const fs = rule.find(P, st, { upto: FIRST_LOOKAHEAD });
      if (!fs.length) continue;
      for (const f of fs) if (!applySets(st, f.sets)) return { solved: false, state: st, steps };
      steps++; fired = true;
      break;
    }
    if (!fired) break;
  }
  return { solved: isComplete(P, st), state: st, steps };
}

export { FIRST_LOOKAHEAD };
