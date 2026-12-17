// Turns a step of the human-style solver (see rating.js) into something the Hint button can show:
// a sentence, the cells to look at (each with a role, so the board can color them differently) and the marks the step makes.
import { SHADED, LOOP, CLUE, E_ON, E_OFF, E_UNKNOWN, edgeCells, cellName, colName, cloneState } from './logic.js';
import { ruleLabel, followLines, boxProof, hypothesisProof, roomGroups, contradiction, oddOpenEnds, oddOpenGroup, chokepointCheck, balanceDetail } from './rating.js';
import { replayImagine, groupImagineFacts, isFoldedAtomicUnit0 } from './imagine.js';

const ARROWS = ['↑', '→', '↓', '←', '↗', '↘', '↙', '↖'];
const clueName = (P, k) => (P.clues[k].region
  ? `region numbered ${P.clues[k].n} (at ${cellName(P, P.clues[k].r * P.cols + P.clues[k].c)})`            // regional puzzles: the number counts its region
  : P.clues[k].koburin
    ? `${P.clues[k].n} clue at ${cellName(P, P.clues[k].r * P.cols + P.clues[k].c)}`
    : `${P.clues[k].n}${ARROWS[P.clues[k].d]} clue at ${cellName(P, P.clues[k].r * P.cols + P.clues[k].c)}`);
const clueScope = (cl) => (cl.region ? 'its region' : cl.koburin ? 'the cells around it' : 'its line');
const clueCell = (P, k) => P.clues[k].r * P.cols + P.clues[k].c;
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
export const andList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0]);
export const orList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}` : xs[0]);

/**
 * Shared prose formatter for the 10 rules that run identically on square and hex boards:
 *   regionTight, regionPlacements, koburinDiff, dominoBlocks, regionBlocks, dominoExit, regionExit,
 *   regionLoopExit, chokepoint / chokepointArea, parityPocket / parityForces.
 */
export function formatSharedRule(rule, p) {
  const { N, settled, who, koburin } = p;
  switch (rule) {
    case 'regionTight':
      return `The ${who} needs ${plural(p.need, 'more box', 'more boxes')} and there is only one way to fit them without touching, so ${settled}.`;
    case 'regionPlacements':
      return `In every way to place the boxes of the ${who} without touching, ${settled}.`;
    case 'koburinDiff': {
      const { hiName, loName, boxes, dots, diff } = p;
      if (!boxes.length) return `Every open cell of the ${hiName} is also counted by the ${loName}, and both need the same number of remaining boxes — so ${settled}.`;
      if (!dots.length) return `The ${hiName} needs ${plural(diff, 'more box', 'more boxes')} than the ${loName}, and has only ${plural(boxes.length, 'open cell')} outside the ${loName}'s neighborhood — so ${settled}.`;
      return `Comparing the ${hiName} and the ${loName}: the ${hiName} needs ${plural(diff, 'more box', 'more boxes')} than the ${loName}, which only fits if ${settled}.`;
    }
    case 'dominoBlocks': {
      const where = koburin ? `Around the ${who}` : 'In the highlighted region';
      return `${where}, either ${orList(p.touch.map(N))} is a box. Both touch ${N(p.cell)}, so ${N(p.cell)} is a dot.`;
    }
    case 'regionBlocks':
      return `Every way to place the ${p.need === 1 ? 'box' : 'boxes'} of the ${who} puts a box next to ${N(p.cell)} (at ${orList(p.touch.map(N))}), so ${N(p.cell)} is a dot.`;
    case 'dominoExit': {
      const nb = N(p.forcedNb[0]), where = koburin ? `Around the ${who}` : 'In the highlighted region';
      return p.rem.length < 2
        ? `${where}, either ${N(p.cell)} or ${nb} is a box. If ${nb} is, ${N(p.cell)} has ${p.rem.length === 0 ? 'no way out' : 'only one exit'} — so ${N(p.cell)} is a box.`
        : `${where}, either ${N(p.cell)} or ${nb} is a box. If ${nb} is, ${N(p.cell)} must use ${N(p.rem[0])} and ${N(p.rem[1])} — either way, ${settled}.`;
    }
    case 'regionExit': {
      const nb = andList(p.forcedNb.map(N)), where = koburin ? `Around the ${who}` : `In the ${who}`;
      return p.rem.length < 2
        ? `${where}, if ${N(p.cell)} were a dot then ${nb} would have to be ${p.forcedNb.length === 1 ? 'a box' : 'boxes'}, leaving ${N(p.cell)} with ${p.rem.length === 0 ? 'no way out' : 'just one way out'}. So ${N(p.cell)} is a box.`
        : `${where}, either ${N(p.cell)} is a box or ${nb} ${p.forcedNb.length === 1 ? 'is a box' : 'are boxes'} (leaving ${N(p.cell)} only ${N(p.rem[0])} and ${N(p.rem[1])} as ways out): either way, ${settled}.`;
    }
    case 'regionLoopExit': {
      const outText = p.outR.length === 1 ? `the line to ${N(p.outR[0])}` : `the lines to ${andList(p.outR.map(N))}`;
      const where = koburin ? `Around the ${who}` : `In the ${who}`;
      return p.inR.length === 2 && p.maxInR === 1
        ? `${where}, at least one of ${N(p.inR[0])} and ${N(p.inR[1])} is a box, so ${N(p.cell)} can use at most one of them. That leaves ${N(p.cell)} needing ${outText}.`
        : `Every way to place the boxes of the ${who} blocks at least ${p.inR.length - p.maxInR} of ${N(p.cell)}'s ways out (${andList(p.inR.map(N))}), so ${N(p.cell)} must use ${outText}.`;
    }
    case 'chokepoint':
    case 'chokepointArea': {
      const { cell, edgeText, assumed, cut, part, samePath, trapEnds } = p;
      const subj = cell !== undefined ? `A box at ${N(cell)}` : assumed === 'off' ? `Without a line between ${edgeText}` : `A line between ${edgeText}`;
      const area = rule === 'chokepoint' ? `the marked area (${plural(part.length, 'cell')})` : `a large area (${plural(part.length, 'cell')}, marked)`;
      const result = cell !== undefined ? `So ${N(cell)} must be a dot.` : assumed === 'off' ? `So the loop must run between ${edgeText}.` : `So there is no line between ${edgeText}.`;
      if (cut >= 0 && samePath === 'cutEnd' && trapEnds?.length) {
        return assumed === 'off'
          ? `${subj}, open end ${N(trapEnds[0])} would be trapped behind ${N(cut)} — the other end of its own path — forcing a mini-loop. ${result}`
          : `${subj} traps open end ${N(trapEnds[0])} behind ${N(cut)} — the other end of its own path — forcing a mini-loop. ${result}`;
      }
      if (cut >= 0 && samePath === 'bothInPart' && trapEnds?.length >= 2) {
        return assumed === 'off'
          ? `${subj}, both ends of a path (${N(trapEnds[0])} and ${N(trapEnds[1])}) would be trapped behind ${N(cut)}, forcing a mini-loop. ${result}`
          : `${subj} traps both ends of a path (${N(trapEnds[0])} and ${N(trapEnds[1])}) behind ${N(cut)}, forcing a mini-loop. ${result}`;
      }
      const prefix = cell !== undefined ? `With a box at ${N(cell)}, ` : `${subj}, `;
      return cut >= 0
        ? `${prefix}${area} only touches the rest of the board at ${N(cut)} — not enough exits for a single loop to enter and leave. ${result}`
        : `${prefix}${area} would be cut off from the rest of the board, yet it holds loop cells. ${result}`;
    }
    case 'parityPocket':
    case 'parityForces': {
      const { cell, edgeText, assumed, ends, area } = p;
      const odd = `${plural(ends.length, 'open end')} (purple), which can't be paired up`;
      const pocket = rule === 'parityPocket' ? `a small pocket (${plural(area, 'cell')}, tinted)` : 'an area';
      if (cell !== undefined) return `A box at ${N(cell)} would cut off ${pocket} with ${odd}. So ${N(cell)} must be a dot.`;
      return assumed === 'off'
        ? `Without a line between ${edgeText}, ${rule === 'parityPocket' && p.pocketEdge ? pocket : 'an area'} would be cut off with ${odd}. So the loop must run between ${edgeText}.`
        : `A line between ${edgeText} would cut off an area with ${odd}. So there is no line between ${edgeText}.`;
    }
    default: return '';
  }
}
/** What a clue's line still has room for, when that is less than it needs. */
const onlyRoomFor = (room) => `${room ? `only ${room}` : 'none'} would fit in what is left of its line`;
const NAMED_CELLS = 4;        // up to this many cells are named in a sentence; more are called "the marked cells"

