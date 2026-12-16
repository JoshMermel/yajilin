// "Imagine a box or a dot in a cell": the one rule that replaces the cell-hypothesis family in the human rating and in Hint.
//
// A hypothesis (a box or a dot in an open cell) is followed with the easy rules (boxes never touch, a clue with all its boxes, a clue that needs every open
// cell, a clue that fits its boxes exactly, dead ends, forced exits, and the bookkeeping) until something breaks: two boxes touching, a cell with three
// lines or too few ways out, a clue that has too many boxes or cannot reach its number, the loop closing early (an "easy" contradiction), or, failing that
// within a few steps, an area argument (a part of the board cut off from the loop, an odd number of open ends: the full `contradiction` of rating.js).
// The chain is then pruned to the facts the contradiction really depends on (by ablation: forbid a derived fact, and if the contradiction still follows it was
// not needed). Which of several routes survives depends on the order the facts are tried in, so TRIM_ORDERS orders are tried and the best is kept; a line
// forced from both its ends counts once. Chains are compared by the lines they need first (the number that decides a step's tier, see rating.js), then by the
// cells they pass through, the same for a box and for a dot; an area argument comes after every chain of up to two lines. The cheapest imagined chain over all
// cells wins, so "assume a dot" and "assume a box" compete on length, not on polarity.
//
// Speed (all of it exact: the same results as following every hypothesis with the full-board rules; tests/imagine.test.mjs checks the pieces):
//  - the position the search starts from has no firing of the easy rules, so after a fact is added only what it touches can fire or break: the rules and the
//    contradiction check look only there (`Ctx`, `LOCAL`, `easyContradictionAfter`), and a rule is only asked again when a fact of a kind it reads has been added;
//  - the area arguments are only looked for when there are fewer easy chains than candidates priced, since the easy ones come first.
import { cloneState, SHADED, LOOP, UNKNOWN, CLUE, E_ON, E_OFF, E_UNKNOWN } from './logic.js';

// ---------------------------------------------------------------- which chain comes first
// (What a step then adds to a puzzle's score is rating.js's business.)
export const IMAGINE_COST = ({ nE, nB, nD }) => 100 * nE + 2 * (nB + nD);   // lines needed first, then the cells passed through
export const AREA_PENALTY = 250;      // an area argument (cut-off part, odd open ends) is harder to see than touching boxes: after chains of two lines, before three
const MAX_CAND = 16;                  // chains priced per search (the shortest ones by raw length)
export const TRIM_ORDERS = 8;         // orders the pruning is tried in
const MAX_RAW = 30;                   // a hypothesis that needs more facts than this to break something is not followed further
const AREA_FACTS = 12;                // ... and an area argument counts only within this many facts

// ---------------------------------------------------------------- the position
const applySets = (st, sets) => {
  for (const [kind, idx, v] of sets) {
    const arr = kind === 'c' ? st.cell : st.e;
    if (arr[idx] === v) continue;
    if (arr[idx] !== 0) return false;
    arr[idx] = v;
  }
  return true;
};
const onCount = (P, st, i) => { let n = 0; for (let d = 0; d < 4; d++) { const x = P.ed[i * 4 + d]; if (x >= 0 && st.e[x] === E_ON) n++; } return n; };
const exits = (P, st, i) => {
  let n = 0;
  for (let d = 0; d < 4; d++) {
    const x = P.ed[i * 4 + d]; if (x < 0) continue;
    const j = P.nb[i * 4 + d];
    if (st.e[x] === E_OFF || st.cell[j] === SHADED) continue;
    if (st.e[x] !== E_ON && onCount(P, st, j) >= 2) continue;
    n++;
  }
  return n;
};

// The contradictions a person sees without a special argument. (No parity, no chokepoint: those are the "area" arguments, below.)
const cellBad = (P, st, i) => {
  const s = st.cell[i];
  if (s === CLUE) return false;
  const { nb } = P;
  if (s === SHADED) {
    for (let d = 0; d < 4; d++) {
      const j = nb[i * 4 + d];
      if (j >= 0 && st.cell[j] === SHADED) return true;
      const x = P.ed[i * 4 + d];
      if (x >= 0 && st.e[x] === E_ON) return true;
    }
    return false;
  }
  const on = onCount(P, st, i);
  if (on > 2) return true;
  return (s === LOOP || on > 0) && exits(P, st, i) < 2;
};
const clueBad = (P, st, k) => {
  if (P.clues[k].n < 0) return false;
  let s = 0, u = 0;
  for (const i of P.rays[k]) { if (st.cell[i] === SHADED) s++; else if (st.cell[i] === UNKNOWN) u++; }
  return s > P.hi[k] || s + u < P.lo[k];
};
let scratchParent = new Int16Array(0);
/** the loop closed early: some segments form a cycle while a loop cell lies off it */
const earlyClose = (P, st) => {
  const { N } = P;
  if (scratchParent.length < N) scratchParent = new Int16Array(N);
  const parent = scratchParent; for (let i = 0; i < N; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  let cyc = -1;
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_ON) continue;
    const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
    const ra = find(a), rb = find(b);
    if (ra === rb) cyc = ra; else parent[ra] = rb;
  }
  if (cyc >= 0) { cyc = find(cyc); for (let i = 0; i < N; i++) if (st.cell[i] === LOOP && find(i) !== cyc) return true; }
  return false;
};
export function easyContradiction(P, st) {
  for (let i = 0; i < P.N; i++) if (cellBad(P, st, i)) return true;
  for (let k = 0; k < P.clues.length; k++) if (clueBad(P, st, k)) return true;
  return earlyClose(P, st);
}
/** easyContradiction when the state was free of easy contradictions before `sets` were applied: only what the sets touch can have gone wrong.
 *  Every check looks at a cell, its neighbours and their segments, or at one clue's ray, or at the cycle; so the cells to look at are the changed
 *  cells, the end cells of changed segments and all their neighbours, the clues counting a changed cell, and the cycle if a segment was turned on. */
