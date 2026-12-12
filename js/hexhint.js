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
import { tierOfLines, whatIfCost } from './rating.js';

const MAX_FORCED = 8;

/** The cells and loop segments that `after` decides and `before` did not (only what can be marked: a box, a dot, a segment). */
function newFacts(P, before, after) {
  const shaded = [], loop = [], segOn = [];
  for (let i = 0; i < P.N; i++) if (before.cell[i] === UNKNOWN && after.cell[i] === SHADED) shaded.push(i); else if (before.cell[i] === UNKNOWN && after.cell[i] === LOOP) loop.push(i);
  for (let x = 0; x < P.numEdges; x++) if (before.e[x] === E_UNKNOWN && after.e[x] === E_ON) segOn.push(x);
  return { shaded, loop, segOn };
}

/** How many drawn segments a cell has. */
const lineCount = (P, st, j) => { let n = 0; for (let d = 0; d < P.K; d++) { const x = P.ed[j * P.K + d]; if (x >= 0 && st.e[x] === E_ON) n++; } return n; };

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
  if (lineCount(P, st, j) >= 2) return 'full';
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
  const step = (rule, why, marks) => ({ kind: 'rule', rule, why, shaded: marks.shaded || [], loop: marks.loop || [], segOn: marks.segOn || [], focus: marks.focus || [], clue: marks.clue || [], range: marks.range || [], chain: [] });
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

/** Enumerate valid non-touching box placements of a hex region or Koburin neighborhood (up to 18 open cells, 4000 placements). */
function hexRegionSols(P, st, k) {
  const cl = P.clues[k], { K, nb } = P;
  if (cl.n < 0 || (!cl.region && !cl.koburin)) return null;
  let have = 0;
  const elig = [];
  for (const i of P.rays[k]) {
    if (st.cell[i] === SHADED) { have++; continue; }
    if (st.cell[i] !== UNKNOWN) continue;
    let touch = false;
    for (let d = 0; d < K; d++) { const j = nb[i * K + d]; if (j >= 0 && st.cell[j] === SHADED) { touch = true; break; } }
    if (!touch) elig.push(i);
  }
  const need = cl.n - have;
  if (need < 1 || need > elig.length || elig.length > 18) return null;
  const at = new Map(elig.map((i, q) => [i, q]));
  const nbMask = elig.map((i) => { let m = 0; for (let d = 0; d < K; d++) { const q = at.get(nb[i * K + d]); if (q !== undefined) m |= 1 << q; } return m; });
  const sols = [];
  let over = false;
  const rec = (x, chosen, c) => {
    if (over || c > need) return;
    if (c === need) { if (sols.length >= 4000) { over = true; return; } sols.push(chosen); return; }
    if (x === elig.length || elig.length - x < need - c) return;
    rec(x + 1, chosen, c);
    if (!(nbMask[x] & chosen)) rec(x + 1, chosen | (1 << x), c + 1);
  };
  rec(0, 0, 0);
  return over || !sols.length ? null : { elig, at, sols, need };
}

const HEX_MEDIUM_RULES = new Set(['region-placements', 'region-blocks', 'region-exit', 'region-loop-exit']);

