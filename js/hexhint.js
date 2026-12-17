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
import { tierOfLines, whatIfCost, scoreSteps, TIERS } from './rating.js';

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

/** 2-clue Koburin overlap / subset subtraction on hex (K = 6): needA - needB === |E_A \ E_B|. */
function hexKoburinDiff(P, base, step) {
  if (!P.koburin) return null;
  const { K, nb } = P;
  const cellOf = (k) => P.clues[k].r * P.cols + P.clues[k].c;
  const touchesBox = (i) => { for (let d = 0; d < K; d++) { const j = nb[i * K + d]; if (j >= 0 && base.cell[j] === SHADED) return true; } return false; };
  const elig = [], need = [];
  const owners = Array.from({ length: P.N }, () => []);
  P.clues.forEach((cl, k) => {
    if (!cl.koburin || cl.n < 0) { elig.push(null); need.push(-1); return; }
    let have = 0;
    const es = [];
    for (const i of P.rays[k]) {
      if (base.cell[i] === SHADED) have++;
      else if (base.cell[i] === UNKNOWN && !touchesBox(i)) es.push(i);
    }
    const nd = cl.n - have;
    if (nd < 1 || nd > es.length) { elig.push(null); need.push(-1); return; }
    elig.push(new Set(es)); need.push(nd);
    for (const i of es) owners[i].push(k);
  });
  const seen = new Set();
  for (let i = 0; i < P.N; i++) {
    const os = owners[i];
    for (let p = 0; p < os.length; p++) {
      for (let q = p + 1; q < os.length; q++) {
        const ka = Math.min(os[p], os[q]), kb = Math.max(os[p], os[q]);
        const key = `${ka},${kb}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const ea = elig[ka], eb = elig[kb];
        const onlyA = [], onlyB = [];
        for (const c of ea) if (!eb.has(c)) onlyA.push(c);
        for (const c of eb) if (!ea.has(c)) onlyB.push(c);
        if (!onlyA.length && !onlyB.length) continue;
        let hi = -1, lo = -1, boxes = null, dots = null;
        if (need[ka] - need[kb] === onlyA.length) { hi = ka; lo = kb; boxes = onlyA; dots = onlyB; }
        else if (need[kb] - need[ka] === onlyB.length) { hi = kb; lo = ka; boxes = onlyB; dots = onlyA; }
        if (hi < 0) continue;
        const cells = [...new Set([...ea, ...eb])];
        return step('koburin-diff', {
          arrowHi: cellOf(hi), nHi: P.clues[hi].n, arrowLo: cellOf(lo), nLo: P.clues[lo].n,
          boxes, dots, diff: need[hi] - need[lo], koburin: true,
        }, { shaded: boxes, loop: dots, clue: [cellOf(hi), cellOf(lo)], range: cells });
      }
    }
  }
  return null;
}

/** Human-style regional & Koburin rules for hex boards (K = 6):
 *  Beginner: region-tight, domino-blocks, domino-exit
 *  Medium:   region-placements, koburin-diff, region-blocks, region-exit, region-loop-exit */
function hexRegionalStep(P, base, step) {
  const { K, nb, ed } = P;
  const cellOf = (k) => P.clues[k].r * P.cols + P.clues[k].c;
  const onc = new Int8Array(P.N);
  for (let x = 0; x < P.numEdges; x++) if (base.e[x] === E_ON && P.edgeA[x] >= 0) { onc[P.edgeA[x]]++; onc[P.edgeB[x]]++; }
  const cache = new Array(P.clues.length);
  const getRS = (k) => (cache[k] === undefined ? (cache[k] = hexRegionSols(P, base, k)) : cache[k]);
  const isSimplePair = (rs) => rs && rs.elig.length === 2 && rs.need === 1;

  // 1. region-tight (Beginner): unique packing of >= 2 boxes settles every open cell of a small region
  for (let k = 0; k < P.clues.length; k++) {
    const rs = getRS(k);
    if (!rs || rs.need < 2 || rs.elig.length > 12 || rs.sols.length !== 1) continue;
    const sol = rs.sols[0];
    if (sol === (1 << rs.elig.length) - 1) continue;
    const shaded = [], loop = [];
    rs.elig.forEach((i, q) => ((sol & (1 << q)) ? shaded : loop).push(i));
    return step('region-tight', { arrow: cellOf(k), n: P.clues[k].n, need: rs.need, shaded, loop, region: !!P.clues[k].region, koburin: !!P.clues[k].koburin }, { shaded, loop, clue: [cellOf(k)], range: P.rays[k] });
  }
  const tryBlocks = (onlyPair, ruleId) => {
    for (let k = 0; k < P.clues.length; k++) {
      const rs = getRS(k);
      if (!rs || isSimplePair(rs) !== onlyPair) continue;
      const inClue = new Set(P.rays[k]), cands = new Set();
      for (const i of rs.elig) for (let d = 0; d < K; d++) { const j = nb[i * K + d]; if (j >= 0 && base.cell[j] === UNKNOWN && !inClue.has(j)) cands.add(j); }
      for (const j of [...cands].sort((a, b) => a - b)) {
        let mask = 0; const touch = [];
        for (let d = 0; d < K; d++) { const v = nb[j * K + d], q = rs.at.get(v); if (q !== undefined) { mask |= 1 << q; touch.push(v); } }
        if (touch.length >= 2 && rs.sols.every((s) => (s & mask) !== 0)) {
          return step(ruleId, { arrow: cellOf(k), n: P.clues[k].n, need: rs.need, cell: j, touch: touch.sort((a, b) => a - b), region: !!P.clues[k].region, koburin: !!P.clues[k].koburin }, { loop: [j], focus: [j], clue: [cellOf(k)], range: P.rays[k], problem: touch.sort((a, b) => a - b) });
        }
      }
    }
    return null;
  };
  const tryExit = (onlyPair, ruleId) => {
    for (let k = 0; k < P.clues.length; k++) {
      const rs = getRS(k);
      if (!rs || rs.sols.length < 2 || isSimplePair(rs) !== onlyPair) continue;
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
          if (base.e[x] !== E_ON && onc[v] >= 2) continue;
          rem.push(v);
        }
        if (rem.length < 2) return step(ruleId, { arrow: cellOf(k), n: P.clues[k].n, cell: u, forcedNb: forcedNb.sort((a, b) => a - b), rem, region: !!P.clues[k].region, koburin: !!P.clues[k].koburin }, { shaded: [u], focus: [u], clue: [cellOf(k)], range: P.rays[k], problem: forcedNb.sort((a, b) => a - b) });
        if (rem.length === 2) {
          const dots = rem.filter((v) => base.cell[v] === UNKNOWN);
          if (dots.length) return step(ruleId, { arrow: cellOf(k), n: P.clues[k].n, cell: u, forcedNb: forcedNb.sort((a, b) => a - b), rem: rem.sort((a, b) => a - b), loop: dots, region: !!P.clues[k].region, koburin: !!P.clues[k].koburin }, { loop: dots, focus: dots, clue: [cellOf(k)], range: P.rays[k], problem: [u] });
        }
      }
    }
    return null;
  };
  // 2. Beginner 2-open-cell need=1 pair rules
  const db = tryBlocks(true, 'domino-blocks'); if (db) return db;
  const de = tryExit(true, 'domino-exit'); if (de) return de;

  // 3. region-placements (Medium): cells shaded in all placements or in none
  for (let k = 0; k < P.clues.length; k++) {
    const rs = getRS(k);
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
  // 4. koburin-diff (Medium): 2-clue Koburin subset/overlap subtraction
  const kd = hexKoburinDiff(P, base, step); if (kd) return kd;
  // 5. region-blocks & region-exit (Medium: larger/multi-box regions)
  const rb = tryBlocks(false, 'region-blocks'); if (rb) return rb;
  const re = tryExit(false, 'region-exit'); if (re) return re;

  // 6. region-loop-exit (Medium): a loop hex with 2+ undecided exits into a region where at most maxInR can stay unshaded
  for (let k = 0; k < P.clues.length; k++) {
    const rs = getRS(k);
    if (!rs) continue;
    const cands = new Set();
    for (const i of rs.elig) for (let d = 0; d < K; d++) { const j = nb[i * K + d]; if (j >= 0 && base.cell[j] === LOOP && onc[j] < 2) cands.add(j); }
    for (const u of [...cands].sort((a, b) => a - b)) {
      const needLines = 2 - onc[u];
      const inR = [], outR = [];
      for (let d = 0; d < K; d++) {
        const x = ed[u * K + d], v = nb[u * K + d];
        if (x < 0 || v < 0 || base.e[x] !== E_UNKNOWN || base.cell[v] === SHADED || onc[v] >= 2) continue;
        const q = rs.at.get(v);
        if (q !== undefined) inR.push({ x, v, bit: 1 << q }); else outR.push({ x, v });
      }
      if (inR.length < 2 || !outR.length) continue;
      let maxInR = 0;
      for (const s of rs.sols) { let avail = 0; for (const e of inR) if (!(s & e.bit)) avail++; if (avail > maxInR) maxInR = avail; }
      if (maxInR < inR.length && outR.length + maxInR === needLines) {
        return step('region-loop-exit', { arrow: cellOf(k), n: P.clues[k].n, cell: u, inR: inR.map((e) => e.v).sort((a, b) => a - b), outR: outR.map((e) => e.v).sort((a, b) => a - b), maxInR, region: !!P.clues[k].region, koburin: !!P.clues[k].koburin }, { segOn: outR.map((e) => e.x), focus: [u], clue: [cellOf(k)], range: P.rays[k], problem: inR.map((e) => e.v).sort((a, b) => a - b) });
      }
    }
  }
  return null;
}

const HEX_CHOKE_AREA = 12;
const HEX_POCKET_AREA = 10;
const HEX_POCKET_ENDS = 3;

/** Odd open-end group on a hex board (K = 6): cells still needing lines connected by undecided edges must hold an even number of open ends. */
export function oddOpenGroupHex(P, st) {
  const { N } = P;
  const needy = new Uint8Array(N), ends = [];
  for (let i = 0; i < N; i++) {
    if (P.clueAt[i] >= 0 || st.cell[i] === SHADED) continue;
    const on = lineCount(P, st, i);
    if (on < 2) needy[i] = 1;
    if (on === 1) ends.push(i);
  }
  if (!ends.length) return null;
  const parent = Int32Array.from({ length: N }, (_, i) => i);
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let x = 0; x < P.numEdges; x++) {
    const a = P.edgeA[x];
    if (a < 0 || st.e[x] !== E_UNKNOWN) continue;
    const b = P.edgeB[x];
    if (needy[a] && needy[b]) { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; }
  }
  const count = new Map();
  for (const i of ends) { const r = find(i); count.set(r, (count.get(r) || 0) + 1); }
  let best = null;
  for (const [r, c] of count) if (c % 2 && (!best || c < best[1])) best = [r, c];
  if (!best) return null;
  const cells = [];
  for (let i = 0; i < N; i++) if (needy[i] && find(i) === best[0]) cells.push(i);
  return { ends: ends.filter((i) => find(i) === best[0]), area: cells.length, cells };
}

/** Cut-vertex / disconnected-loop check on a hex board (K = 6), mirroring chokepointCheck with same-path mini-loop detection. */
export function chokepointCheckHex(P, st) {
  const { N, K, nb, ed } = P;
  const onc = new Int8Array(N);
  for (let x = 0; x < P.numEdges; x++) if (st.e[x] === E_ON && P.edgeA[x] >= 0) { onc[P.edgeA[x]]++; onc[P.edgeB[x]]++; }
  const live = (i) => i >= 0 && P.clueAt[i] < 0 && st.cell[i] !== SHADED;
  const isLoop = (i) => st.cell[i] === LOOP || onc[i] > 0;
  const stepTo = (i, d) => {
    const x = ed[i * K + d], j = nb[i * K + d];
    if (x < 0 || j < 0 || !live(j) || st.e[x] === E_OFF) return -1;
    if (st.e[x] !== E_ON && (onc[i] >= 2 || onc[j] >= 2)) return -1;
    return j;
  };
  let total = 0, root = -1;
  for (let i = 0; i < N; i++) if (live(i) && isLoop(i)) { total++; if (root < 0) root = i; }
  if (total < 2) return null;
  const disc = new Int32Array(N).fill(-1), low = new Int32Array(N), sub = new Int32Array(N), size = new Int32Array(N), parent = new Int32Array(N).fill(-1), it = new Int8Array(N);
  const order = [];
  let t = 0;
  const visit = (j, par) => { parent[j] = par; disc[j] = low[j] = t++; sub[j] = isLoop(j) ? 1 : 0; size[j] = 1; order.push(j); };
  visit(root, -1);
  const stack = [root];
  let found = null;
  const rootLoopKids = [];
  while (stack.length && !found) {
    const v = stack[stack.length - 1];
    if (it[v] < K) {
      const j = stepTo(v, it[v]++);
      if (j < 0) continue;
      if (disc[j] < 0) { visit(j, v); stack.push(j); } else if (j !== parent[v]) low[v] = Math.min(low[v], disc[j]);
      continue;
    }
    stack.pop();
    const u = parent[v];
    if (u < 0) continue;
    low[u] = Math.min(low[u], low[v]);
    if (low[v] >= disc[u] && sub[v] > 0) {
      if (u === root) rootLoopKids.push(v);
      else if (total - sub[v] - (isLoop(u) ? 1 : 0) > 0) found = { cut: u, inside: v };
    }
    sub[u] += sub[v]; size[u] += size[v];
  }
  const annotate = (cut, part) => {
    let samePath = null, trapEnds = [];
    if (cut >= 0) {
      const partEnds = part.filter((i) => onc[i] === 1);
      if (partEnds.length) {
        const par = Int32Array.from({ length: N }, (_, i) => i);
        const find = (a) => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
        for (let x = 0; x < P.numEdges; x++) if (st.e[x] === E_ON && P.edgeA[x] >= 0) { const ra = find(P.edgeA[x]), rb = find(P.edgeB[x]); if (ra !== rb) par[ra] = rb; }
        if (onc[cut] === 1) {
          const rCut = find(cut);
          const mate = partEnds.find((i) => find(i) === rCut);
          if (mate !== undefined) { samePath = 'cutEnd'; trapEnds = [mate]; }
        }
        if (!samePath && partEnds.length >= 2) {
          const byRoot = new Map();
          for (const i of partEnds) {
            const r = find(i);
            if (byRoot.has(r)) { samePath = 'bothInPart'; trapEnds = [byRoot.get(r), i]; break; }
            byRoot.set(r, i);
          }
        }
        if (!samePath) trapEnds = partEnds;
      }
    }
    return { cut, part, samePath, trapEnds };
  };
  const subtree = (v) => order.slice(order.indexOf(v), order.indexOf(v) + size[v]);
  if (found) {
    const inside = subtree(found.inside);
    const outside = [root], seen = new Set([root, found.cut]);
    for (let q = 0; q < outside.length; q++) for (let d = 0; d < K; d++) { const j = stepTo(outside[q], d); if (j >= 0 && !seen.has(j)) { seen.add(j); outside.push(j); } }
    return annotate(found.cut, inside.length <= outside.length ? inside : outside);
  }
  if (rootLoopKids.length >= 2) {
    const parts = rootLoopKids.map(subtree).sort((a, b) => a.length - b.length);
    return annotate(root, parts[0]);
  }
  if (sub[root] < total) {
    const reached = new Set(order), other = [];
    let start = -1;
    for (let i = 0; i < N; i++) if (live(i) && isLoop(i) && !reached.has(i)) { start = i; break; }
    if (start >= 0) {
      const seen = new Set([start]);
      other.push(start);
      for (let q = 0; q < other.length; q++) {
        for (let d = 0; d < K; d++) {
          const j = stepTo(other[q], d);
          if (j >= 0 && !seen.has(j)) { seen.add(j); other.push(j); }
        }
      }
      return annotate(-1, other.length <= order.length ? other : order);
    }
    return annotate(-1, order);
  }
  return null;
}

/** Hard structural rules on hex (K = 6): chokepoint (compact cut-off <= 12 hexes) and parity-pocket (<= 3 open ends, <= 10 hexes). */
export function hexStructuralStep(P, base) {
  const step = (rule, why, marks) => ({
    kind: 'rule', rule, why,
    shaded: marks.shaded || [], loop: marks.loop || [], segOn: marks.segOn || [],
    focus: marks.focus || [], clue: marks.clue || [], range: marks.range || [],
    problem: marks.problem || [], path: marks.path || [], chain: [],
  });
  const onc = new Int8Array(P.N);
  for (let x = 0; x < P.numEdges; x++) if (base.e[x] === E_ON && P.edgeA[x] >= 0) { onc[P.edgeA[x]]++; onc[P.edgeB[x]]++; }

  // 1. chokepoint (Hard 38): try ruling out an edge touching the loop, or shading an open cell
  let bestChoke = null;
  for (let x = 0; x < P.numEdges; x++) {
    const a = P.edgeA[x];
    if (a < 0 || base.e[x] !== E_UNKNOWN) continue;
    const b = P.edgeB[x];
    if (P.clueAt[a] >= 0 || P.clueAt[b] >= 0 || base.cell[a] === SHADED || base.cell[b] === SHADED) continue;
    if (base.cell[a] !== LOOP && base.cell[b] !== LOOP && !onc[a] && !onc[b]) continue;
    const probe = cloneState(base); probe.e[x] = E_OFF;
    const c = chokepointCheckHex(P, probe);
    if (c && c.part.length <= HEX_CHOKE_AREA && (!bestChoke || c.part.length < bestChoke.c.part.length)) {
      bestChoke = { kind: 'edge', x, a, b, c };
    }
  }
  for (let i = 0; i < P.N; i++) {
    if (P.clueAt[i] >= 0 || base.cell[i] !== UNKNOWN) continue;
    const probe = cloneState(base); probe.cell[i] = SHADED;
    for (let d = 0; d < P.K; d++) { const x = P.ed[i * P.K + d]; if (x >= 0 && probe.e[x] === E_UNKNOWN) probe.e[x] = E_OFF; }
    const c = chokepointCheckHex(P, probe);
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
    const probe = cloneState(base); probe.cell[i] = SHADED;
    const g = oddOpenGroupHex(P, probe);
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
    const probe = cloneState(base); probe.e[x] = E_OFF;
    const g = oddOpenGroupHex(P, probe);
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
      case 'koburin-diff': {
        const hi = `${w.nHi} clue at ${name(w.arrowHi)}`, lo = `${w.nLo} clue at ${name(w.arrowLo)}`;
        const verdict = settled(w.boxes, w.dots);
        if (!w.boxes.length) return `Every open cell of the ${hi} is also counted by the ${lo}, and both need the same number of remaining boxes — so ${verdict}.`;
        if (!w.dots.length) return `The ${hi} needs ${w.diff} more ${noun(w.diff)} than the ${lo}, and has only ${w.boxes.length} open ${w.boxes.length === 1 ? 'cell' : 'cells'} outside the ${lo}'s neighborhood — so ${verdict}.`;
        return `Comparing the ${hi} and the ${lo}: the ${hi} needs ${w.diff} more ${noun(w.diff)} than the ${lo}, which only fits if ${verdict}.`;
      }
      case 'domino-blocks': {
        const prefix = w.koburin ? `Around the ${who}` : 'In the highlighted region';
        return `${prefix}, either ${or(w.touch)} is a box. Both touch ${name(w.cell)}, so ${name(w.cell)} is a dot.`;
      }
      case 'region-blocks': return `Every way to place the ${noun(w.need)} of the ${who} puts a box next to ${name(w.cell)} (at ${or(w.touch)}), so ${name(w.cell)} is a dot.`;
      case 'domino-exit': {
        const nb = name(w.forcedNb[0]), prefix = w.koburin ? `Around the ${who}` : 'In the highlighted region';
        return w.rem.length < 2
          ? `${prefix}, either ${name(w.cell)} or ${nb} is a box. If ${nb} is, ${name(w.cell)} has ${w.rem.length === 0 ? 'no way out' : 'only one exit'} — so ${name(w.cell)} is a box.`
          : `${prefix}, either ${name(w.cell)} or ${nb} is a box. If ${nb} is, ${name(w.cell)} must use ${name(w.rem[0])} and ${name(w.rem[1])} — either way, ${and(w.loop)} ${w.loop.length === 1 ? 'is a dot' : 'are dots'}.`;
      }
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
      case 'chokepoint': {
        const subj = w.cell !== undefined ? `A box at ${name(w.cell)}` : `Without a line between ${name(w.a)} and ${name(w.b)}`;
        const result = w.cell !== undefined ? `So ${name(w.cell)} must be a dot.` : `So the loop must run between ${name(w.a)} and ${name(w.b)}.`;
        const area = `the marked area (${w.part.length} ${w.part.length === 1 ? 'cell' : 'cells'})`;
        const prefix = w.cell !== undefined ? `With a box at ${name(w.cell)}` : subj;
        if (w.cut >= 0 && w.samePath === 'cutEnd' && w.trapEnds?.length) {
          return `${prefix}, open end ${name(w.trapEnds[0])} would be trapped behind ${name(w.cut)} — the other end of its own path — forcing a mini-loop. ${result}`;
        }
        if (w.cut >= 0 && w.samePath === 'bothInPart' && w.trapEnds?.length >= 2) {
          return `${prefix}, both ends of a path (${name(w.trapEnds[0])} and ${name(w.trapEnds[1])}) would be trapped behind ${name(w.cut)}, forcing a mini-loop. ${result}`;
        }
        if (w.cut >= 0) {
          return `${prefix}, ${area} only touches the rest of the board at ${name(w.cut)} — not enough exits for a single loop to enter and leave. ${result}`;
        }
        return `${prefix}, ${area} would be cut off from the rest of the board, yet it holds loop cells. ${result}`;
      }
      case 'parity-pocket': {
        const odd = `${w.ends.length} open ${w.ends.length === 1 ? 'end' : 'ends'} (purple), which can't be paired up`;
        if (w.cell !== undefined) return `A box at ${name(w.cell)} would cut off a small pocket (${w.area} ${w.area === 1 ? 'cell' : 'cells'}, tinted) with ${odd}. So ${name(w.cell)} must be a dot.`;
        return `Without a line between ${name(w.a)} and ${name(w.b)}, a small pocket (${w.area} ${w.area === 1 ? 'cell' : 'cells'}, tinted) would be cut off with ${odd}. So the loop must run between ${name(w.a)} and ${name(w.b)}.`;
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