/** Roles a highlighted cell can have (the board gives each its own color or texture, see style.css). */
export const ROLES = {
  clue: 'the clue',
  range: 'the cells it counts',
  focus: 'the cell being decided',
  problem: 'where it goes wrong',
  path: 'the ends of a path',
};
/** The roles the hint panel's key explains: the others are named by the sentence itself (the clue, the line it counts, the cell it is about). */
export const KEYED_ROLES = ['problem', 'path'];

/** What the hint panel calls a rule (the ids are for us). */
const RULE_NAMES = {
  shadedNeighbor: 'Boxes never touch', clueDone: 'Clue has all its boxes', clueFull: 'Clue needs every open cell', clueTight: 'Clue fits exactly', regionTight: 'Region fits exactly',
  rangeSameOne: 'Two clues, one way', rangeSame: 'Two clues, one way', rangeFacingKnown: 'Two clues facing', rangeFacing: 'Two clues facing',
  deadEnd: 'Dead end', forcedExits: 'Only two ways out', tightCell: 'A box would strand a neighbour', noEarlyClose: 'No early close',
  sameSegmentExits: 'Ends of one path', closingCell: 'Ends of one path', closingNeighbor: 'Would close a mini-loop', cornerPinch: 'Corner pinch', cluePlacements: 'Placing a clue\'s boxes', placementDeadEnd: 'Placing a clue\'s boxes',
  dominoBlocks: 'Pair forces a dot', dominoExit: 'Pair limits ways out', koburinDiff: 'Two overlapping clues',
  regionBlocks: 'Region forces a dot', regionExit: 'Region limits ways out', regionLoopExit: 'Region forces a line', regionPairs: 'Two regions together',
  twoEndsJoin: 'Open ends of an area', pairedEnds: 'Open ends of an area', parityPocket: 'Odd open ends', parityForces: 'Odd open ends', crossingParity: 'Crossing a border',
  colorBalance: 'Chessboard colors', regionBalance: 'Regional color balance', chokepoint: 'Only one way in', chokepointArea: 'Only one way in',
  segmentForcesLines: 'A line would force lines', segmentClosesLoop: 'A line would close the loop', segmentStarvesClue: 'A line would starve a clue',
  boxStarvesClueByPlacements: 'A box would starve a clue', imagine: 'Imagine a move', imagineLong: 'Imagine a move (long)', imagineDeep: 'Imagine a move (very long)', tryCell: 'Trial and error', tryEdge: 'Trial and error', uniqueRoute: 'Only one solution',
  'arrow-done': 'Clue has all its boxes', 'arrow-full': 'Clue needs every open cell', 'next-to-box': 'Boxes never touch', 'no-room': 'Dead end', 'two-exits': 'Only two ways out', forced: 'Forced together',
  'region-tight': 'Region fits exactly', 'domino-blocks': 'Pair forces a dot', 'domino-exit': 'Pair limits ways out', 'koburin-diff': 'Two overlapping clues',
  'region-placements': 'Placing a region\'s boxes', 'region-blocks': 'Region forces a dot', 'region-exit': 'Region limits ways out', 'region-loop-exit': 'Region forces a line',
  'parity-pocket': 'Odd open ends',
};
export const ruleName = (id) => RULE_NAMES[id] || id;

/** Neutral stage-1 titles that never leak polarity (box vs dot) or move type (draw vs cross out). */
const NUDGE_RULE_NAMES = {
  tightCell: 'Check a neighbor',
  cornerPinch: 'Check a corner',
  closingNeighbor: 'Ends of one path',
  dominoBlocks: 'Check a pair',
  regionBlocks: 'Placing a region\'s boxes',
  regionLoopExit: 'Region limits ways out',
  boxStarvesClueByPlacements: 'Lookahead on a clue',
  segmentForcesLines: 'Line lookahead',
  segmentClosesLoop: 'Line lookahead',
  segmentStarvesClue: 'Line lookahead',
  'domino-blocks': 'Check a pair',
  'region-blocks': 'Placing a region\'s boxes',
  'region-loop-exit': 'Region limits ways out',
};
export const nudgeRuleName = (id) => NUDGE_RULE_NAMES[id] || ruleName(id);

/** The cells a loop cell could still connect to, ignoring `ignore` (treated as shaded). Needs the solver position `st`. */
function waysOut(P, st, i, ignore = -1) {
  const out = [];
  for (let d = 0; d < 4; d++) {
    const x = P.ed[i * 4 + d];
    if (x < 0) continue;
    const j = P.nb[i * 4 + d];
    if (j === ignore || st.e[x] === E_OFF || st.cell[j] === SHADED) continue;
    out.push(j);
  }
  return out;
}

/** What went wrong at `bad` once the forced lines of position `s2` are in: "give E8 three lines" / "leave E8 with just one way out". */
function failureAt(P, s2, bad) {
  if (s2.closedEarly) return 'close the loop early';
  let lines = 0, ways = 0;
  for (let d = 0; d < 4; d++) {
    const x = P.ed[bad * 4 + d]; if (x < 0) continue;
    if (s2.e[x] === E_ON) lines++;
    const j = P.nb[bad * 4 + d];
    if (s2.e[x] !== E_OFF && s2.cell[j] !== SHADED) ways++;
  }
  if (lines > 2) return `give ${cellName(P, bad)} three lines`;
  return `leave ${cellName(P, bad)} with ${ways === 0 ? 'no way out' : 'just one way out'}`;
}

