// The Hint button on hex boards. The human-style rules (rating.js, explain.js) are written for square boards, so a hex hint is the machine's own
// reasoning, the same two kinds of step the generator uses to promise a hex puzzle can be solved without guessing (js/generator_hex.js):
//
//   * 'forced': marks that follow from the position by propagation alone (the arrows' counts, the loop's degree, boxes never touching, no early
//     close); at most MAX_FORCED of them, the ones nearest the first
//   * 'imagine': nothing is forced directly, so one cell where imagining a box (or a dot) makes the position impossible; the mark that must be
//     right instead, and the lines the imagined box would have forced (the contradiction is found by propagation)
//
// Pure (no DOM). Marks the player can make are boxes, dots and loop segments: a fact that only rules a segment out has nothing to mark, so it is
// never a step by itself.
import { cloneState, initialState, propagate, checkSolved, cellName, UNKNOWN, SHADED, LOOP, E_UNKNOWN, E_ON, E_OFF } from './logic.js';
import { explainImagine } from './hexwhy.js';
import { formatSharedRule, andList } from './explain.js';
import { tierOfLines, whatIfCost, scoreSteps, TIERS } from './rating.js';
import { onCount, segmentCounts, oddOpenGroup } from './rules/position.js';
import { chokepointCheck } from './rules/areas.js';
import {
  regionPlacements, regionTight, dominoBlocks, dominoExit, koburinDiff,
  regionBlocks, regionExit, regionLoopExit,
} from './rules/ranges.js';

export { oddOpenGroup as oddOpenGroupHex } from './rules/position.js';
export { chokepointCheck as chokepointCheckHex } from './rules/areas.js';

const MAX_FORCED = 8;

/** The cells and loop segments that `after` decides and `before` did not (only what can be marked: a box, a dot, a segment). */
function newFacts(P, before, after) {
  const shaded = [], loop = [], segOn = [];
  for (let i = 0; i < P.N; i++) if (before.cell[i] === UNKNOWN && after.cell[i] === SHADED) shaded.push(i); else if (before.cell[i] === UNKNOWN && after.cell[i] === LOOP) loop.push(i);
  for (let x = 0; x < P.numEdges; x++) if (before.e[x] === E_UNKNOWN && after.e[x] === E_ON) segOn.push(x);
  return { shaded, loop, segOn };
}

/** Paths of drawn segments: `closesEarly(a, b)` says a segment from a to b would join the two ends of one path while loop cells lie elsewhere. */
function pathsOf(P, st) {
  const parent = Int32Array.from({ length: P.N }, (_, i) => i);
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const touched = new Uint8Array(P.N);
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_ON) continue;
    touched[P.edgeA[x]] = touched[P.edgeB[x]] = 1;
    const a = find(P.edgeA[x]), b = find(P.edgeB[x]); if (a !== b) parent[a] = b;
  }
  let total = 0; const size = new Map();
  for (let i = 0; i < P.N; i++) if (st.cell[i] === LOOP || touched[i]) { total++; const r = find(i); size.set(r, (size.get(r) || 0) + 1); }
  return { closesEarly: (a, b) => touched[a] && touched[b] && find(a) === find(b) && size.get(find(a)) < total };
}

/**
 * Why the loop cannot step from cell i in direction d: null if it can (or already does), else 'edge' (board edge or clue cell), 'box',
 * 'off' (the segment is ruled out), 'full' (the neighbour already has two lines) or 'closes' (the segment would close the loop early).
 */
function blocked(P, st, paths, i, d) {
  const j = P.nb[i * P.K + d], x = P.ed[i * P.K + d];
  if (j < 0 || x < 0 || P.clueAt[j] >= 0) return 'edge';
  if (st.e[x] === E_ON) return null;
  if (st.cell[j] === SHADED) return 'box';
  if (st.e[x] === E_OFF) return 'off';
  if (onCount(P, st, j) >= 2) return 'full';
  if (paths.closesEarly(i, j)) return 'closes';
  return null;
}

/**
 * A step a person can follow in one look, with its reason: the first of these rules that has something to mark (on `base`, where a cell a segment
 * touches already counts as on the loop):
 *   arrow-done   an arrow has all its boxes: the other cells on its line are dots
 *   arrow-full   an arrow needs as many boxes as it has open cells left: they are all boxes
 *   next-to-box  a box's neighbours are dots (boxes never touch)
 *   no-room      an undecided cell with fewer than two neighbours the loop could use is a box
 *   two-exits    a loop cell that has only two neighbours left must connect to both
 * A neighbour the loop cannot use is a box, the edge or a clue, one that already has two lines, or one a segment to would close the loop early
 * (`blocked`); the last two are named in the hint. These cover everything propagation does, so every hint names its rule (since 2026-12-07:
 * before, about one hex hint in eight was an unexplained "forced" batch).
 */