/** Human-style regional rules for hex boards (K = 6): region-tight (Beginner), then region-placements, region-blocks, region-exit, region-loop-exit (Medium). */
function hexRegionalStep(P, base, step) {
  const { K, nb, ed } = P;
  const cellOf = (k) => P.clues[k].r * P.cols + P.clues[k].c;
  const data = P.clues.map((_, k) => hexRegionSols(P, base, k));
  // 1. region-tight (Beginner): unique packing of >= 2 boxes settles every open cell of a small region
  for (let k = 0; k < P.clues.length; k++) {
    const rs = data[k];
    if (!rs || rs.need < 2 || rs.elig.length > 12 || rs.sols.length !== 1) continue;
    const sol = rs.sols[0];
    if (sol === (1 << rs.elig.length) - 1) continue;
    const shaded = [], loop = [];
    rs.elig.forEach((i, q) => ((sol & (1 << q)) ? shaded : loop).push(i));
    return step('region-tight', { arrow: cellOf(k), n: P.clues[k].n, need: rs.need, shaded, loop, region: !!P.clues[k].region, koburin: !!P.clues[k].koburin }, { shaded, loop, clue: [cellOf(k)], range: P.rays[k] });
  }
  // 2. region-placements (Medium): cells shaded in all placements or in none
  for (let k = 0; k < P.clues.length; k++) {
    const rs = data[k];
    if (!rs) continue;
    const shaded = [], loop = [];
    for (let q = 0; q < rs.elig.length; q++) {
      const bit = 1 << q;
      let cnt = 0;
      for (const s of rs.sols) if (s & bit) cnt++;
      if (cnt === rs.sols.length) shaded.push(rs.elig[q]);
      else if (cnt === 0) loop.push(rs.elig[q]);
    }
    if (shaded.length || loop.length) return step('region-placements', { arrow: cellOf(k), n: P.clues[k].n, shaded, loop, region: !!P.clues[k].region, koburin: !!P.clues[k].koburin }, { shaded, loop, clue: [cellOf(k)], range: P.rays[k] });
  }
  // 3. region-blocks (Medium): an outside hex touching a box in every placement of a region/clue is a dot
  for (let k = 0; k < P.clues.length; k++) {
    const rs = data[k];
    if (!rs) continue;
    const inClue = new Set(P.rays[k]), cands = new Set();
    for (const i of rs.elig) for (let d = 0; d < K; d++) { const j = nb[i * K + d]; if (j >= 0 && base.cell[j] === UNKNOWN && !inClue.has(j)) cands.add(j); }
    for (const j of [...cands].sort((a, b) => a - b)) {
      let mask = 0; const touch = [];
      for (let d = 0; d < K; d++) { const v = nb[j * K + d], q = rs.at.get(v); if (q !== undefined) { mask |= 1 << q; touch.push(v); } }
      if (touch.length >= 2 && rs.sols.every((s) => (s & mask) !== 0)) {
        return step('region-blocks', { arrow: cellOf(k), n: P.clues[k].n, need: rs.need, cell: j, touch: touch.sort((a, b) => a - b), region: !!P.clues[k].region, koburin: !!P.clues[k].koburin }, { loop: [j], focus: [j], clue: [cellOf(k)], range: P.rays[k] });
      }
    }
  }
  // 4. region-exit (Medium): inside a region/clue, leaving u unshaded forces neighbour(s) in the clue to be boxes
  for (let k = 0; k < P.clues.length; k++) {
    const rs = data[k];
    if (!rs || rs.sols.length < 2) continue;
    for (let q = 0; q < rs.elig.length; q++) {
      const u = rs.elig[q], uBit = 1 << q, unshaded = rs.sols.filter((s) => !(s & uBit));
      if (!unshaded.length) continue;
      const forcedNb = [];
      for (let d = 0; d < K; d++) { const v = nb[u * K + d], q2 = rs.at.get(v); if (q2 !== undefined && unshaded.every((s) => (s & (1 << q2)) !== 0)) forcedNb.push(v); }
      if (!forcedNb.length) continue;
      const rem = [];
      for (let d = 0; d < K; d++) {
        const x = ed[u * K + d], v = nb[u * K + d];
        if (x < 0 || v < 0 || forcedNb.includes(v) || base.e[x] === E_OFF || base.cell[v] === SHADED) continue;
        if (base.e[x] !== E_ON && lineCount(P, base, v) >= 2) continue;
        rem.push(v);
      }
      if (rem.length < 2) return step('region-exit', { arrow: cellOf(k), n: P.clues[k].n, cell: u, forcedNb: forcedNb.sort((a, b) => a - b), rem, region: !!P.clues[k].region, koburin: !!P.clues[k].koburin }, { shaded: [u], focus: [u], clue: [cellOf(k)], range: P.rays[k] });
      if (rem.length === 2) {
        const dots = rem.filter((v) => base.cell[v] === UNKNOWN);
        if (dots.length) return step('region-exit', { arrow: cellOf(k), n: P.clues[k].n, cell: u, forcedNb: forcedNb.sort((a, b) => a - b), rem: rem.sort((a, b) => a - b), loop: dots, region: !!P.clues[k].region, koburin: !!P.clues[k].koburin }, { loop: dots, focus: dots, clue: [cellOf(k)], range: P.rays[k] });
      }
    }
  }
  // 5. region-loop-exit (Medium): a loop hex with 2+ undecided exits into a region where at most maxInR can stay unshaded
  for (let k = 0; k < P.clues.length; k++) {
    const rs = data[k];
    if (!rs) continue;
    const cands = new Set();
    for (const i of rs.elig) for (let d = 0; d < K; d++) { const j = nb[i * K + d]; if (j >= 0 && base.cell[j] === LOOP && lineCount(P, base, j) < 2) cands.add(j); }
    for (const u of [...cands].sort((a, b) => a - b)) {
      const needLines = 2 - lineCount(P, base, u);
      const inR = [], outR = [];
      for (let d = 0; d < K; d++) {
        const x = ed[u * K + d], v = nb[u * K + d];
        if (x < 0 || v < 0 || base.e[x] !== E_UNKNOWN || base.cell[v] === SHADED || lineCount(P, base, v) >= 2) continue;
        const q = rs.at.get(v);
        if (q !== undefined) inR.push({ x, v, bit: 1 << q }); else outR.push({ x, v });
      }
      if (inR.length < 2 || !outR.length) continue;
      let maxInR = 0;
      for (const s of rs.sols) { let avail = 0; for (const e of inR) if (!(s & e.bit)) avail++; if (avail > maxInR) maxInR = avail; }
      if (maxInR < inR.length && outR.length + maxInR === needLines) {
        return step('region-loop-exit', { arrow: cellOf(k), n: P.clues[k].n, cell: u, inR: inR.map((e) => e.v).sort((a, b) => a - b), outR: outR.map((e) => e.v).sort((a, b) => a - b), maxInR, region: !!P.clues[k].region, koburin: !!P.clues[k].koburin }, { segOn: outR.map((e) => e.x), focus: [u], clue: [cellOf(k)], range: P.rays[k] });
      }
    }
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
  { const probe = cloneState(base); if (!propagate(P, probe)) return null; }
  const direct = directStep(P, base);
  if (direct) return direct;
  // `t` is the position with everything propagation (and the unmarkable segment-off lookaheads below) has settled; the loop ends when a step shows
  for (let round = 0; round <= P.numEdges; round++) {
    if (!propagate(P, t)) return null;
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
        }
      }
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
    if (best) return best;
    if (!progress) return null;
  }
  return null;
}