export function easyContradictionAfter(P, st, sets) {
  const { nb } = P;
  let cyc = false;
  const seen = new Set();
  const look = (c) => { if (!seen.has(c)) { seen.add(c); if (cellBad(P, st, c)) return true; } return false; };
  for (const [kind, idx, v] of sets) {
    if (kind === 'c') {
      if (look(idx)) return true;
      for (let d = 0; d < 4; d++) { const j = nb[idx * 4 + d]; if (j >= 0 && look(j)) return true; }
      for (const k of P.cluesOf[idx]) if (!seen.has(-1 - k)) { seen.add(-1 - k); if (clueBad(P, st, k)) return true; }
    } else {
      const a = idx >> 1, b = (idx & 1) ? a + P.cols : a + 1;
      for (const c of [a, b]) {
        if (look(c)) return true;
        for (let d = 0; d < 4; d++) { const j = nb[c * 4 + d]; if (j >= 0 && look(j)) return true; }
      }
      if (v === E_ON) cyc = true;
    }
  }
  return cyc ? earlyClose(P, st) : false;
}

// The area arguments need rating.js's full contradiction, which imports this module: it is handed over once (see rating.js).
let fullContradiction = () => false;
let areaContradictionDetail = () => null;
export const setFullContradiction = (f) => { fullContradiction = f; };
export const setAreaContradictionDetail = (f) => { areaContradictionDetail = f; };

/** Detailed diagnosis of what broke in `st`: easy contradiction first, then area contradiction when `allowArea` is true. */
export function contradictionDetail(P, st, allowArea = false) {
  const { N, nb } = P;
  for (let i = 0; i < N; i++) {
    const s = st.cell[i];
    if (s === CLUE) continue;
    if (s === SHADED) {
      for (let d = 0; d < 4; d++) {
        const j = nb[i * 4 + d];
        if (j >= 0 && st.cell[j] === SHADED) return { kind: 'boxTouch', cells: [i, j], cell: i };
        const x = P.ed[i * 4 + d];
        if (x >= 0 && st.e[x] === E_ON) return { kind: 'boxOnLine', cell: i };
      }
    }
  }
  for (let k = 0; k < P.clues.length; k++) {
    if (P.clues[k].n < 0) continue;
    let s = 0, u = 0;
    for (const i of P.rays[k]) { if (st.cell[i] === SHADED) s++; else if (st.cell[i] === UNKNOWN) u++; }
    if (s > P.hi[k]) return { kind: 'clueOver', clue: k, cell: P.clues[k].r * P.cols + P.clues[k].c };
    if (s + u < P.lo[k]) return { kind: 'clueShort', clue: k, cell: P.clues[k].r * P.cols + P.clues[k].c };
  }
  for (let i = 0; i < N; i++) {
    const s = st.cell[i];
    if (s === CLUE || s === SHADED) continue;
    const on = onCount(P, st, i);
    if (on > 2) return { kind: 'threeLines', cell: i };
    if (s === LOOP || on > 0) {
      const ex = exits(P, st, i);
      if (ex < 2) return { kind: 'stranded', cell: i, ways: ex };
    }
  }
  if (earlyClose(P, st)) return { kind: 'earlyClose' };
  if (allowArea) {
    const ad = areaContradictionDetail(P, st);
    if (ad) return ad;
  }
  return null;
}

/** True when an area contradiction is compact and directly visible to a human (Hard with a simple single-clue/channel hypothetical). */
export function isSimpleAreaBroke(broke) {
  if (!broke || broke.kind !== 'area') return false;
  if (broke.subkind === 'oddEnds') {
    return (broke.ends ? broke.ends.length : 99) <= 3 && (broke.area ? broke.area.length : 99) <= 12;
  }
  if (broke.subkind === 'chokepoint') {
    return (broke.area ? broke.area.length : 99) <= 12;
  }
  return false;
}