/** What is wrong in a position the solver found contradictory (for the dot rules' hint): { text, cells }. */
function brokenAt(P, s) {
  for (let i = 0; i < P.N; i++) {
    if (s.cell[i] === SHADED) for (let d = 0; d < 4; d++) { const j = P.nb[i * 4 + d]; if (j >= 0 && s.cell[j] === SHADED) return { text: `boxes at ${cellName(P, i)} and ${cellName(P, j)} would touch`, cells: [i, j] }; }
  }
  for (let k = 0; k < P.clues.length; k++) {
    if (P.clues[k].n < 0) continue;
    let sh = 0, open = 0;
    for (const i of P.rays[k]) { if (s.cell[i] === SHADED) sh++; else if (s.cell[i] === 0) open++; }
    if (sh > P.hi[k]) return { text: `the ${clueName(P, k)} would have too many boxes`, cells: [clueCell(P, k)] };
    if (sh + open < P.lo[k]) return { text: `the ${clueName(P, k)} could no longer reach ${P.lo[k]}`, cells: [clueCell(P, k)] };
  }
  for (let i = 0; i < P.N; i++) {
    if (s.cell[i] === CLUE || s.cell[i] === SHADED) continue;
    const lines = linesAt(P, s, i);
    if (lines > 2) return { text: `${cellName(P, i)} would have three lines`, cells: [i] };
    if (s.cell[i] === LOOP || lines > 0) {
      let ways = 0;
      for (let d = 0; d < 4; d++) { const x = P.ed[i * 4 + d]; if (x < 0) continue; const j = P.nb[i * 4 + d]; if (s.e[x] === E_OFF || s.cell[j] === SHADED) continue; if (s.e[x] !== E_ON && linesAt(P, s, j) >= 2) continue; ways++; }
      if (ways < 2) return { text: `${cellName(P, i)} would be left with ${ways === 0 ? 'no way out' : 'just one way out'}`, cells: [i] };
    }
  }
  const ends = oddOpenEnds(P, s);
  if (ends) return { text: `an area would be cut off with ${plural(ends.length, 'open end')} (purple), which can't be paired up`, cells: [], ends };
  return { text: contradiction(P, s) ? 'the loop would close early' : 'something would break', cells: [] };
}

/** Lines at cell `i` in a position. */
function linesAt(P, s, i) {
  let n = 0;
  for (let d = 0; d < 4; d++) { const x = P.ed[i * 4 + d]; if (x >= 0 && s.e[x] === E_ON) n++; }
  return n;
}

/**
 * The neighbours of `bad` that the forced lines of `s2` filled up (two lines, from one or fewer in `st`): `bad` cannot join them, which is
 * what leaves it short of ways out. Empty when `bad` has three lines or the loop closed.
 */
function filledNeighbours(P, st, s2, bad) {
  if (s2.closedEarly || linesAt(P, s2, bad) > 2) return [];
  const out = [];
  for (let d = 0; d < 4; d++) {
    const x = P.ed[bad * 4 + d]; if (x < 0) continue;
    const j = P.nb[bad * 4 + d];
    if (s2.e[x] === E_ON || s2.cell[j] === SHADED || st.e[x] === E_OFF) continue;
    if (linesAt(P, s2, j) >= 2 && linesAt(P, st, j) < 2) out.push(j);
  }
  return out;
}

/** How a box at info.cell ends in a contradiction: "that give E8 three lines" / "that leave E8 with just one way out" (needs `st`). */
function strandedResult(P, st, info, closes = false) {
  if (!st) return closes ? 'that close the loop early' : `that give ${cellName(P, info.stranded)} three lines or too few ways out`;
  const s2 = cloneState(st); s2.cell[info.cell] = SHADED;
  return `that ${failureAt(P, s2, followLines(P, s2))}`;
}

/** Whether the lines a box at `cell` forces close the loop early (as opposed to leaving a cell with three lines or too few ways out). */
function cloneStateClosed(P, st, cell) {
  const s2 = cloneState(st); s2.cell[cell] = SHADED;
  followLines(P, s2);
  return !!s2.closedEarly;
}

/** The segments a box at `cell` would force (their edge indexes), by following the lines from position `st`. */
function forcedLines(P, st, cell) {
  const s2 = cloneState(st); s2.cell[cell] = SHADED;
  followLines(P, s2);
  const out = [];
  for (let x = 0; x < P.numEdges; x++) if (s2.e[x] === E_ON && st.e[x] !== E_ON) out.push(x);
  return out;
}

/** The same for a segment assumed off or on. */
function segmentResult(P, st, info, closes = false) {
  if (!st) return closes ? 'close the loop early' : `give ${cellName(P, info.stranded)} three lines or too few ways out`;
  const s2 = cloneState(st); s2.e[info.edge] = info.assumed === 'off' ? E_OFF : E_ON;
  return failureAt(P, s2, followLines(P, s2));
}

/**
 * Returns { rule, tier, weight, label, text, roles: {role: [cells]}, sourceCells, targets: { shaded, loop, segOn, segOff } }.
 * `st` is the solver position the step was found in (optional; lets some explanations show ways out).
 */