function directStep(P, base) {
  const cellOfArrow = (k) => P.clues[k].r * P.cols + P.clues[k].c;
  const step = (rule, why, marks) => ({
    kind: 'rule', rule, why,
    shaded: marks.shaded || [], loop: marks.loop || [], segOn: marks.segOn || [],
    focus: marks.focus || [], clue: marks.clue || [], range: marks.range || [],
    problem: marks.problem || [], path: marks.path || [], chain: [],
  });
  for (let k = 0; k < P.clues.length; k++) {
    const cl = P.clues[k];
    if (cl.n < 0) continue;
    const ray = P.rays[k], open = ray.filter((i) => base.cell[i] === UNKNOWN), have = ray.filter((i) => base.cell[i] === SHADED).length;
    if (!open.length) continue;
    if (have === cl.n) return step('arrow-done', { arrow: cellOfArrow(k), n: cl.n, cells: open, region: !!cl.region, koburin: !!cl.koburin }, { loop: open, clue: [cellOfArrow(k)], range: ray });
    if (have + open.length === cl.n) return step('arrow-full', { arrow: cellOfArrow(k), n: cl.n, cells: open, region: !!cl.region, koburin: !!cl.koburin }, { shaded: open, clue: [cellOfArrow(k)], range: ray });
  }
  for (let i = 0; i < P.N; i++) {
    if (base.cell[i] !== SHADED) continue;
    const next = [];
    for (let d = 0; d < P.K; d++) { const j = P.nb[i * P.K + d]; if (j >= 0 && base.cell[j] === UNKNOWN) next.push(j); }
    if (next.length) return step('next-to-box', { cell: i, cells: next }, { loop: next, focus: [i] });
  }
  const paths = pathsOf(P, base);
  // the ways out of i, and the neighbours it cannot use for a reason worth naming (one with two lines already, or one that would close the loop)
  const waysOut = (i) => {
    const exits = [], full = [], closes = [];
    for (let d = 0; d < P.K; d++) {
      const why = blocked(P, base, paths, i, d);
      if (!why) exits.push(d); else if (why === 'full') full.push(P.nb[i * P.K + d]); else if (why === 'closes') closes.push(P.nb[i * P.K + d]);
    }
    return { exits, full, closes };
  };
  for (let i = 0; i < P.N; i++) {
    if (base.cell[i] !== UNKNOWN || P.clueAt[i] >= 0) continue;
    const w = waysOut(i);
    if (w.exits.length < 2) return step('no-room', { cell: i, full: w.full, closes: w.closes }, { shaded: [i], focus: [i] });
  }
  for (let i = 0; i < P.N; i++) {
    if (base.cell[i] !== LOOP) continue;
    const w = waysOut(i);
    if (w.exits.length !== 2) continue;
    const need = w.exits.filter((d) => base.e[P.ed[i * P.K + d]] === E_UNKNOWN).map((d) => P.ed[i * P.K + d]);
    if (need.length) return step('two-exits', { cell: i, cells: w.exits.map((d) => P.nb[i * P.K + d]), full: w.full, closes: w.closes }, { segOn: need, focus: [i] });
  }
  if (P.regional || P.koburin) return hexRegionalStep(P, base, step);
  return null;
}

const HEX_RULE_META = {
  'next-to-box': { tier: 'Beginner', weight: 1 },
  'arrow-done': { tier: 'Beginner', weight: 2 },
  'arrow-full': { tier: 'Beginner', weight: 2 },
  'region-tight': { tier: 'Beginner', weight: 3 },
  'no-room': { tier: 'Beginner', weight: 4 },
  'two-exits': { tier: 'Beginner', weight: 4 },
  'domino-blocks': { tier: 'Beginner', weight: 6 },
  'domino-exit': { tier: 'Beginner', weight: 6 },
  'region-placements': { tier: 'Medium', weight: 12 },
  'koburin-diff': { tier: 'Medium', weight: 14 },
  'region-blocks': { tier: 'Medium', weight: 15 },
  'region-exit': { tier: 'Medium', weight: 16 },
  'region-loop-exit': { tier: 'Medium', weight: 18 },
  chokepoint: { tier: 'Hard', weight: 38 },
  'parity-pocket': { tier: 'Hard', weight: 40 },
};