/** Group pruned facts into logical derivation units in order (splitting forcedExits by source vertex so connected channels vs disconnected jumps stay distinct). */
export function groupImagineFacts(P, facts) {
  const units = [];
  for (const f of facts) {
    const uKey = f.rule === 'forcedExits' ? `${f.step}:fe:${f.src ?? f.i}`
      : (f.rule === 'clueDone' || f.rule === 'clueFull' || f.rule === 'clueTight') ? `${f.step}:${f.rule}:${f.clue ?? -1}`
        : f.rule === 'shadedNeighbor' ? `${f.step}:sn:${f.src ?? -1}`
          : `${f.step}:${f.rule}`;
    const last = units[units.length - 1];
    if (last && last.uKey === uKey) last.facts.push(f);
    else units.push({ uKey, rule: f.rule, step: f.step, clue: f.clue, src: f.src, facts: [f] });
  }
  return units;
}

/** True when unit 0 is an obvious atomic local reaction to the hypothesis cell (folded into the opening clause). */
export function isFoldedAtomicUnit0(P, hypCell, hypPol, unit0) {
  if (!unit0) return false;
  if (hypPol === SHADED && unit0.rule === 'shadedNeighbor' && unit0.src === hypCell) return true;
  if (hypPol === LOOP && unit0.rule === 'clueFull' && unit0.clue !== undefined && P.cluesOf[hypCell].includes(unit0.clue)) return true;
  if (hypPol === SHADED && unit0.rule === 'clueDone' && unit0.clue !== undefined && P.cluesOf[hypCell].includes(unit0.clue)) return true;
  return false;
}

/**
 * Classify a pruned imagined chain by 2D human cognitive load (hypothetical complexity × contradiction complexity):
 *   - imagine (Medium): immediate local breakage (<= 1 mental step, <= 1 line, <= 1 clue, contiguous, no area/early-close)
 *   - imagineLong (Hard):
 *       (a) compact simple area contradiction (oddEnds <= 3 ends & <= 12 cells, or chokepoint <= 12 cells) reached with <= 1 clue and <= 1 pure channel/folded step, OR
 *       (b) single connected channel or folded single-clue thread (<= 1 distinct clue, 0 disjoint jumps, 0 disconnected tip switches, <= 1 mental step, <= 5 lines, no multi-line speculative-dot chain) -> local or earlyClose breakage
 *   - imagineDeep (Expert): 2+ distinct clues interacting, disconnected jumps/tip switches, multi-line speculative-dot chains, 2+ mental steps, > 5 lines, large area, or regional color balance.
 */