/** The text of a step, in the app's voice. `name(i)` is a cell's name ("C4"). */
export function describeHexStep(step, name) {
  const list = (cells) => cells.map(name).join(', ');
  const and = (cells) => list(cells).replace(/, ([^,]*)$/, ' and $1');
  // the neighbours closed for a reason a player might miss (a box, the edge and clue cells are plain to see)
  const because = (w) => {
    const parts = [];
    if (w.full?.length) parts.push(`${and(w.full)} ${w.full.length === 1 ? 'already has' : 'already have'} two lines`);
    if (w.closes?.length) parts.push(`a line to ${w.closes.length === 1 ? and(w.closes) : `${and(w.closes).replace(' and ', ' or ')}`} would close the loop early`);
    return parts.length ? ` (${parts.join('; ')})` : '';
  };
  if (step.kind === 'rule') {
    const w = step.why, noun = (n) => (n === 1 ? 'box' : 'boxes');
    const or = (cells) => list(cells).replace(/, ([^,]*)$/, ' or $1');
    const settled = (sh, lp) => [
      sh?.length ? `${and(sh)} ${sh.length === 1 ? 'is a box' : 'are boxes'}` : '',
      lp?.length ? `${and(lp)} ${lp.length === 1 ? 'is a dot' : 'are dots'}` : '',
    ].filter(Boolean).join(' and ');
    const who = w.region ? `region numbered ${w.n} (at ${name(w.arrow)})` : w.koburin ? `${w.n} clue at ${name(w.arrow)}` : `clue at ${name(w.arrow)}`;
    const where = w.region ? 'its region' : w.koburin ? 'the cells around it' : 'its line';
    const inWhere = w.region ? 'in its region' : w.koburin ? 'around it' : 'on its line';
    const atWhere = w.koburin ? `Around the ${who}` : `In the ${who}`;
    switch (step.rule) {
      case 'arrow-done': return w.n === 0
        ? `The ${who} says 0 boxes ${inWhere}, so none of its cells can be a box: ${and(w.cells)} ${w.cells.length === 1 ? 'is a dot' : 'are dots'}.`
        : `The ${who} has all ${w.n} of its ${noun(w.n)} already, so the rest of ${where} cannot hold one: ${and(w.cells)} ${w.cells.length === 1 ? 'is a dot' : 'are dots'}.`;
      case 'arrow-full': return `The ${who} needs ${w.n} ${noun(w.n)} and has no more open cells ${inWhere} than that, so ${and(w.cells)} ${w.cells.length === 1 ? 'is a box' : 'are all boxes'}.`;
      case 'next-to-box': return `${name(w.cell)} is a box, and boxes never touch, so ${and(w.cells)} ${w.cells.length === 1 ? 'is a dot' : 'are dots'}.`;
      case 'no-room': return `${name(w.cell)} has fewer than two ways out${because(w)}, so the loop cannot pass through it: it is a box.`;
      case 'region-tight': return `The ${who} needs ${w.need} more ${noun(w.need)} and there is only one way to fit them without touching, so ${settled(w.shaded, w.loop)}.`;
      case 'region-placements': return `In every way to place the boxes of the ${who} without touching, ${settled(w.shaded, w.loop)}.`;
      case 'region-blocks': return `Every way to place the ${noun(w.need)} of the ${who} puts a box next to ${name(w.cell)} (at ${or(w.touch)}), so ${name(w.cell)} is a dot.`;
      case 'region-exit': {
        const nb = and(w.forcedNb);
        return w.rem.length < 2
          ? `${atWhere}, if ${name(w.cell)} were a dot then ${nb} would have to be ${w.forcedNb.length === 1 ? 'a box' : 'boxes'}, leaving ${name(w.cell)} with ${w.rem.length === 0 ? 'no way out' : 'just one way out'}. So ${name(w.cell)} is a box.`
          : `${atWhere}, either ${name(w.cell)} is a box or ${nb} ${w.forcedNb.length === 1 ? 'is a box' : 'are boxes'} (leaving ${name(w.cell)} only ${name(w.rem[0])} and ${name(w.rem[1])} as ways out): either way, ${and(w.loop)} ${w.loop.length === 1 ? 'is a dot' : 'are dots'}.`;
      }
      case 'region-loop-exit': {
        const outText = w.outR.length === 1 ? `the line to ${name(w.outR[0])}` : `the lines to ${and(w.outR)}`;
        return w.inR.length === 2 && w.maxInR === 1
          ? `${atWhere}, at least one of ${name(w.inR[0])} and ${name(w.inR[1])} is a box, so ${name(w.cell)} can use at most one of them. That leaves ${name(w.cell)} needing ${outText}.`
          : `Every way to place the boxes of the ${who} blocks at least ${w.inR.length - w.maxInR} of ${name(w.cell)}'s ways out (${and(w.inR)}), so ${name(w.cell)} must use ${outText}.`;
      }
      default: return `${name(w.cell)} is on the loop and has only two ways out, ${and(w.cells)}${because(w)}: it uses both.`;
    }
  }
  if (step.kind === 'forced') {
    const n = step.shaded.length + step.loop.length + step.segOn.length;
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
  return `Imagine ${step.imagined === 'box' ? 'a box' : 'a dot'} at ${c}: the position can no longer be completed${step.chain.length ? ' (the dashed lines are what the box would force)' : ''}. So ${c} must be ${want}.`;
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

/**
 * How hard a hex puzzle is for a player, measured by playing it with the hints. Every 'imagine' step (a what-if that fails) is rated by its effective
 * effort (`imagineEffort`: forced lines + imagined boxes + multi-step depth), mapped through `tierOfLines`; the puzzle's tier is the hardest of its steps
 * (Beginner without any imagine or medium region step). `imagine` counts the imagine steps and `forced` the others; `lines` lists the effective effort of
 * each imagine step; `work` is the number of steps above Beginner; `score` orders puzzles within a tier. null if the hints get stuck.
 */
export function hexDifficulty(P) {
  const st = initialState(P), lines = [];
  let forced = 0, medium = 0, cost = 0;
  for (let k = 0; k < 4 * P.N; k++) {
    const s = hexNextStep(P, st);
    if (!s) break;
    if (s.kind === 'imagine') {
      const eff = imagineEffort(s.explain, s.chain.length);
      lines.push(eff);
      const nB = s.explain?.imagined?.shaded?.length || 0;
      const nD = s.explain?.imagined?.loop?.length || 0;
      cost += whatIfCost({ nE: eff, nB, nD });
    } else if (s.kind === 'rule' && HEX_MEDIUM_RULES.has(s.rule)) {
      medium++;
    } else {
      forced++;
    }
    applyHexStep(st, s);
  }
  const shaded = Uint8Array.from(st.cell, (v) => (v === SHADED ? 1 : 0));
  const edges = Int8Array.from(st.e, (v) => (v === E_ON ? 1 : 0));
  if (!checkSolved(P, shaded, edges)) return null;
  const work = lines.length + medium;
  const tier = lines.length ? tierOfLines(Math.max(...lines)) : medium ? 'Medium' : 'Beginner';
  const score = work ? cost + medium * 14 : forced;
  return { imagine: lines.length, medium, forced, lines, work, tier, score };
}

/** The tier of a hex puzzle from the forced lines of each of its imagine steps: the hardest of them, Beginner without any. */
export const hexTier = (lines) => (lines.length ? tierOfLines(Math.max(...lines)) : 'Beginner');