/** Adapt a firing from the shared grid-agnostic rules (js/rules/ranges.js) into hexNextStep's step shape. */
function adaptRangeFiring(P, ruleId, f, step) {
  const { sets, info } = f;
  const cellOf = (k) => P.clues[k].r * P.cols + P.clues[k].c;
  const shaded = [], loop = [], segOn = [];
  for (const [kind, idx, v] of sets) {
    if (kind === 'c') (v === SHADED ? shaded : loop).push(idx);
    else if (v === E_ON) segOn.push(idx);
  }
  if (ruleId === 'koburin-diff') {
    const { clue: hi, other: lo, boxes, dots, diff, cells } = info;
    return step('koburin-diff', {
      arrowHi: cellOf(hi), nHi: P.clues[hi].n, arrowLo: cellOf(lo), nLo: P.clues[lo].n,
      boxes, dots, diff, koburin: true,
    }, { shaded: boxes, loop: dots, clue: [cellOf(hi), cellOf(lo)], range: cells });
  }
  const k = info.clue, cl = P.clues[k], common = { arrow: cellOf(k), n: cl.n, region: !!cl.region, koburin: !!cl.koburin };
  if (ruleId === 'region-tight') {
    return step(ruleId, { ...common, need: info.need, shaded, loop }, { shaded, loop, clue: [cellOf(k)], range: P.rays[k] });
  }
  if (ruleId === 'domino-blocks' || ruleId === 'region-blocks') {
    return step(ruleId, { ...common, need: info.need, cell: info.cell, touch: info.touch }, { loop, focus: [info.cell], clue: [cellOf(k)], range: P.rays[k], problem: info.touch });
  }
  if (ruleId === 'domino-exit' || ruleId === 'region-exit') {
    if (info.rem.length < 2) {
      return step(ruleId, { ...common, cell: info.cell, forcedNb: info.forcedNb, rem: info.rem }, { shaded, focus: [info.cell], clue: [cellOf(k)], range: P.rays[k], problem: info.forcedNb });
    }
    return step(ruleId, { ...common, cell: info.cell, forcedNb: info.forcedNb, rem: info.rem, loop }, { loop, focus: loop, clue: [cellOf(k)], range: P.rays[k], problem: [info.cell] });
  }
  if (ruleId === 'region-loop-exit') {
    return step(ruleId, { ...common, cell: info.cell, inR: info.inR, outR: info.outR, maxInR: info.maxInR }, { segOn, focus: [info.cell], clue: [cellOf(k)], range: P.rays[k], problem: info.inR });
  }
  return null;
}

/** Human-style regional & Koburin rules for hex boards (K = 6), delegating to the shared rules in js/rules/ranges.js:
 *  Beginner: region-tight, domino-blocks, domino-exit
 *  Medium:   region-placements, koburin-diff, region-blocks, region-exit, region-loop-exit */
function hexRegionalStep(P, base, step) {
  const first = (id, fn) => { const fs = fn(P, base); return fs.length ? adaptRangeFiring(P, id, fs[0], step) : null; };
  // 1-2. Beginner: region-tight, domino-blocks, domino-exit
  let hit = first('region-tight', regionTight) || first('domino-blocks', dominoBlocks) || first('domino-exit', dominoExit);
  if (hit) return hit;
  // 3. Medium: region-placements (cells shaded in all valid placements or in none)
  for (let k = 0; k < P.clues.length; k++) {
    const cl = P.clues[k];
    if (cl.n < 0 || (!cl.region && !cl.koburin)) continue;
    const rs = regionPlacements(P, base, P.rays[k], P.lo[k], P.hi[k], 18);
    if (!rs || rs.empty || rs.lo < 1) continue;
    const shaded = [], loop = [];
    for (let q = 0; q < rs.elig.length; q++) {
      const bit = 1 << q;
      let cnt = 0;
      for (const s of rs.sols) if (s & bit) cnt++;
      if (cnt === rs.sols.length) shaded.push(rs.elig[q]);
      else if (cnt === 0) loop.push(rs.elig[q]);
    }
    if (shaded.length || loop.length) {
      const arrow = cl.r * P.cols + cl.c;
      return step('region-placements', { arrow, n: cl.n, shaded, loop, region: !!cl.region, koburin: !!cl.koburin }, { shaded, loop, clue: [arrow], range: P.rays[k] });
    }
  }
  // 4-6. Medium: koburin-diff, region-blocks, region-exit, region-loop-exit
  return first('koburin-diff', koburinDiff) || first('region-blocks', regionBlocks) || first('region-exit', regionExit) || first('region-loop-exit', regionLoopExit);
}