export function classifyImagine(P, hypCell, hypPol, facts, endState, allowArea = false) {
  const cols = P.cols;
  const dist = (c1, c2) => Math.abs(((c1 / cols) | 0) - ((c2 / cols) | 0)) + Math.abs((c1 % cols) - (c2 % cols));
  const broke = contradictionDetail(P, endState, allowArea);
  const area = !!(broke && broke.kind === 'area');
  const earlyClose = !!(broke && broke.kind === 'earlyClose');
  const units = groupImagineFacts(P, facts);
  const folded0 = isFoldedAtomicUnit0(P, hypCell, hypPol, units[0]);

  const nE = facts.filter((f) => f.k === 'e').length;
  const nB = facts.filter((f) => f.k === 'c' && f.v === SHADED).length;
  const nD = facts.filter((f) => f.k === 'c' && f.v === LOOP).length;

  // Distinct clues across forced steps AND the contradiction itself (1-clue cap for Hard)
  const clueIds = new Set();
  for (const u of units) {
    if ((u.rule === 'clueDone' || u.rule === 'clueFull' || u.rule === 'clueTight') && u.clue !== undefined && u.clue >= 0) {
      clueIds.add(u.clue);
    }
  }
  if (broke && (broke.kind === 'clueOver' || broke.kind === 'clueShort') && broke.clue !== undefined) {
    clueIds.add(broke.clue);
  }

  // Walk units: collapse vertex-connected forcedExits channels and consecutive deadEnds; detect disconnected jumps, tip switches, and speculative-dot forced lines
  let mentalSteps = 0;
  let allChannelOrFolded = true;
  let disjointJumps = 0;
  let tipSwitches = 0;
  let maxDist = 0;
  let specDotForced = false;
  let specDotPenaltyApplied = false;
  const cluster = new Set([hypCell]);
  const specDots = new Set();
  let prevRule = null;
  let channelEnds = null;

  for (let idx = 0; idx < units.length; idx++) {
    const u = units[idx];
    const r = u.rule;
    const isFolded = idx === 0 && folded0;
    if (!isFolded && r !== 'forcedExits' && r !== 'deadEnd' && r !== 'shadedNeighbor') allChannelOrFolded = false;

    const curCells = new Set();
    const curOnEnds = [];
    if (u.src !== undefined && u.src >= 0) curCells.add(u.src);
    for (const f of u.facts) {
      if (f.k === 'c') {
        curCells.add(f.i);
        if ((r === 'shadedNeighbor' || r === 'clueDone') && f.v === LOOP) specDots.add(f.i);
      } else {
        const a = f.i >> 1, b = (f.i & 1) ? a + cols : a + 1;
        curCells.add(a); curCells.add(b);
        if (f.v === E_ON) curOnEnds.push(a, b);
      }
    }

    // Connected forced-channel check: exact shared vertex with the active forcedExits channel (not mere adjacency)
    const curCell = u.src !== undefined ? u.src : -1;
    const collapseForced = r === 'forcedExits' && prevRule === 'forcedExits'
      && channelEnds && curOnEnds.some((v) => channelEnds.has(v));
    const collapseDead = r === 'deadEnd' && prevRule === 'deadEnd';

    if (r === 'forcedExits' && curCell >= 0 && specDots.has(curCell)) {
      specDotForced = true;
      if (folded0 && units[0].rule === 'shadedNeighbor' && !specDotPenaltyApplied) {
        mentalSteps++;
        specDotPenaltyApplied = true;
      }
    }

    if (!isFolded && !collapseForced && !collapseDead) mentalSteps++;

    // Focus-jump tracking (clue steps along a ray/region triggered by cluster are continuous via that clue)
    let touchesCluster = false;
    for (const c of curCells) {
      const d = dist(c, hypCell);
      if (d > maxDist) maxDist = d;
      if (!touchesCluster) for (const p of cluster) if (dist(c, p) <= 1) { touchesCluster = true; break; }
    }
    if (!touchesCluster && (r === 'clueDone' || r === 'clueFull' || r === 'clueTight') && u.clue !== undefined && u.clue >= 0) {
      const ray = P.rays[u.clue];
      for (const rc of ray) {
        if (cluster.has(rc)) { touchesCluster = true; break; }
        if (r === 'clueTight') {
          for (const p of cluster) if (dist(rc, p) <= 1) { touchesCluster = true; break; }
          if (touchesCluster) break;
        }
      }
    }
    if (curCells.size > 0) {
      if (!touchesCluster) disjointJumps++;
      // Two forcedExits in a row that do not share a vertex are separate forced strands (disconnected logic steps)
      if (r === 'forcedExits' && prevRule === 'forcedExits' && !collapseForced) tipSwitches++;
      for (const c of curCells) cluster.add(c);
    }

    prevRule = r;
    if (r === 'forcedExits') {
      if (collapseForced) {
        for (const v of curOnEnds) channelEnds.add(v);
      } else {
        channelEnds = new Set(curOnEnds);
      }
    } else {
      channelEnds = null;
    }
  }

  // Check breakage locality for non-area, non-earlyClose breakages
  if (broke && !area && !earlyClose && broke.cell !== undefined && broke.cell >= 0 && broke.kind !== 'clueOver' && broke.kind !== 'clueShort') {
    const d = dist(broke.cell, hypCell);
    if (d > maxDist) maxDist = d;
    let touchesCluster = false;
    for (const p of cluster) if (dist(broke.cell, p) <= 1) { touchesCluster = true; break; }
    if (!touchesCluster) disjointJumps++;
  }

  const clueCount = clueIds.size;
  const contiguous = disjointJumps === 0;
  const cleanThread = contiguous && tipSwitches === 0;
  const areaSimple = area && isSimpleAreaBroke(broke);

  // 1. Medium (imagine): immediate local breakage, <= 1 line, <= 1 clue, <= 1 mental step
  if (!area && !earlyClose && cleanThread && clueCount <= 1 && nE <= 1 && mentalSteps <= 1) {
    const cost = 10 * mentalSteps + 5 * nE + 2 * (nB + nD);
    return { tier: 'Medium', rule: 'imagine', cost, mentalSteps, clueCount, disjointJumps, tipSwitches, specDotForced, maxDist, areaSimple, broke };
  }
  // 2a. Hard (imagineLong): compact simple area contradiction reached directly (<= 1 clue, <= 1 channel/folded step, no multi-line speculative-dot chain)
  if (area && areaSimple && cleanThread && allChannelOrFolded && !(specDotForced && nE >= 2) && clueCount <= 1 && mentalSteps <= 1 && nE <= 3) {
    const areaLen = broke && broke.area ? broke.area.length : 0;
    const cost = 150 + 20 * mentalSteps + 10 * clueCount + (areaLen > 6 ? 10 : 0) + 4 * nE + (nB + nD);
    return { tier: 'Hard', rule: 'imagineLong', cost, mentalSteps, clueCount, disjointJumps, tipSwitches, specDotForced, maxDist, areaSimple, broke };
  }
  // 2b. Hard (imagineLong): single connected channel or folded single-clue thread (<= 1 mental step) -> local or early-close breakage
  if (!area && cleanThread && !(specDotForced && nE >= 2) && clueCount <= 1 && mentalSteps <= 1 && nE <= 5) {
    const cost = 100 + 20 * mentalSteps + 10 * clueCount + (specDotForced ? 18 : 0) + (earlyClose ? 12 : 0) + 4 * nE + (nB + nD);
    return { tier: 'Hard', rule: 'imagineLong', cost, mentalSteps, clueCount, disjointJumps, tipSwitches, specDotForced, maxDist, areaSimple, broke };
  }
  // 3. Expert (imagineDeep): 2+ clues, disconnected focus jumps/tip switches, multi-line speculative-dot chains, 2+ mental steps, long snake (>5 lines), or complex/large area
  const cost = 300
    + 50 * Math.max(0, clueCount - 1)
    + 40 * (disjointJumps + tipSwitches)
    + (specDotForced ? 25 : 0)
    + 25 * mentalSteps
    + (area ? (areaSimple ? 20 : 60) : 0)
    + 10 * nE + 2 * (nB + nD);
  return { tier: 'Expert', rule: 'imagineDeep', cost, mentalSteps, clueCount, disjointJumps, tipSwitches, specDotForced, maxDist, areaSimple, broke };
}