export function explainStep(P, step, st = null) {
  const { rule, info } = step;
  const roles = {};
  const role = (r, ...cells) => { roles[r] = [...new Set([...(roles[r] || []), ...cells.flat().filter((c) => c !== undefined && c >= 0)])]; };
  let text = '', chain = [], imagined = { shaded: [], loop: [] };       // imagined: what an imagined move would turn into boxes and dots (drawn as a what-if)

  const N = (i) => cellName(P, i);
  // what the step settles, as a clause: "F8 is a box and F5 is a dot" (every text ends in it, so the player is told what to mark)
  const settled = () => {
    const bx = [], dt = [];
    for (const [kind, idx, v] of step.sets) if (kind === 'c') (v === SHADED ? bx : dt).push(idx);
    const part = (xs, one, many) => (xs.length ? `${andList(xs.map(N))} ${xs.length === 1 ? one : many}` : '');
    return [part(bx, 'is a box', 'are boxes'), part(dt, 'is a dot', 'are dots')].filter(Boolean).join(' and ');
  };
  const edgeName = (edge) => { const [a, b] = edgeCells(P, edge); return `${N(a)} and ${N(b)}`; };
  switch (rule) {
    case 'clueDone': {
      const k = info.clue; role('clue', clueCell(P, k)); role('range', P.rays[k]);
      const scope = clueScope(P.clues[k]);
      text = P.clues[k].n === 0
        ? `The ${clueName(P, k)} needs no boxes: ${P.clues[k].koburin ? 'all the cells around it get' : `its whole ${P.clues[k].region ? 'region' : 'line'} gets`} dots.`
        : `The ${clueName(P, k)} has all ${plural(P.clues[k].n, 'box', 'boxes')}: the rest of ${scope} ${P.clues[k].koburin ? 'get' : 'gets'} dots.`;
      break;
    }
    case 'clueFull': {
      const k = info.clue; role('clue', clueCell(P, k)); role('range', P.rays[k]);
      text = `The ${clueName(P, k)} needs ${plural(info.cells.length, 'more box', 'more boxes')} and has ${info.cells.length === 1 ? 'one open cell' : `${info.cells.length} open cells`} left: ${info.cells.length === 1 ? 'it is a box' : 'all are boxes'}.`;
      break;
    }
    case 'shadedNeighbor':
      role('focus', info.cell);
      text = `Boxes never touch: the cells around the box at ${N(info.cell)} get dots.`;
      break;
    case 'deadEnd':
      role('focus', info.cell);
      text = `${N(info.cell)} has fewer than two ways out, so it can't be on the loop: it's a box.`;
      break;
    case 'forcedExits': {
      role('focus', info.cell);
      text = info.on >= 1
        ? `${N(info.cell)} has a line and one way left to go: the line continues there.`
        : `${N(info.cell)} has only two ways out: it uses both.`;
      break;
    }
    case 'tightCell':
      role('focus', info.cell); role('problem', info.neighbor);
      text = `A box at ${N(info.cell)} would leave ${N(info.neighbor)} with just one way out, so ${N(info.cell)} is a dot.`;
      break;
    case 'deadEndNeighbor':
      role('focus', info.cell); role('problem', info.neighbor);
      const left = st ? waysOut(P, st, info.neighbor, info.cell).length : -1;
      text = `A box at ${N(info.cell)} would leave ${N(info.neighbor)} with ${left === 0 ? 'no way out' : left === 1 ? 'just one way out' : 'fewer than two ways out'}.`;
      break;
    case 'boxStarvesClue':
    case 'boxStarvesClueByLines': {
      const k = info.clue; role('focus', info.cell); role('clue', clueCell(P, k)); role('range', P.rays[k]); role('problem', info.dots);
      const list = andList(info.dots.map(N));
      if (info.chain) {
        // framed like the lines a box forces elsewhere: the box forces segments (dashed), and those leave the clue with no room
        const segs = new Set();
        if (st) for (const j of info.through) for (let e = 0; e < 4; e++) {
          const x = P.ed[j * 4 + e], m = P.nb[j * 4 + e];
          if (x >= 0 && info.chain.includes(m) && st.e[x] === E_UNKNOWN) segs.add(x);       // the new segments that lead to the dots in the clue's line
        }
        chain = [...segs].sort((a, b) => a - b);
        text = `A box at ${N(info.cell)} would force ${chain.length ? 'the dotted lines' : 'lines'}, which violates the ${clueName(P, k)}.`;
        break;
      }
      text = `A box at ${N(info.cell)} would put ${info.dots.length === 1 ? 'a dot' : 'dots'} on ${list}, which violates the ${clueName(P, k)}.`;
      break;
    }
    case 'boxStarvesClueByPlacements': {
      const k = info.clue; role('focus', info.cell); role('clue', clueCell(P, k)); role('range', P.rays[k]);
      const more = plural(info.need, 'more box', 'more boxes'), verdict = `So ${N(info.cell)} is a dot.`;
      if (!st) { text = `A box at ${N(info.cell)} would force lines. Then the ${clueName(P, k)} would still need ${more}, but ${onlyRoomFor(info.room)}. ${verdict}`; break; }
      const s2 = cloneState(st); s2.cell[info.cell] = SHADED; followLines(P, s2);
      chain = []; for (let x = 0; x < P.numEdges; x++) if (s2.e[x] === E_ON && st.e[x] !== E_ON) chain.push(x);
      role('problem', ...P.rays[k].filter((j) => st.cell[j] === 0 && s2.cell[j] === LOOP));          // the cells of the line the box takes away
      const groups = roomGroups(P, s2, k);
      const forced = chain.length ? 'the dotted lines' : 'lines';
      const lead = `A box at ${N(info.cell)} would force ${forced}. Then the ${clueName(P, k)} would still need ${more}, but`;
      if (groups.length === info.room) {
        if (!groups.length) text = `${lead} no open cell is left on its line. ${verdict}`;
        else if (groups.every((g) => g.length === 1)) text = `${lead} only ${andList(groups.map((g) => N(g[0])))} ${groups.length === 1 ? 'is' : 'are'} left open on its line. ${verdict}`;
        else text = `${lead} its open cells make ${groups.length === 1 ? 'just one group' : `only ${groups.length} groups`}, ${andList(groups.map((g) => `{${g.map(N).join(', ')}}`))}, and two boxes in one group would touch or strand the cell between them. ${verdict}`;
      } else text = `${lead} ${onlyRoomFor(info.room)}. ${verdict}`;
      break;
    }
    case 'cornerPinch':
      role('focus', info.cell); role('problem', info.corner); role('range', info.a, info.b);
      chain = info.edges || [];
      text = `If ${N(info.cell)} were a box, both ${N(info.a)} and ${N(info.b)} would be dots with only two ways out, forcing both to connect to ${N(info.corner)} (dotted) — which already has a line, giving ${N(info.corner)} three lines. So ${N(info.cell)} must be a dot.`;
      break;
    case 'closingNeighbor':
      role('focus', info.cell); role('problem', info.neighbor); role('path', info.a, info.b);
      text = `A box at ${N(info.cell)} would leave ${N(info.neighbor)} with only two ways out, ${N(info.a)} and ${N(info.b)}, the ends of one path: using both would close the loop early. So ${N(info.cell)} must be a dot.`;
      break;
    case 'pairedEnds':
    case 'twoEndsJoin': {
      const [u, v] = info.pair, [fu, fv] = info.far;
      role('range', info.cells); role('focus', ...info.ends); role('path', fu, fv);
      const lead = info.k === 2
        ? `${N(u)} and ${N(v)} are the only open ends in their sealed-off area, so they must join each other, which makes ${N(fu)} and ${N(fv)} the two ends of one path.`
        : `However the ${info.k} open ends of this sealed-off area pair up, ${N(fu)} and ${N(fv)} end up as the two ends of one line.`;
      if (info.kind === 'box') {
        role('focus', info.cell);
        text = `${lead} ${N(info.cell)} has only those two ways out, and using both would close the loop early.`;
      } else if (info.kind === 'third') {
        role('focus', info.cell);
        text = `${lead} ${N(info.cell)} has three ways out; using both of those would close the loop early, so it uses ${N(info.third)}.`;
      } else if (info.kind === 'dot') {
        role('focus', info.cell); role('problem', info.neighbor);
        text = `${lead} A box at ${N(info.cell)} would leave ${N(info.neighbor)} with only those two ways out, closing the loop early.`;
      } else {
        text = `${lead} A line between them would close the loop early.`;
      }
      break;
    }
    case 'sameSegmentExits':
      role('focus', info.cell); role('path', info.a, info.b);
      text = `${N(info.cell)} has three ways out; ${N(info.a)} and ${N(info.b)} lead to the two ends of one path. Using both would close the loop early, so it uses ${N(info.third)}.`;
      break;
    case 'closingCell':
      role('focus', info.cell); role('path', info.a, info.b);
      text = `${N(info.cell)} has only two ways out, ${N(info.a)} and ${N(info.b)}, and both lead to the two ends of one path. Using both would close the loop early, so ${N(info.cell)} is a box.`;
      break;
    case 'noEarlyClose': {
      const [a, b] = edgeCells(P, info.edge); role('path', a, b);
      text = `${N(a)} and ${N(b)} are the two ends of one path. A line between them would close the loop early, so there is none.`;
      break;
    }
    case 'colorBalance':
    case 'regionBalance': {
      const boxes = (a) => (a[0] === a[1] ? `${a[0]}` : `${a[0]} to ${a[1]}`);
      const allBoxes = step.sets.every((x) => x[2] === SHADED), allDots = step.sets.every((x) => x[2] !== SHADED);
      const n = info.cells.length;
      const verdict = n <= NAMED_CELLS ? `So ${settled()}.`
        : allBoxes || allDots ? `So the ${n} marked cells are all ${allBoxes ? 'boxes' : 'dots'}.`
          : `That settles the ${n} marked cells: some are boxes, the others dots.`;
      if (info.region !== undefined) {
        if (info.clue !== undefined) { role('clue', clueCell(P, info.clue)); role('range', P.rays[info.clue]); }
        else role('range', P.regionCells[info.region]);
        const who = info.clue !== undefined ? `the ${clueName(P, info.clue)}` : 'the marked region';
        const scope = info.activeRegions ? `across the ${plural(info.activeRegions, 'unconstrained region')}` : 'across the board';
        text = `Color the board like a chessboard. The loop alternates colors, so light boxes minus dark boxes stays fixed ${scope}. With the other regions counted, only some color placements remain for ${who}. ${verdict}`;
        break;
      }
      role('range', info.cells);
      text = `Color the board like a chessboard. The loop alternates colors, so it uses as many light cells as dark ones. ${P.regional ? 'With the region numbers, that' : 'That'} fixes how many boxes each color holds: light ${boxes([info.range[0] + info.diff, info.range[1] + info.diff])}, dark ${boxes(info.range)}. ${verdict}`;
      break;
    }
    case 'koburinDiff':
      role('clue', clueCell(P, info.clue), clueCell(P, info.other)); role('range', info.cells);
      text = formatSharedRule('koburinDiff', { N, settled: settled(), hiName: clueName(P, info.clue), loName: clueName(P, info.other), boxes: info.boxes, dots: info.dots, diff: info.diff });
      break;
    case 'regionPairs': {
      role('clue', clueCell(P, info.clue), clueCell(P, info.other)); role('range', info.cells);
      text = `In every way to place the boxes of the ${clueName(P, info.clue)} and the ${clueName(P, info.other)} together without touching, ${settled()}.`;
      break;
    }
    case 'cluePlacements': {
      const k = info.clue; role('clue', clueCell(P, k)); role('range', info.cells);
      text = formatSharedRule('regionPlacements', { N, settled: settled(), who: clueName(P, k) });
      break;
    }
    case 'placementDeadEnd': {
      const k = info.clue; role('clue', clueCell(P, k)); role('range', info.cells);
      text = `In every way to place the boxes of the ${clueName(P, k)} without touching and without leaving a dot just one way out, ${settled()}.`;
      break;
    }
    case 'clueTight': {
      const k = info.clue; role('clue', clueCell(P, k)); role('range', P.rays[k]);
      text = info.runs > 1
        ? `The ${clueName(P, k)} needs ${info.need} boxes and has exactly enough room: its open cells form ${info.runs} stretches of odd length, and in each the boxes go on every other cell, starting with the first.`
        : `The ${clueName(P, k)} needs ${info.need} ${info.need === 1 ? 'box' : 'boxes'} and has exactly ${info.cells.length} open cells left in its line, so they go on every other cell, starting at ${N(info.cells[0])}.`;
      break;
    }
    case 'regionTight': {
      const k = info.clue; role('clue', clueCell(P, k)); role('range', P.rays[k]);
      text = formatSharedRule('regionTight', { N, settled: settled(), who: clueName(P, k), need: info.need });
      break;
    }
    case 'dominoBlocks':
    case 'regionBlocks': {
      const k = info.clue; role('clue', clueCell(P, k)); role('range', P.rays[k]); role('focus', info.cell); role('problem', info.touch);
      text = formatSharedRule(rule, { N, who: clueName(P, k), koburin: !!P.clues[k].koburin, cell: info.cell, touch: info.touch, need: info.need });
      break;
    }
    case 'dominoExit':
    case 'regionExit': {
      const k = info.clue; role('clue', clueCell(P, k)); role('range', P.rays[k]); role('problem', info.forcedNb);
      if (info.rem.length < 2) role('focus', info.cell);
      else { role('focus', ...step.sets.map((s) => s[1])); role('problem', info.cell); }
      text = formatSharedRule(rule, { N, settled: settled(), who: clueName(P, k), koburin: !!P.clues[k].koburin, cell: info.cell, forcedNb: info.forcedNb, rem: info.rem });
      break;
    }
    case 'regionLoopExit': {
      const k = info.clue; role('clue', clueCell(P, k)); role('range', P.rays[k]); role('focus', info.cell); role('problem', info.inR);
      text = formatSharedRule('regionLoopExit', { N, who: clueName(P, k), koburin: !!P.clues[k].koburin, cell: info.cell, inR: info.inR, outR: info.outR, maxInR: info.maxInR });
      break;
    }
    case 'rangeSameOne': {
      role('clue', clueCell(P, info.clue), clueCell(P, info.other)); role('range', info.cells);
      const cell = N(info.cells[0]);
      text = `The ${clueName(P, info.clue)} and the ${clueName(P, info.other)} point the same way, so the one cell between them holds ${P.clues[info.clue].n} − ${P.clues[info.other].n} = ${info.count} ${info.count === 1 ? 'box' : 'boxes'}. So ${cell} is ${info.count === 1 ? 'a box' : 'a dot'}.`;
      break;
    }
    case 'rangeSame': {
      role('clue', clueCell(P, info.clue), clueCell(P, info.other)); role('range', info.cells);
      text = `The ${clueName(P, info.clue)} and the ${clueName(P, info.other)} point the same way, so the cells between them hold ${P.clues[info.clue].n} − ${P.clues[info.other].n} = ${plural(info.count, 'box', 'boxes')}${info.count === 0 ? ': they get dots.' : `. In every way to place them, ${settled()}.`}`;
      break;
    }
    case 'rangeFacingKnown': {
      role('clue', clueCell(P, info.clue), clueCell(P, info.other)); role('range', info.cells);
      const A = P.clues[info.clue], B = P.clues[info.other];
      const part = { M: 'the cells between them', R: `the cells past ${N(clueCell(P, info.other))}`, L: `the cells past ${N(clueCell(P, info.clue))}` };
      const boxes = (n) => (n === 0 ? 'no boxes' : plural(n, 'box', 'boxes'));
      const rest = ['M', 'R', 'L'].filter((k) => k !== info.known);
      text = `The ${clueName(P, info.clue)} and the ${clueName(P, info.other)} face each other. ${part[info.known][0].toUpperCase()}${part[info.known].slice(1)} hold ${boxes(info.counts[info.known])}, so ${part[rest[0]]} hold ${boxes(info.counts[rest[0]])} and ${part[rest[1]]} hold ${boxes(info.counts[rest[1]])}. In every way to place those, ${settled()}.`;
      break;
    }
    case 'rangeFacing': {
      role('clue', clueCell(P, info.clue), clueCell(P, info.other)); role('range', info.cells);
      const [lo, hi] = info.between;
      text = `The ${clueName(P, info.clue)} and the ${clueName(P, info.other)} point at each other. Counting how many boxes fit on each side, the cells between them must hold ${lo === hi ? plural(lo, 'box', 'boxes') : `${lo} to ${hi} boxes`}, so ${settled()}.`;
      break;
    }
    case 'shadeForcesLines':
    case 'shadeClosesLoop':
    case 'shadeShortChain': {
      role('focus', info.cell); role('problem', info.stranded);
      chain = st ? forcedLines(P, st, info.cell) : [];      // drawn dashed, so the player can follow the box to where it goes wrong
      const closes = rule === 'shadeClosesLoop' || (rule === 'shadeShortChain' && st && cloneStateClosed(P, st, info.cell));
      const proof = st && !closes ? boxProof(P, st, info.cell) : null;
      if (proof && proof.edges.length) {
        chain = proof.edges;                                    // just the lines the contradiction rests on
        const s2 = proof.s2;                                    // (the box and everything it forces)
        const forcedText = `A box at ${N(info.cell)} would force ${plural(chain.length, 'line segment')} (dotted)`;
        if (proof.three) {
          delete roles.problem; role('problem', ...proof.cells);
          text = `${forcedText}, which would give ${proof.cells.map(N).join(' and ')} three lines.`;
        } else {
          const filled = filledNeighbours(P, st, s2, proof.bad);
          if (filled.length) {
            role('problem', ...filled);
            text = `${forcedText}, which would put two lines in ${filled.map(N).join(' and ')}. ${N(proof.bad)} could not join ${filled.length === 1 ? 'it' : 'them'}, so it would ${failureAt(P, s2, proof.bad).replace(/^leave \S+ with /, 'be left with ')}.`;
          } else text = `${forcedText}, and that would ${failureAt(P, s2, proof.bad)}.`;
        }
      } else if (chain.length) {
        const s2 = cloneState(st); s2.cell[info.cell] = SHADED;
        text = `A box at ${N(info.cell)} would force ${plural(chain.length, 'line segment')} (dotted), and that would ${failureAt(P, s2, followLines(P, s2))}.`;
      } else text = `A box at ${N(info.cell)} would force lines ${strandedResult(P, st, info, closes)}.`;
      break;
    }
    case 'uniqueRoute': {
      role('range', info.cells); role('focus', ...info.ends);
      const [a, b] = edgeCells(P, info.edge);
      text = `Some ways of joining the open ends here could be drawn two different ways over the same cells, which would mean two solutions. Every way that is left has ${info.value === E_ON ? 'a line' : 'no line'} between ${N(a)} and ${N(b)}.`;
      break;
    }
    case 'segmentForcesLines':
    case 'segmentClosesLoop': {
      const [a, b] = edgeCells(P, info.edge); role('focus', a, b); role('problem', info.stranded);
      let s2 = null, bad = info.stranded;
      if (st) {                                              // the lines the assumption forces that the contradiction needs, drawn dotted so the player can follow them
        const pr = hypothesisProof(P, st, [['e', info.edge, info.assumed === 'off' ? E_OFF : E_ON]]);
        if (pr) { chain = pr.edges.filter((x) => x !== info.edge); s2 = pr.s2; bad = pr.bad; }
        else {
          s2 = cloneState(st); s2.e[info.edge] = info.assumed === 'off' ? E_OFF : E_ON; bad = followLines(P, s2);
          for (let x = 0; x < P.numEdges; x++) if (s2.e[x] === E_ON && st.e[x] !== E_ON && x !== info.edge) chain.push(x);
        }
      }
      const dotted = chain.length ? ' (dotted)' : '';
      const closes = rule === 'segmentClosesLoop';
      const filled = (s2 && !closes && bad >= 0 ? filledNeighbours(P, st, s2, bad) : [])
        .filter((j) => !(info.assumed === 'off' && ((bad === a && j === b) || (bad === b && j === a))));
      let outcome = segmentResult(P, st, info, closes);
      if (filled.length) {
        const failTail = failureAt(P, s2, bad).replace(/^leave \S+ with /, 'with ');
        outcome = `fill ${andList(filled.map(N))}, leaving ${N(bad)} ${failTail}`;
      }
      const green = chain.length ? ' (green)' : '';
      text = info.assumed === 'off'
        ? `Without a line between ${N(a)} and ${N(b)}, the forced lines${dotted} would ${outcome}. So the loop must run between ${N(a)} and ${N(b)}${green}.`
        : `A line between ${N(a)} and ${N(b)} would force lines${dotted} that ${outcome}. So there is no line between ${N(a)} and ${N(b)}.`;
      break;
    }
    case 'parityForces':
    case 'parityPocket': {
      role('path', info.ends); if (info.cells) role('range', info.cells);
      if (info.cell !== undefined) role('focus', info.cell); else { const [a, b] = edgeCells(P, info.edge); role('focus', a, b); }
      text = formatSharedRule(rule, { N, cell: info.cell, edgeText: info.edge !== undefined ? edgeName(info.edge) : '', assumed: info.assumed, ends: info.ends, area: info.area });
      break;
    }
    case 'crossingParity': {
      const [r0, c0, r1, c1] = info.rect;
      const cells = [];
      if ((r1 - r0 + 1) * (c1 - c0 + 1) <= 400) for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) cells.push(r * P.cols + c);
      role('range', cells);
      const [a, b] = edgeCells(P, info.edge); role('path', a, b);
      const what = `${colName(c0)}${r0 + 1} to ${colName(c1)}${r1 + 1}`;
      text = `The loop crosses the edge of the rectangle ${what} an even number of times. ${plural(info.crossings, 'crossing')} ${info.crossings === 1 ? 'is' : 'are'} drawn and only the one between ${N(a)} and ${N(b)} is undecided, so ${info.value === E_ON ? `the loop must run between ${N(a)} and ${N(b)}` : `there is no line between ${N(a)} and ${N(b)}`}.`;
      break;
    }
    case 'segmentStarvesClue': {
      const [a, b] = edgeCells(P, info.edge); role('focus', a, b);
      const k = info.clue; role('clue', clueCell(P, k)); role('range', P.rays[k]);
      if (st) {
        const s2 = cloneState(st); s2.e[info.edge] = info.assumed === 'off' ? E_OFF : E_ON; followLines(P, s2);
        chain = []; for (let x = 0; x < P.numEdges; x++) if (s2.e[x] === E_ON && st.e[x] !== E_ON && x !== info.edge) chain.push(x);
        role('problem', ...P.rays[k].filter((j) => st.cell[j] === 0 && s2.cell[j] === LOOP));
      }
      const what = info.assumed === 'off' ? `Without a line between ${N(a)} and ${N(b)}, the forced lines` : `A line between ${N(a)} and ${N(b)} would force lines that`;
      const more = plural(info.need, 'more box', 'more boxes');
      text = `${what} ${info.assumed === 'off' ? 'would leave' : 'leave'} the ${clueName(P, k)} short of room: it would still need ${more}, but ${onlyRoomFor(info.room)}. So ${info.assumed === 'off' ? `the loop must run between ${N(a)} and ${N(b)}` : `there is no line between ${N(a)} and ${N(b)}`}.`;
      break;
    }
    case 'chokepoint':
    case 'chokepointArea': {
      role('range', info.part);
      if (info.cut >= 0) role('problem', info.cut);
      if (info.samePath && info.trapEnds?.length) role('path', ...info.trapEnds);
      if (info.cell !== undefined) role('focus', info.cell); else { const [a, b] = edgeCells(P, info.edge); role('focus', a, b); }
      text = formatSharedRule(rule, {
        N, cell: info.cell, edgeText: info.edge !== undefined ? edgeName(info.edge) : '',
        assumed: info.assumed, cut: info.cut, part: info.part, samePath: info.samePath, trapEnds: info.trapEnds,
      });
      break;
    }
    case 'imagine':
    case 'imagineLong':
    case 'imagineDeep': {
      // An imagined box or dot, followed by the easy rules until something breaks (js/imagine.js).
      // Connected forcedExits runs collapse into a single channel sentence; atomic step-0 reactions fold into the opening clause.
      role('focus', info.cell);
      const box = info.hyp === 'box';
      const hypPol = box ? SHADED : LOOP;
      const verdict = `So ${N(info.cell)} must be ${box ? 'a dot' : 'a box'}.`;
      if (!st) { text = `If ${N(info.cell)} were ${box ? 'a box' : 'a dot'}, easy steps would reach a contradiction. ${verdict}`; break; }
      const rp = replayImagine(P, st, info);
      const list = andList;
      const units = groupImagineFacts(P, rp.facts);
      const folded0 = isFoldedAtomicUnit0(P, info.cell, hypPol, units[0]);
      const said = [], dotted = new Set(), boxed = new Set();
      chain = info.facts.filter((f) => f.k === 'e' && f.v === E_ON).map((f) => f.i).sort((a, b) => a - b);

      // Build opening clause (folding atomic step 0 when applicable)
      let opener = `If ${N(info.cell)} were ${box ? 'a box' : 'a dot'}`;
      let startIdx = 0;
      if (folded0 && units.length) {
        const u0 = units[0];
        const cs0 = [...new Set(u0.facts.filter((f) => f.k === 'c').map((f) => f.i))];
        if (u0.rule === 'shadedNeighbor') {
          const ds = cs0.filter((i) => !dotted.has(i)); ds.forEach((i) => dotted.add(i));
          if (ds.length) opener = `If ${N(info.cell)} were a box (making ${list(ds.map(N))} ${ds.length === 1 ? 'a dot' : 'dots'})`;
          startIdx = 1;
        } else if (u0.rule === 'clueFull') {
          const bs = cs0.filter((i) => !boxed.has(i)); bs.forEach((i) => boxed.add(i));
          role('clue', clueCell(P, u0.clue)); role('range', P.rays[u0.clue]);
          if (bs.length) opener = `If ${N(info.cell)} were a dot, the ${clueName(P, u0.clue)} would need ${bs.length === 1 ? `a box at ${N(bs[0])}` : `boxes at ${list(bs.map(N))}`}`;
          startIdx = 1;
        } else if (u0.rule === 'clueDone') {
          cs0.forEach((i) => dotted.add(i));
          role('clue', clueCell(P, u0.clue)); role('range', P.rays[u0.clue]);
          opener = `If ${N(info.cell)} were a box, the ${clueName(P, u0.clue)} would have all its boxes (making the rest of ${clueScope(P.clues[u0.clue])} dots)`;
          startIdx = 1;
        }
      }

      // Walk remaining units, collapsing truly vertex-connected forcedExits runs into one channel description
      for (let idx = startIdx; idx < units.length; idx++) {
        const u = units[idx];
        const r = u.rule;
        const cellsOf = (v) => [...new Set(u.facts.filter((f) => f.k === 'c' && f.v === v).map((f) => f.i))];
        if (r === 'shadedNeighbor') {
          const ds = cellsOf(LOOP).filter((i) => !dotted.has(i)); ds.forEach((i) => dotted.add(i));
          if (ds.length) said.push(`${list(ds.map(N))} would be ${ds.length === 1 ? 'a dot' : 'dots'} (boxes never touch)`);
        } else if (r === 'clueDone') {
          cellsOf(LOOP).forEach((i) => dotted.add(i));
          role('clue', clueCell(P, u.clue)); role('range', P.rays[u.clue]);
          said.push(`the ${clueName(P, u.clue)} would have all its boxes, making the rest of ${clueScope(P.clues[u.clue])} dots`);
        } else if (r === 'clueFull' || r === 'clueTight') {
          const bs = cellsOf(SHADED).filter((i) => !boxed.has(i)); bs.forEach((i) => boxed.add(i));
          role('clue', clueCell(P, u.clue)); role('range', P.rays[u.clue]);
          if (bs.length) said.push(`the ${clueName(P, u.clue)} would need ${bs.length === 1 ? `a box at ${N(bs[0])}` : `boxes at ${list(bs.map(N))}`}`);
        } else if (r === 'deadEnd') {
          const bs = [];
          for (;;) {
            const cur = units[idx];
            for (const f of cur.facts) {
              if (f.k === 'c' && f.v === SHADED && !boxed.has(f.i)) { boxed.add(f.i); bs.push(f.i); }
            }
            if (idx + 1 < units.length && units[idx + 1].rule === 'deadEnd') { idx++; continue; }
            break;
          }
          if (bs.length) said.push(`${list(bs.map(N))} would have fewer than two ways out, forcing ${bs.length === 1 ? 'a box' : 'boxes'}`);
        } else if (r === 'forcedExits') {
          // Collapse consecutive vertex-connected forcedExits into a single channel run
          const runUnits = [u];
          const edgesOf = (unit) => unit.facts.filter((f) => f.k === 'e' && f.v === E_ON).map((f) => f.i);
          const channelEnds = new Set(edgesOf(u).flatMap((x) => edgeCells(P, x)));
          while (idx + 1 < units.length && units[idx + 1].rule === 'forcedExits') {
            const nxt = units[idx + 1];
            const nxtEnds = edgesOf(nxt).flatMap((x) => edgeCells(P, x));
            if (nxtEnds.some((v) => channelEnds.has(v))) {
              runUnits.push(nxt);
              for (const v of nxtEnds) channelEnds.add(v);
              idx++;
            } else {
              break;
            }
          }
          const runEdges = [...new Set(runUnits.flatMap(edgesOf))];
          if (!runEdges.length) continue;
          const deg = new Map();
          for (const x of runEdges) {
            const [a, b] = edgeCells(P, x);
            deg.set(a, (deg.get(a) || 0) + 1);
            deg.set(b, (deg.get(b) || 0) + 1);
          }
          const tips = [...deg.entries()].filter(([, d]) => d === 1).map(([c]) => c);
          if (runEdges.length === 1) {
            const [a, b] = edgeCells(P, runEdges[0]);
            const from = u.src === b ? b : a, to = from === a ? b : a;
            said.push(`a forced line runs from ${N(from)} to ${N(to)} (dotted)`);
          } else if (tips.length === 2) {
            const start = u.src !== undefined && tips.includes(u.src) ? u.src : tips[0];
            const end = start === tips[0] ? tips[1] : tips[0];
            said.push(`the forced channel from ${N(start)} runs to ${N(end)} (dotted)`);
          } else {
            said.push(`forced lines from ${N(u.src ?? edgeCells(P, runEdges[0])[0])} (dotted)`);
          }
        }
      }

      imagined = { shaded: [...boxed].filter((i) => i !== info.cell), loop: [...dotted].filter((i) => i !== info.cell) };
      let why = brokenAt(P, rp.state);
      if (info.area) {
        const g = oddOpenGroup(P, rp.state);
        if (g) {
          role('path', g.ends); role('range', g.cells);
          why = { text: `an area (${plural(g.cells.length, 'cell')}, tinted) would be cut off with ${plural(g.ends.length, 'open end')} (purple), which can't be paired up`, cells: [] };
        } else {
          const c = chokepointCheck(P, rp.state);
          if (c) {
            role('range', c.part);
            if (c.cut >= 0) role('problem', c.cut);
            if (c.samePath && c.trapEnds?.length) role('path', ...c.trapEnds);
            if (c.cut >= 0 && c.samePath === 'cutEnd' && c.trapEnds?.length) {
              why = { text: `open end ${N(c.trapEnds[0])} would be trapped behind ${N(c.cut)} — the other end of its own path — forcing a mini-loop`, cells: [] };
            } else if (c.cut >= 0 && c.samePath === 'bothInPart' && c.trapEnds?.length >= 2) {
              why = { text: `both ends of a path (${N(c.trapEnds[0])} and ${N(c.trapEnds[1])}) would be trapped behind ${N(c.cut)}, forcing a mini-loop`, cells: [] };
            } else if (c.cut >= 0) {
              why = { text: `the marked area (${plural(c.part.length, 'cell')}) would only touch the rest of the board at ${N(c.cut)} — not enough exits for a single loop to enter and leave`, cells: [] };
            } else {
              why = { text: `the marked area (${plural(c.part.length, 'cell')}) would be cut off from the rest of the loop`, cells: [] };
            }
          } else if (P.regional && !why.cells.length && !why.ends) {
            const bd = balanceDetail(P, rp.state);
            if (bd && bd.kind === 'emptyRegion') {
              if (bd.clue !== undefined) {
                role('clue', clueCell(P, bd.clue)); role('range', P.rays[bd.clue]);
                why = { text: `the ${clueName(P, bd.clue)} would have no way to fit its boxes without touching`, cells: [] };
              } else {
                role('range', P.regionCells[bd.region]);
                why = { text: 'the marked region would have no valid way to place its boxes', cells: [] };
              }
            } else {
              why = { text: 'coloring the board like a chessboard, the loop alternates colors and needs equal light and dark squares — so the remaining boxes across the regions could no longer leave the two colors balanced', cells: [] };
            }
          }
        }
      }
      if (why.cells) role('problem', ...why.cells);
      if (why.ends) role('path', ...why.ends);
      const sep = opener.includes(',') ? '; ' : ', ';
      text = said.length
        ? `${opener}${sep}${said.join('; then ')}; and then ${why.text}. ${verdict}`
        : `${opener}${sep}${why.text}. ${verdict}`;
      break;
    }
    case 'tryCell':
      role('focus', info.cell);
      text = `Trying ${info.assumed === 'shaded' ? 'a box' : 'a dot'} at ${N(info.cell)} leads to a contradiction, so it's ${info.assumed === 'shaded' ? 'a dot' : 'a box'}.`;
      break;
    case 'tryEdge': {
      const [a, b] = edgeCells(P, info.edge); role('path', a, b);
      text = `Trying ${info.assumed === 'on' ? 'a line' : 'no line'} between ${N(a)} and ${N(b)} leads to a contradiction, so there is ${info.assumed === 'on' ? 'none' : 'one'}.`;
      break;
    }
    default:
      text = ruleLabel(rule);
  }

  const targets = { shaded: [], loop: [], segOn: [], segOff: [] };
  for (const [kind, idx, v] of step.sets) {
    if (kind === 'c') (v === SHADED ? targets.shaded : v === LOOP ? targets.loop : []).push(idx);
    else (v === E_ON ? targets.segOn : v === E_OFF ? targets.segOff : []).push(idx);
  }
  const sourceCells = [...new Set(Object.values(roles).flat())];
  return { rule, tier: step.tier, weight: step.weight, label: ruleLabel(rule), text, roles, sourceCells, targets, chain, imagined };
}

/** One line saying what the step does to the board. */
export function describeMarks(t) {
  const parts = [];
  if (t.shaded.length) parts.push(`shade ${plural(t.shaded.length, 'cell')}`);
  if (t.loop.length) parts.push(`mark ${plural(t.loop.length, 'cell')} as loop`);
  if (t.segOn.length) parts.push(`draw ${plural(t.segOn.length, 'line')}`);
  if (t.segOff.length) parts.push(`rule out ${plural(t.segOff.length, 'line')}`);
  return parts.join(', ');
}

export { E_UNKNOWN };