const HEX_CHOKE_AREA = 12;
const HEX_POCKET_AREA = 10;
const HEX_POCKET_ENDS = 3;

/** Hard structural rules on hex (K = 6): chokepoint (compact cut-off <= 12 hexes) and parity-pocket (<= 3 open ends, <= 10 hexes). */
export function hexStructuralStep(P, base) {
  const step = (rule, why, marks) => ({
    kind: 'rule', rule, why,
    shaded: marks.shaded || [], loop: marks.loop || [], segOn: marks.segOn || [],
    focus: marks.focus || [], clue: marks.clue || [], range: marks.range || [],
    problem: marks.problem || [], path: marks.path || [], chain: [],
  });
  const onc = segmentCounts(P, base);
  const probe = cloneState(base);
  const savedEdges = [];

  // 1. chokepoint (Hard 38): try ruling out an edge touching the loop, or shading an open cell
  let bestChoke = null;
  for (let x = 0; x < P.numEdges; x++) {
    const a = P.edgeA[x];
    if (a < 0 || base.e[x] !== E_UNKNOWN) continue;
    const b = P.edgeB[x];
    if (P.clueAt[a] >= 0 || P.clueAt[b] >= 0 || base.cell[a] === SHADED || base.cell[b] === SHADED) continue;
    if (base.cell[a] !== LOOP && base.cell[b] !== LOOP && !onc[a] && !onc[b]) continue;
    probe.e[x] = E_OFF;
    const c = chokepointCheck(P, probe);
    probe.e[x] = E_UNKNOWN;
    if (c && c.part.length <= HEX_CHOKE_AREA && (!bestChoke || c.part.length < bestChoke.c.part.length)) {
      bestChoke = { kind: 'edge', x, a, b, c };
    }
  }
  for (let i = 0; i < P.N; i++) {
    if (P.clueAt[i] >= 0 || base.cell[i] !== UNKNOWN) continue;
    probe.cell[i] = SHADED;
    savedEdges.length = 0;
    for (let d = 0; d < P.K; d++) { const x = P.ed[i * P.K + d]; if (x >= 0 && probe.e[x] === E_UNKNOWN) { probe.e[x] = E_OFF; savedEdges.push(x); } }
    const c = chokepointCheck(P, probe);
    probe.cell[i] = UNKNOWN;
    for (const x of savedEdges) probe.e[x] = E_UNKNOWN;
    if (c && c.part.length <= HEX_CHOKE_AREA && (!bestChoke || c.part.length < bestChoke.c.part.length)) {
      bestChoke = { kind: 'cell', i, c };
    }
  }
  if (bestChoke) {
    const { c } = bestChoke;
    const problem = c.cut >= 0 ? [c.cut] : [];
    const path = c.samePath && c.trapEnds?.length ? c.trapEnds : [];
    if (bestChoke.kind === 'edge') {
      return step('chokepoint', { edge: bestChoke.x, a: bestChoke.a, b: bestChoke.b, cut: c.cut, part: c.part, samePath: c.samePath, trapEnds: c.trapEnds },
        { segOn: [bestChoke.x], focus: [bestChoke.a, bestChoke.b], range: c.part, problem, path });
    }
    return step('chokepoint', { cell: bestChoke.i, cut: c.cut, part: c.part, samePath: c.samePath, trapEnds: c.trapEnds },
      { loop: [bestChoke.i], focus: [bestChoke.i], range: c.part, problem, path });
  }

  // 2. parity-pocket (Hard 40): shading a cell or removing an edge cuts off a small pocket with an odd number of open ends
  let bestParity = null;
  for (let i = 0; i < P.N; i++) {
    if (P.clueAt[i] >= 0 || base.cell[i] !== UNKNOWN) continue;
    probe.cell[i] = SHADED;
    const g = oddOpenGroup(P, probe);
    probe.cell[i] = UNKNOWN;
    if (g && g.ends.length <= HEX_POCKET_ENDS && g.area <= HEX_POCKET_AREA && (!bestParity || g.area < bestParity.g.area)) {
      bestParity = { kind: 'cell', i, g };
    }
  }
  for (let x = 0; x < P.numEdges; x++) {
    const a = P.edgeA[x];
    if (a < 0 || base.e[x] !== E_UNKNOWN) continue;
    const b = P.edgeB[x];
    if (P.clueAt[a] >= 0 || P.clueAt[b] >= 0 || base.cell[a] === SHADED || base.cell[b] === SHADED) continue;
    if (base.cell[a] !== LOOP && base.cell[b] !== LOOP && !onc[a] && !onc[b]) continue;
    probe.e[x] = E_OFF;
    const g = oddOpenGroup(P, probe);
    probe.e[x] = E_UNKNOWN;
    if (g && g.ends.length <= HEX_POCKET_ENDS && g.area <= HEX_POCKET_AREA && (!bestParity || g.area < bestParity.g.area)) {
      bestParity = { kind: 'edge', x, a, b, g };
    }
  }
  if (bestParity) {
    const { g } = bestParity;
    if (bestParity.kind === 'cell') {
      return step('parity-pocket', { cell: bestParity.i, ends: g.ends, area: g.area, cells: g.cells },
        { loop: [bestParity.i], focus: [bestParity.i], range: g.cells, path: g.ends });
    }
    return step('parity-pocket', { edge: bestParity.x, a: bestParity.a, b: bestParity.b, ends: g.ends, area: g.area, cells: g.cells },
      { segOn: [bestParity.x], focus: [bestParity.a, bestParity.b], range: g.cells, path: g.ends });
  }
  return null;
}