// ---------------------------------------------------------------- the easy rules, asked only where something changed
// Rule order is the order of the rule table: bookkeeping first (free), then the easy deductions.
const RUN_IDS = ['edgesOffShaded', 'edgeEnds', 'fullCells', 'shadedNeighbor', 'clueDone', 'clueFull', 'clueTight', 'deadEnd', 'forcedExits'];
const FREE = new Set(['edgesOffShaded', 'edgeEnds', 'fullCells']);
// What can make a rule newly fire: a rule is only asked again when a fact of a kind it reads has been added since it last found nothing.
// (Facts only ever go from unknown to known, so e.g. "a segment touching a box that is not off yet" needs a new box.)
const SH = 1, LP = 2, ON = 4, OFF = 8, ALL = 15;
const DEP = { edgesOffShaded: SH, edgeEnds: ON, fullCells: ON, shadedNeighbor: SH, clueDone: SH, clueFull: SH | LP, clueTight: SH | LP, deadEnd: SH | ON | OFF, forcedExits: ALL };
const RUN_DEP = RUN_IDS.map((id) => DEP[id]);
const kindsOf = (sets) => { let m = 0; for (const t of sets) m |= t[0] === 'c' ? (t[2] === SHADED ? SH : LP) : (t[2] === E_ON ? ON : OFF); return m; };
const key = (k, i, v) => `${k}${i}:${v}`;

const adjacentCells = (P, i, j) => (Math.abs(i - j) === 1 && ((i / P.cols) | 0) === ((j / P.cols) | 0)) || Math.abs(i - j) === P.cols;
const touchesShadedAt = (P, st, i) => { for (let d = 0; d < 4; d++) { const j = P.nb[i * 4 + d]; if (j >= 0 && st.cell[j] === SHADED) return true; } return false; };
const cSet = (i, v) => ['c', i, v], eSet = (x, v) => ['e', x, v];
/** What the facts added so far touch (grown incrementally with add; the lists come out in ascending order, which is the order the full-board rules find things in):
 *  the changed cells, the shaded ones, the segments turned on and their end cells, the cells whose exits can have changed (changed cells, segment ends and
 *  all their neighbours), the clues counting a changed cell, and those that can see a box beside an open cell. `unordered`: hand back the sets themselves. */
export class Ctx {
  constructor(P) { this.P = P; this.s = { cells: new Set(), shaded: new Set(), onEdges: new Set(), onEnds: new Set(), region: new Set(), clues: new Set(), nearClues: new Set() }; this.ver = 0; this.cache = {}; }
  add(sets) {
    const { P, s } = this;
    const touch = (c) => { s.region.add(c); for (let d = 0; d < 4; d++) { const j = P.nb[c * 4 + d]; if (j >= 0) s.region.add(j); } };
    for (const [kind, idx, v] of sets) {
      if (kind === 'c') {
        s.cells.add(idx); touch(idx);
        for (const k of P.cluesOf[idx]) { s.clues.add(k); s.nearClues.add(k); }
        if (v === SHADED) { s.shaded.add(idx); for (let d = 0; d < 4; d++) { const j = P.nb[idx * 4 + d]; if (j >= 0) for (const k of P.cluesOf[j]) s.nearClues.add(k); } }
      } else {
        const a = idx >> 1, b = (idx & 1) ? a + P.cols : a + 1;
        touch(a); touch(b);
        if (v === E_ON) { s.onEdges.add(idx); s.onEnds.add(a); s.onEnds.add(b); }
      }
    }
    this.ver++;
  }
  get(name) { if (this.unordered) return this.s[name]; const c = this.cache[name]; if (c && c.ver === this.ver) return c.v; const v = [...this.s[name]].sort((x, y) => x - y); this.cache[name] = { ver: this.ver, v }; return v; }
}
/** The easy rules of rating.js, looking only where `cx` says something changed. Each returns what the full-board rule returns from a position that was at
 *  a fixed point of it before the changes (tests/imagine.test.mjs compares them with the full-board rules). */