/** The cell nearest to `from` first (by hex distance on the board's own grid, good enough for choosing a neighbourhood). */
function byDistance(P, from, cells) {
  const at = (i) => { const r = (i / P.cols) | 0, c = i % P.cols; return [c + (r & 1) * 0.5, r * 0.866]; };
  const [fx, fy] = at(from);
  return cells.slice().sort((a, b) => { const [ax, ay] = at(a), [bx, by] = at(b); return Math.hypot(ax - fx, ay - fy) - Math.hypot(bx - fx, by - fy); });
}

/** The cell a fact is about (a segment: its first end). */
const cellOf = (P, fact) => (fact.cell >= 0 ? fact.cell : P.edgeA[fact.edge]);

/**
 * The next step from the position `st` (a solver state: the player's boxes, dots and segments), or null if there is none (solved, or stuck for
 * the machine, or the position is contradictory). Returns
 *   { kind: 'rule', rule, why, shaded, loop, segOn, focus, clue, range }   (one concrete rule with its reason: see directStep)
 *   { kind: 'forced', shaded, loop, segOn, focus: [cells], chain: [] }   (several marks that follow together, no single rule)
 *   { kind: 'imagine', imagined: 'box' | 'dot' | 'gap', focus: [cell] (a gap: the segment's two cells), shaded, loop, segOn, chain: [segments] }
 */
export function hexNextStep(P, st) {
  // a cell a segment touches is on the loop already (the player has drawn it): nothing to mark there
  const base = cloneState(st);
  for (let x = 0; x < P.numEdges; x++) if (base.e[x] === E_ON) { for (const i of [P.edgeA[x], P.edgeB[x]]) if (base.cell[i] === UNKNOWN) base.cell[i] = LOOP; }
  const t = cloneState(base);
  if (!propagate(P, t)) return null;
  const direct = directStep(P, base);
  if (direct) return direct;
  let triedStruct = false;
  // `t` is the position with everything propagation (and the unmarkable segment-off lookaheads below) has settled; the loop ends when a step shows
  for (let round = 0; round <= P.numEdges; round++) {
    if (round > 0 && !propagate(P, t)) return null;
    const f = newFacts(P, base, t);
    const all = [...f.shaded.map((i) => ({ cell: i, edge: -1, v: 's' })), ...f.loop.map((i) => ({ cell: i, edge: -1, v: 'l' })), ...f.segOn.map((x) => ({ cell: -1, edge: x, v: 'e' }))];
    if (all.length) {
      // the facts near the first one: a hint is one place to look, not the whole board
      const order = byDistance(P, cellOf(P, all[0]), all.map((a) => cellOf(P, a)));
      const keep = new Set(), picked = [];
      for (const c of order) for (const a of all) if (!keep.has(a) && cellOf(P, a) === c && picked.length < MAX_FORCED) { keep.add(a); picked.push(a); }
      return {
        kind: 'forced',
        shaded: picked.filter((a) => a.v === 's').map((a) => a.cell), loop: picked.filter((a) => a.v === 'l').map((a) => a.cell), segOn: picked.filter((a) => a.v === 'e').map((a) => a.edge),
        focus: [], chain: [], total: all.length,
      };
    }
    // nothing is forced directly: imagine a value in an undecided cell, and see which one cannot be right (the one with the shortest story first)
    let best = null;
    const nameOf = (i) => cellName(P, i);
    const chainOf = (apply) => {                                       // what the imagined mark forces before the contradiction shows (a failed propagate keeps what it set)
      const v = cloneState(t); apply(v); propagate(P, v);
      const chain = [];
      for (let x = 0; x < P.numEdges; x++) if (t.e[x] === E_UNKNOWN && v.e[x] === E_ON) chain.push(x);
      return chain;
    };
    for (let i = 0; i < P.N; i++) {
      if (t.cell[i] !== UNKNOWN) continue;
      for (const [imagined, value, other] of [['box', SHADED, LOOP], ['dot', LOOP, SHADED]]) {
        const u = cloneState(t);
        u.cell[i] = value;
        if (propagate(P, u)) continue;                                 // no contradiction: this one cannot be ruled out here
        // the story of the contradiction (js/hexwhy.js); easiest effort first (then fewest steps and lines), with plain "can no longer be completed" as fallback
        const explain = explainImagine(P, base, { kind: 'cell', i, v: value }, nameOf);
        const chain = explain ? explain.chain : chainOf((v) => { v.cell[i] = value; });
        const size = explain ? explain.steps : 99;
        const effort = explain ? imagineEffort(explain, chain.length) : chain.length + 99;
        if (!best || effort < best.effort || (effort === best.effort && (size < best.size || (size === best.size && chain.length < best.chain.length)))) {
          best = { kind: 'imagine', imagined, focus: [i], chain, explain, size, effort, shaded: other === SHADED ? [i] : [], loop: other === LOOP ? [i] : [], segOn: [] };
          if (effort === 0 && size === 0 && chain.length === 0) break;
        }
      }
      if (best && best.effort === 0 && best.size === 0 && best.chain.length === 0) break;
    }
    if (best && best.effort <= 1) return best;
    // Before Hard/Expert imagine chains, try Hard structural hex rules (chokepoint & parity-pocket), mirroring square rating.js
    if (round === 0 && !triedStruct) {
      triedStruct = true;
      const struct = hexStructuralStep(P, base);
      if (struct) return struct;
    }
    if (best) return best;
    // a segment: imagining it missing and failing means it is there (a step); imagining it there and failing only rules it out (nothing to mark: keep it and go round again)
    let progress = false;
    for (let x = 0; x < P.numEdges; x++) {
      const a = P.edgeA[x];
      if (a < 0 || t.e[x] !== E_UNKNOWN || t.cell[a] === SHADED || t.cell[P.edgeB[x]] === SHADED || P.clueAt[a] >= 0 || P.clueAt[P.edgeB[x]] >= 0) continue;
      const off = cloneState(t); off.e[x] = E_OFF;
      if (!propagate(P, off)) {
        const explain = explainImagine(P, base, { kind: 'edge', x, v: E_OFF }, nameOf);
        const chain = explain ? explain.chain : chainOf((v) => { v.e[x] = E_OFF; });
        const size = explain ? explain.steps : 99;
        const effort = explain ? imagineEffort(explain, chain.length) : chain.length + 99;
        if (!best || effort < best.effort || (effort === best.effort && (size < best.size || (size === best.size && chain.length < best.chain.length)))) {
          best = { kind: 'imagine', imagined: 'gap', focus: [a, P.edgeB[x]], chain, explain, size, effort, shaded: [], loop: [], segOn: [x] };
        }
        continue;
      }
      if (best) continue;
      const on = cloneState(t); on.e[x] = E_ON;
      if (!propagate(P, on)) { t.e[x] = E_OFF; progress = true; }
    }
    if (best && best.effort <= 1) return best;
    // Before Hard/Expert imagine chains, try Hard structural hex rules (chokepoint & parity-pocket), mirroring square rating.js
    if (round === 0 && !triedStruct) {
      triedStruct = true;
      const struct = hexStructuralStep(P, base);
      if (struct) return struct;
    }
    if (best) return best;
    if (!progress) return null;
  }
  return null;
}