export const LOCAL = {
  edgesOffShaded(P, st, cx) {
    const sets = [];
    for (const i of cx.get('shaded')) for (let d = 0; d < 4; d++) { const x = P.ed[i * 4 + d]; if (x >= 0 && st.e[x] === E_UNKNOWN) sets.push(eSet(x, E_OFF)); }
    return sets.length ? [{ sets }] : [];
  },
  edgeEnds(P, st, cx) {
    const sets = [];
    for (const x of cx.get('onEdges')) { const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1; if (st.cell[a] === UNKNOWN) sets.push(cSet(a, LOOP)); if (st.cell[b] === UNKNOWN) sets.push(cSet(b, LOOP)); }
    return sets.length ? [{ sets }] : [];
  },
  fullCells(P, st, cx) {
    const sets = [];
    for (const i of cx.get('onEnds')) {
      if (st.cell[i] === CLUE || st.cell[i] === SHADED || onCount(P, st, i) !== 2) continue;
      for (let d = 0; d < 4; d++) { const y = P.ed[i * 4 + d]; if (y >= 0 && st.e[y] === E_UNKNOWN) sets.push(eSet(y, E_OFF)); }
    }
    return sets.length ? [{ sets }] : [];
  },
  shadedNeighbor(P, st, cx) {
    const out = [];
    for (const i of cx.get('shaded')) {
      const sets = [];
      for (let d = 0; d < 4; d++) { const j = P.nb[i * 4 + d]; if (j >= 0 && st.cell[j] === UNKNOWN) sets.push(cSet(j, LOOP)); }
      if (sets.length) out.push({ sets, src: i });
    }
    return out;
  },
  clueDone(P, st, cx) {
    const out = [];
    for (const k of cx.get('clues')) {
      const cl = P.clues[k]; if (cl.n < 0) continue;
      let s = 0; const unk = [];
      for (const i of P.rays[k]) { if (st.cell[i] === SHADED) s++; else if (st.cell[i] === UNKNOWN) unk.push(i); }
      if (s === P.hi[k] && unk.length) out.push({ sets: unk.map((i) => cSet(i, LOOP)), clue: k });
    }
    return out;
  },
  clueFull(P, st, cx) {
    const out = [];
    for (const k of cx.get('clues')) {
      const cl = P.clues[k]; if (cl.n < 0) continue;
      let s = 0; const unk = [];
      for (const i of P.rays[k]) { if (st.cell[i] === SHADED) s++; else if (st.cell[i] === UNKNOWN) unk.push(i); }
      if (unk.length && P.lo[k] - s === unk.length) out.push({ sets: unk.map((i) => cSet(i, SHADED)), clue: k });
    }
    return out;
  },
  clueTight(P, st, cx) {
    const out = [];
    for (const k of cx.get('nearClues')) {          // (a box next to an open cell takes it out of the runs, so the clues of cells beside a new box count too)
      const cl = P.clues[k];
      if (P.lo[k] < 2 || cl.region || cl.koburin) continue;
      let boxes = 0, run = [];
      const runs = [];
      for (const i of P.rays[k]) {
        if (st.cell[i] === SHADED) boxes++;
        if (st.cell[i] === UNKNOWN && !touchesShadedAt(P, st, i)) {
          if (run.length && !adjacentCells(P, run[run.length - 1], i)) { runs.push(run); run = []; }
          run.push(i);
        } else { if (run.length) runs.push(run); run = []; }
      }
      if (run.length) runs.push(run);
      const need = P.lo[k] - boxes;
      if (need < 2 || !runs.length || runs.some((r) => r.length % 2 === 0)) continue;
      if (runs.reduce((a, r) => a + (r.length + 1) / 2, 0) !== need) continue;
      out.push({ sets: runs.flatMap((r) => r.map((i, q) => (q % 2 === 0 ? cSet(i, SHADED) : cSet(i, LOOP)))), clue: k });
    }
    return out;
  },
  deadEnd(P, st, cx) {
    const out = [];
    for (const i of cx.get('region')) if (st.cell[i] === UNKNOWN && exits(P, st, i) < 2) out.push({ sets: [cSet(i, SHADED)] });
    return out;
  },
  forcedExits(P, st, cx) {
    const out = [];
    for (const i of cx.get('region')) {
      if (st.cell[i] !== LOOP || exits(P, st, i) !== 2) continue;
      const sets = [];
      for (let d = 0; d < 4; d++) {
        const x = P.ed[i * 4 + d];
        if (x < 0 || st.e[x] !== E_UNKNOWN || st.cell[P.nb[i * 4 + d]] === SHADED) continue;
        if (onCount(P, st, P.nb[i * 4 + d]) >= 2) continue;
        sets.push(eSet(x, E_ON));
      }
      if (sets.length) out.push({ sets, src: i });
    }
    return out;
  },
};

// ---------------------------------------------------------------- following a hypothesis
/** hyp: [['c', i, v]...]. forbid: Set of fact keys that may not be derived by a non-free rule. contr: the contradiction to look for (easy by default).
 *  Returns { ok (a contradiction was reached), facts (the derived cells and segments, in order), steps, state }. */
export function run(P, st, hyp, forbid = null, maxFacts = 80, contr = easyContradiction) {
  const incr = contr === easyContradiction;   // the incremental check needs a state that had no easy contradiction before `pend` was applied
  const s2 = cloneState(st); applySets(s2, hyp);
  const facts = [], gate = new Array(RUN_IDS.length).fill(kindsOf(hyp)), cx = new Ctx(P); cx.add(hyp);
  let steps = 0, pend = hyp;
  for (let g = 0; g < 400; g++) {
    if (incr ? easyContradictionAfter(P, s2, pend) : contr(P, s2)) return { ok: true, facts, steps, state: s2 };
    let fired = false;
    for (let ri = 0; ri < RUN_IDS.length; ri++) {
      if (!(gate[ri] & RUN_DEP[ri])) continue;
      const id = RUN_IDS[ri];
      const fs = LOCAL[id](P, s2, cx);
      const sets = [];
      for (const f of fs) for (const t of f.sets) {
        if ((t[0] === 'c' ? s2.cell : s2.e)[t[1]] === t[2]) continue;
        if (!FREE.has(id) && forbid && forbid.has(key(...t))) continue;
        if (f.clue !== undefined) t.clue = f.clue;      // (the clue that made it: the explanation names it)
        if (f.src !== undefined) t.src = f.src;         // (the cell that forced it: channel continuity & phrasing)
        sets.push(t);
      }
      if (!sets.length) { gate[ri] = 0; continue; }
      const ok = applySets(s2, sets);
      pend = sets;
      cx.add(sets);
      { const m = kindsOf(sets); for (let q = 0; q < gate.length; q++) gate[q] |= m; }
      if (!FREE.has(id)) { steps++; for (const t of sets) facts.push({ k: t[0], i: t[1], v: t[2], rule: id, step: steps, clue: t.clue, src: t.src }); }
      if (!ok) return { ok: true, facts, steps, state: s2 };
      if (facts.length > maxFacts) return { ok: false, facts, steps, state: s2 };
      fired = true; break;
    }
    if (!fired) return { ok: false, facts, steps, state: s2 };
  }
  return { ok: false, facts, steps, state: s2 };
}

/** The scan run for one hypothesis: follow it with the easy rules up to maxRaw facts. Returns { ok: true, area: false, facts } on an easy contradiction,
 *  null if none comes and no area argument can be made; with deferArea, { ok: false, areaState } instead: the state the area argument would be checked on
 *  (the state at the start of the last generation that began with at most areaFacts facts), for a caller that may never need it. (A full contradiction
 *  only ever gets truer as facts are added, so checking the last such state is enough to know whether an area argument exists at all.) */
export function scan(P, st, hyp, maxRaw = MAX_RAW, areaFacts = AREA_FACTS, deferArea = false, perGeneration = false) {
  const s2 = cloneState(st);
  applySets(s2, hyp);
  const facts = []; let last = null, crossed = false, areaAt = -1;
  const finish = () => {
    if (perGeneration) return areaAt >= 0 ? { ok: true, area: true, facts: facts.slice(0, areaAt) } : null;
    const l = crossed ? last : s2;
    if (deferArea) return { ok: false, areaState: l };
    return fullContradiction(P, l) ? scan(P, st, hyp, maxRaw, areaFacts, false, true) : null;
  };
  const gate = new Array(RUN_IDS.length).fill(kindsOf(hyp));   // the position was at a fixed point of these rules before the hypothesis
  const cx = new Ctx(P); cx.unordered = true; cx.add(hyp);   // everything added so far (the scan only counts what the rules find, so their order does not matter)
  let pend = hyp;   // what changed since the last check: the state before it had no easy contradiction
  for (let g = 0; g < 400; g++) {
    if (easyContradictionAfter(P, s2, pend)) return { ok: true, area: false, facts };
    if (perGeneration && areaAt < 0 && facts.length <= areaFacts && fullContradiction(P, s2)) areaAt = facts.length;
    let fired = false;
    for (let ri = 0; ri < RUN_IDS.length; ri++) {
      if (!(gate[ri] & RUN_DEP[ri])) continue;
      const id = RUN_IDS[ri];
      const sets = [];
      for (const f of LOCAL[id](P, s2, cx)) for (const t of f.sets) {
        if ((t[0] === 'c' ? s2.cell : s2.e)[t[1]] === t[2]) continue;
        sets.push(t);
      }
      if (!sets.length) { gate[ri] = 0; continue; }
      const free = FREE.has(id);
      if (!free && !crossed && facts.length <= areaFacts && facts.length + sets.length > areaFacts) { crossed = true; last = cloneState(s2); }
      const ok = applySets(s2, sets);
      pend = sets;
      cx.add(sets);
      { const m = kindsOf(sets); for (let q = 0; q < gate.length; q++) gate[q] |= m; }
      if (!free) for (const t of sets) facts.push({ k: t[0], i: t[1], v: t[2], rule: id });
      if (!ok) return { ok: true, area: false, facts };
      if (facts.length > maxRaw) return finish();
      fired = true; break;
    }
    if (!fired) break;
  }
  return finish();
}

/** Prune by ablation: forbid each derived fact in turn; if the contradiction still follows, it was not needed.
 *  Orders 0 and 1 run cost-monotone ablation (never sabotaging a cleaner proof into a higher-cost detour); remaining orders run
 *  unrestricted shuffled ablation to explore alternative shorter routes. The globally cheapest result (including `first`) is kept.
 *  Returns { raw, n, nE, nB, nD (the lines, boxes and dots the pruned chain needs), steps, facts, forbid, cls } or null. */