/** The text of a step, in the app's voice. `name(i)` is a cell's name ("C4"). */
export function describeHexStep(step, name) {
  const and = (cells) => andList(cells.map(name));
  // the neighbours closed for a reason a player might miss (a box, the edge and clue cells are plain to see)
  const because = (w) => {
    const parts = [];
    if (w.full?.length) parts.push(`${and(w.full)} ${w.full.length === 1 ? 'already has' : 'already have'} two lines`);
    if (w.closes?.length) parts.push(`a line to ${w.closes.length === 1 ? and(w.closes) : `${and(w.closes).replace(' and ', ' or ')}`} would close the loop early`);
    return parts.length ? ` (${parts.join('; ')})` : '';
  };
  if (step.kind === 'rule') {
    const w = step.why, noun = (n) => (n === 1 ? 'box' : 'boxes');
    const settled = (sh, lp) => [
      sh?.length ? `${and(sh)} ${sh.length === 1 ? 'is a box' : 'are boxes'}` : '',
      lp?.length ? `${and(lp)} ${lp.length === 1 ? 'is a dot' : 'are dots'}` : '',
    ].filter(Boolean).join(' and ');
    const who = w.region ? `region numbered ${w.n} (at ${name(w.arrow)})` : w.koburin ? `${w.n} clue at ${name(w.arrow)}` : `clue at ${name(w.arrow)}`;
    const where = w.region ? 'its region' : w.koburin ? 'the cells around it' : 'its line';
    const inWhere = w.region ? 'in its region' : w.koburin ? 'around it' : 'on its line';
    const SHARED_ID = {
      'region-tight': 'regionTight', 'region-placements': 'regionPlacements', 'koburin-diff': 'koburinDiff',
      'domino-blocks': 'dominoBlocks', 'region-blocks': 'regionBlocks', 'domino-exit': 'dominoExit',
      'region-exit': 'regionExit', 'region-loop-exit': 'regionLoopExit', chokepoint: 'chokepoint', 'parity-pocket': 'parityPocket',
    };
    const shared = SHARED_ID[step.rule];
    if (shared) {
      return formatSharedRule(shared, {
        N: name, who, koburin: !!w.koburin,
        settled: settled(w.shaded || w.boxes, w.loop || w.dots),
        need: w.need, cell: w.cell, touch: w.touch, forcedNb: w.forcedNb, rem: w.rem,
        inR: w.inR, outR: w.outR, maxInR: w.maxInR,
        hiName: w.arrowHi !== undefined ? `${w.nHi} clue at ${name(w.arrowHi)}` : '',
        loName: w.arrowLo !== undefined ? `${w.nLo} clue at ${name(w.arrowLo)}` : '',
        boxes: w.boxes, dots: w.dots, diff: w.diff,
        edgeText: w.a !== undefined ? `${name(w.a)} and ${name(w.b)}` : '',
        assumed: w.cell !== undefined ? 'shaded' : 'off', cut: w.cut, part: w.part, samePath: w.samePath, trapEnds: w.trapEnds,
        ends: w.ends, area: w.area, pocketEdge: true,
      });
    }
    switch (step.rule) {
      case 'arrow-done': return w.n === 0
        ? `The ${who} says 0 boxes ${inWhere}, so none of its cells can be a box: ${and(w.cells)} ${w.cells.length === 1 ? 'is a dot' : 'are dots'}.`
        : `The ${who} has all ${w.n} of its ${noun(w.n)} already, so the rest of ${where} cannot hold one: ${and(w.cells)} ${w.cells.length === 1 ? 'is a dot' : 'are dots'}.`;
      case 'arrow-full': return `The ${who} needs ${w.n} ${noun(w.n)} and has no more open cells ${inWhere} than that, so ${and(w.cells)} ${w.cells.length === 1 ? 'is a box' : 'are all boxes'}.`;
      case 'next-to-box': return `${name(w.cell)} is a box, and boxes never touch, so ${and(w.cells)} ${w.cells.length === 1 ? 'is a dot' : 'are dots'}.`;
      case 'no-room': return `${name(w.cell)} has fewer than two ways out${because(w)}, so the loop cannot pass through it: it is a box.`;
      default: return `${name(w.cell)} is on the loop and has only two ways out, ${and(w.cells)}${because(w)}: it uses both.`;
    }
  }
  if (step.kind === 'forced') {
    const n = step.shaded.length + step.loop.length + step.segOn.length;
    const list = (cells) => cells.map(name).join(', ');
    const parts = [];
    if (step.shaded.length) parts.push(`${step.shaded.length === 1 ? 'a box' : `${step.shaded.length} boxes`} (${list(step.shaded)})`);
    if (step.loop.length) parts.push(`${step.loop.length === 1 ? 'a dot' : `${step.loop.length} dots`} (${list(step.loop)})`);
    if (step.segOn.length) parts.push(`${step.segOn.length === 1 ? 'a line' : `${step.segOn.length} lines`}`);
    const more = step.total > n ? ` (${step.total - n} more follow after these)` : '';
    return `Together the clues' counts and the shape of the loop force ${parts.join(', ')}.${more}`;
  }
  if (step.explain) return step.explain.text;
  if (step.imagined === 'gap') return `Imagine no line between ${name(step.focus[0])} and ${name(step.focus[1])}: the position can no longer be completed. So the loop runs between them.`;
  const c = name(step.focus[0]);
  const want = step.shaded.length ? 'a box' : 'a dot';
  return `Imagine ${step.imagined === 'box' ? 'a box' : 'a dot'} at ${c}: the position can no longer be completed${step.chain.length ? ` (the dotted lines are what the ${step.imagined} would force)` : ''}. So ${c} must be ${want}.`;
}