export function pruned(P, st, hyp, contr = easyContradiction) {
  const first = run(P, st, hyp, null, 80, contr);
  if (!first.ok) return null;
  const allowArea = contr !== easyContradiction;
  const hypCell = hyp[0][1], hypPol = hyp[0][2];
  const scoreRun = (r, forbidSet) => {
    const facts = [...new Map(r.facts.map((f) => [key(f.k, f.i, f.v), f])).values()];     // a line forced from both ends counts once
    const nE = facts.filter((f) => f.k === 'e').length, nB = facts.filter((f) => f.k === 'c' && f.v === SHADED).length, nD = facts.filter((f) => f.k === 'c' && f.v === LOOP).length;
    const cls = classifyImagine(P, hypCell, hypPol, facts, r.state, allowArea);
    return { cost: cls.cost, pr: { raw: first.facts.length, n: facts.length, nE, nB, nD, steps: r.steps, facts, forbid: [...forbidSet], cls } };
  };
  let best = scoreRun(first, new Set()), seed = 12345;
  const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let o = 0; o < TRIM_ORDERS; o++) {
    const monotone = o < 2;
    let r = first, curCost = best.cost;
    const forbid = new Set(), needed = new Set();
    for (;;) {
      const open = r.facts.map((f) => key(f.k, f.i, f.v)).filter((k) => !needed.has(k));
      if (!open.length) break;
      const kk = open[o === 0 ? open.length - 1 : o === 1 ? 0 : rnd(open.length)];
      forbid.add(kk);
      const t = run(P, st, hyp, forbid, 80, contr);
      if (t.ok) {
        if (monotone) {
          const ts = scoreRun(t, forbid);
          if (ts.cost <= curCost) { r = t; curCost = ts.cost; if (ts.cost < best.cost) best = ts; }
          else { forbid.delete(kk); needed.add(kk); }
        } else {
          r = t;
        }
      } else {
        forbid.delete(kk); needed.add(kk);
      }
    }
    const cand = scoreRun(r, forbid);
    if (cand.cost < best.cost) best = cand;
  }
  return best.pr;
}

// ---------------------------------------------------------------- the search
const counted = (P) => {            // the cells some clue counts (a dot can only matter there)
  if (P._countedByClue) return P._countedByClue;
  const c = new Uint8Array(P.N);
  P.clues.forEach((cl, k) => { if (cl.n >= 0) for (const i of P.rays[k]) c[i] = 1; });
  return (P._countedByClue = c);
};

/**
 * The cheapest imagined box or dot that ends in a contradiction, from the position `st` (which must be one the easy rules have nothing more to do in):
 * { cell, pol (SHADED: a box was imagined, so the cell is a dot; LOOP: a dot was imagined, so it is a box), cost, area, pr (see pruned) } or null.
 * Ties go to the box.
 */
export function bestImagine(P, st, { maxCand = MAX_CAND, maxRaw = MAX_RAW } = {}) {
  const cnt = counted(P), cands = [], pending = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    for (const pol of [SHADED, LOOP]) {
      if (pol === LOOP && !cnt[i]) continue;
      const r = scan(P, st, [['c', i, pol]], maxRaw, AREA_FACTS, true);
      if (r === null) continue;
      if (r.ok) cands.push({ cell: i, pol, area: false, rawE: r.facts.filter((f) => f.k === 'e').length, raw: r.facts.length });
      else if (r.areaState) pending.push({ cell: i, pol, state: r.areaState });
    }
  }
  const consider = (list, limit) => {
    list.sort((a, b) => a.area - b.area || a.rawE - b.rawE || a.raw - b.raw || (a.pol === SHADED ? -1 : 1));
    for (const c of list.slice(0, limit)) {
      const pr = pruned(P, st, [['c', c.cell, c.pol]], c.area ? fullContradiction : undefined);
      if (!pr) continue;
      const cost = pr.cls.cost;
      const area = !!(pr.cls.broke && pr.cls.broke.kind === 'area');
      if (!best || cost < best.cost || (cost === best.cost && c.pol === SHADED && best.pol !== SHADED)) {
        best = { cell: c.cell, pol: c.pol, cost, pr, area, cls: pr.cls, cands: cands.length };
      }
    }
  };
  let best = null;
  consider(cands, maxCand);
  // Check area contradictions (cut-off / odd open ends) whenever fewer than maxCand easy chains existed OR the best easy chain is Expert
  // (so a compact Hard parity/chokepoint area contradiction beats a tangled Expert supposition chain).
  if (pending.length && (cands.length < maxCand || !best || best.cls.tier === 'Expert')) {
    const areaCands = [];
    for (const q of pending) {
      if (!fullContradiction(P, q.state)) continue;
      const r = scan(P, st, [['c', q.cell, q.pol]], maxRaw, AREA_FACTS, false, true);
      if (r && r.ok) areaCands.push({ cell: q.cell, pol: q.pol, area: true, rawE: r.facts.filter((f) => f.k === 'e').length, raw: r.facts.length });
    }
    if (areaCands.length) {
      cands.push(...areaCands);
      consider(areaCands, maxCand);
    }
  }
  return best;
}

/** Follow a found chain again from `st` (for the explanation): { state (where the contradiction shows), facts }. `info` is a firing's info from the rule. */
export function replayImagine(P, st, info) {
  const forbid = new Set(info.forbid);
  const r = run(P, st, [['c', info.cell, info.hyp === 'box' ? SHADED : LOOP]], forbid, 80, info.area ? fullContradiction : easyContradiction);
  return { state: r.state, facts: r.facts, ok: r.ok };
}