/** Apply a step's marks to a position (a solver state). */
export function applyHexStep(st, step) {
  for (const i of step.shaded) st.cell[i] = SHADED;
  for (const i of step.loop) st.cell[i] = LOOP;
  for (const x of step.segOn) st.e[x] = E_ON;
}

/** Effective forced-line effort of an imagine step: forced lines, plus half the imagined boxes (rounded up) and any extra steps past two. */
export const imagineEffort = (explain, chainLen) =>
  chainLen + Math.ceil((explain?.imagined?.shaded?.length || 0) / 2) + Math.max(0, (explain?.steps || 0) - 2);

/** Tier label for a hex step returned by hexNextStep(), matching hexDifficulty(). */
export function hexStepTier(step) {
  if (step.kind === 'rule') return (HEX_RULE_META[step.rule] || { tier: 'Beginner' }).tier;
  if (step.kind === 'imagine') return step.explain ? tierOfLines(imagineEffort(step.explain, step.chain.length)) : 'Expert';
  return 'Medium';
}

const HEX_IMAGINE_ID = { Medium: 'imagine', Hard: 'imagineLong', Expert: 'imagineDeep' };

/**
 * How hard a hex puzzle is for a player, measured by playing it with the hints using the same disjoint tier weight bands
 * and harmonic Medium diminishing returns (`scoreSteps`) as Square rating.js.
 * Returns { tier, rules (hardest rule ID), score, work, counts, steps, imagine, medium, forced, lines } or null if stuck.
 */
export function hexDifficulty(P) {
  const st = initialState(P), lines = [], steps = [], counts = {};
  let forced = 0, medium = 0;
  for (let k = 0; k < 4 * P.N; k++) {
    const s = hexNextStep(P, st);
    if (!s) break;
    if (s.kind === 'imagine') {
      const eff = s.explain ? imagineEffort(s.explain, s.chain.length) : Math.max(4, s.chain.length);
      lines.push(eff);
      const nB = s.explain?.imagined?.shaded?.length || 0;
      const nD = s.explain?.imagined?.loop?.length || 0;
      const tier = s.explain ? tierOfLines(eff) : 'Expert';
      const rule = HEX_IMAGINE_ID[tier];
      const weight = whatIfCost({ nE: eff, nB, nD }, false, { tier });
      steps.push({ rule, tier, weight });
      counts[rule] = (counts[rule] || 0) + 1;
    } else if (s.kind === 'rule') {
      const meta = HEX_RULE_META[s.rule] || { tier: 'Beginner', weight: 4 };
      steps.push({ rule: s.rule, tier: meta.tier, weight: meta.weight });
      counts[s.rule] = (counts[s.rule] || 0) + 1;
      if (meta.tier === 'Medium') medium++;
      else if (meta.tier === 'Beginner') forced++;
    } else {
      // Defensive guard: a rare propagate() fallback is never miscounted as Beginner
      steps.push({ rule: 'forced', tier: 'Medium', weight: 12 });
      counts.forced = (counts.forced || 0) + 1;
      medium++;
    }
    applyHexStep(st, s);
  }
  const shaded = Uint8Array.from(st.cell, (v) => (v === SHADED ? 1 : 0));
  const edges = Int8Array.from(st.e, (v) => (v === E_ON ? 1 : 0));
  if (!checkSolved(P, shaded, edges)) return null;
  let hardest = null;
  for (const s of steps) {
    if (!hardest || (TIERS.indexOf(s.tier) - TIERS.indexOf(hardest.tier) || s.weight - hardest.weight) > 0) hardest = s;
  }
  const tier = hardest ? hardest.tier : 'Beginner';
  const rules = hardest ? hardest.rule : 'arrow-done';
  const work = steps.filter((s) => s.tier !== 'Beginner').length;
  const score = scoreSteps(steps, tier);
  return { imagine: lines.length, medium, forced, lines, work, tier, rules, score, counts, steps };
}

/** The tier of a hex puzzle from the forced lines of each of its imagine steps: the hardest of them, Beginner without any. */
export const hexTier = (lines) => (lines.length ? tierOfLines(Math.max(...lines)) : 'Beginner');
