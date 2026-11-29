// Rules about the ends of the paths: closing the loop early, and how open ends can pair up.
// Part of the human-style solver: the rule table and the solving loop are in ../rating.js.
import { UNKNOWN, SHADED, LOOP, E_UNKNOWN, E_ON, E_OFF, edgeCells } from '../logic.js';
import { onCount, components, openEndGroups, validEdge, firing, setCell, setEdge } from './position.js';

/**
 * A loop cell with three ways out where two of them lead to the two ends of one path: using both would close the loop
 * too early (other loop cells lie outside), so the cell uses the third way out.
 */
export function sameSegmentExits(P, st) {
  const { find } = components(P, st);
  const perRoot = new Map();
  let loopTotal = 0;
  for (let i = 0; i < P.N; i++) if (st.cell[i] === LOOP) { loopTotal++; const r = find(i); perRoot.set(r, (perRoot.get(r) || 0) + 1); }
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== LOOP || onCount(P, st, i) !== 0) continue;
    const ex = [];
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d];
      const j = x < 0 ? -1 : P.nb[i * 4 + d];
      if (x < 0 || st.e[x] === E_OFF || st.cell[j] === SHADED) continue;
      if (st.e[x] !== E_ON && onCount(P, st, j) >= 2) continue; // a full cell takes no more segments
      ex.push({ x, j });
    }
    if (ex.length !== 3) continue;
    for (let a = 0; a < 3; a++) {
      for (let b = a + 1; b < 3; b++) {
        const ra = find(ex[a].j);
        if (ra !== find(ex[b].j) || loopTotal <= (perRoot.get(ra) || 0) + 1) continue; // closing would finish the loop: fine
        const third = ex[3 - a - b];
        out.push(firing([setEdge(third.x, E_ON)], { cell: i, a: ex[a].j, b: ex[b].j, third: third.j }));
      }
    }
  }
  return out;
}

/**
 * A cell with only two ways out, both leading to the two ends of one path: taking both would close the loop too early
 * (other loop cells lie outside), so the cell cannot be on the loop and is shaded.
 */
export function closingCell(P, st) {
  const { find } = components(P, st);
  const perRoot = new Map();
  let loopTotal = 0;
  for (let i = 0; i < P.N; i++) if (st.cell[i] === LOOP) { loopTotal++; const r = find(i); perRoot.set(r, (perRoot.get(r) || 0) + 1); }
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN || onCount(P, st, i) > 0) continue; // a cell with a segment is already on the loop
    const ex = [];
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i * 4 + d];
      const j = P.nb[i * 4 + d];
      if (x < 0 || st.e[x] === E_OFF || st.cell[j] === SHADED) continue;
      if (st.e[x] !== E_ON && onCount(P, st, j) >= 2) continue; // a full cell takes no more segments
      ex.push(j);
    }
    if (ex.length !== 2) continue;
    const ra = find(ex[0]);
    if (ra !== find(ex[1])) continue;                  // the two neighbours are not on one path
    if (loopTotal <= (perRoot.get(ra) || 0)) continue; // closing would finish the loop: fine
    out.push(firing([setCell(i, SHADED)], { cell: i, a: ex[0], b: ex[1] }));
  }
  return out;
}

/**
 * Imagine a cell shaded: its undecided neighbour then has to be a loop cell, and if its only two remaining ways out lead to the
 * two ends of one path, using both would close the loop too early (other loop cells lie outside). So the cell is loop.
 * (closingCell, one step removed: the neighbour had three ways out, the shaded cell being the third.)
 */
export function closingNeighbor(P, st) {
  const { find } = components(P, st);
  const perRoot = new Map();
  let loopTotal = 0;
  for (let i = 0; i < P.N; i++) if (st.cell[i] === LOOP) { loopTotal++; const r = find(i); perRoot.set(r, (perRoot.get(r) || 0) + 1); }
  const out = [];
  for (let i = 0; i < P.N; i++) {
    if (st.cell[i] !== UNKNOWN) continue;
    for (let d = 0; d < 4; d++) {
      const n = P.nb[i * 4 + d];
      if (n < 0 || st.cell[n] !== UNKNOWN || onCount(P, st, n) > 0) continue;
      const ex = [];
      for (let e = 0; e < 4; e++) {
        const x = P.ed[n * 4 + e];
        const j = P.nb[n * 4 + e];
        if (x < 0 || j === i || st.e[x] === E_OFF || st.cell[j] === SHADED) continue;
        if (st.e[x] !== E_ON && onCount(P, st, j) >= 2) continue;
        ex.push(j);
      }
      if (ex.length !== 2) continue;
      const ra = find(ex[0]);
      if (ra !== find(ex[1]) || loopTotal <= (perRoot.get(ra) || 0)) continue;
      out.push(firing([setCell(i, LOOP)], { cell: i, neighbor: n, a: ex[0], b: ex[1] }));
      break;
    }
  }
  return out;
}

/** The cell at the other end of the path that starts at the end cell u (or -1). */
function farEnd(P, st, u) {
  let prev = -1, cur = u;
  for (let guard = 0; guard < P.N + 2; guard++) {
    let next = -1;
    for (let d = 0; d < 4; d++) {
      const x = P.ed[cur * 4 + d];
      if (x < 0 || st.e[x] !== E_ON) continue;
      const j = P.nb[cur * 4 + d];
      if (j !== prev) { next = j; break; }
    }
    if (next < 0) return cur;
    prev = cur; cur = next;
  }
  return -1;
}

/** Every way to pair up the items of `list` (an even number of them). */
function perfectMatchings(list) {
  if (!list.length) return [[]];
  const [first, ...rest] = list;
  const out = [];
  for (let k = 0; k < rest.length; k++) {
    const others = rest.filter((_, q) => q !== k);
    for (const m of perfectMatchings(others)) out.push([[first, rest[k]], ...m]);
  }
  return out;
}

/**
 * Group the cells that can still be joined (see oddOpenEnds). Every open end in a group has to be joined to another open end of
 * the same group, through the group. List every way to pair them up and throw away those that close a loop too early (an end joined
 * to the other end of its own path, say, while other loop cells lie outside). Then look at what the remaining pairings share: in every
 * one, some two ends outside the group (the far ends of the paths that enter it) end up as the two ends of ONE line. A segment between
 * those two would close the loop early, so it is not there. With two open ends there is one pairing: they join each other.
 */
function pairedEnds(P, st) {
  const g = openEndGroups(P, st);
  if (!g) return [];
  const { find, ends, needy } = g;
  const byRoot = new Map();
  for (const i of ends) { const r = find(i); if (!byRoot.has(r)) byRoot.set(r, []); byRoot.get(r).push(i); }
  const { find: path } = components(P, st);
  const out = [];
  for (const [root, es] of byRoot) {
    if (es.length < 2 || es.length > 6) continue;
    const group = [];
    const inGroup = new Set();
    for (let i = 0; i < P.N; i++) if (needy[i] && find(i) === root) { group.push(i); inGroup.add(i); }
    const far = new Map(es.map((u) => [u, farEnd(P, st, u)]));
    if ([...far.values()].some((w) => w < 0)) continue;
    const outsideOf = (roots) => { for (let i = 0; i < P.N; i++) if (st.cell[i] === LOOP && !inGroup.has(i) && !roots.has(path(i))) return true; return false; };
    let common = null;      // "a,b|outside": pairs of free ends that every valid pairing leaves as the two ends of one line
    const linkRoots = new Map();   // for each such pair: the paths of the chains that join them, over every valid pairing
    let valid = 0;
    for (const m of perfectMatchings(es)) {
      const partner = new Map();
      for (const [u, v] of m) { partner.set(u, v); partner.set(v, u); }
      // Follow the lines: from a free end (the far end of a path entering the group) go to the open end of that path, jump to its
      // partner, follow the partner's path to its far end, and so on until a free end is reached again.
      const free = [...new Set(es.map((u) => far.get(u)).filter((w) => !es.includes(w)))];
      const chains = [], done = new Set();
      for (const f0 of free) {
        if (done.has(f0)) continue;
        let u = es.find((q) => far.get(q) === f0), end = -1;
        const roots = new Set([path(f0)]);
        for (let guard = 0; guard < 32; guard++) {
          const v = partner.get(u);
          roots.add(path(v));
          const w = far.get(v);
          if (!es.includes(w)) { end = w; break; }
          u = w;
        }
        if (end < 0) { chains.length = 0; break; }
        done.add(f0); done.add(end);
        chains.push({ a: f0, b: end, roots });
      }
      // paths the pairing closes into a loop without reaching a free end: only possible if that loop holds every loop cell
      const reached = new Set(chains.flatMap((c) => [...c.roots]));
      const cycle = new Set();
      for (const u of es) if (!reached.has(path(u))) cycle.add(path(u));
      if (cycle.size && outsideOf(cycle)) continue;
      valid++;
      const keys = new Set(chains.map((c) => `${Math.min(c.a, c.b)},${Math.max(c.a, c.b)}|${outsideOf(c.roots) ? 1 : 0}`));
      for (const c of chains) {
        const k = `${Math.min(c.a, c.b)},${Math.max(c.a, c.b)}`;
        if (!linkRoots.has(k)) linkRoots.set(k, new Set());
        for (const r of c.roots) linkRoots.get(k).add(r);
      }
      common = common === null ? keys : new Set([...common].filter((k) => keys.has(k)));
    }
    if (!valid || !common) continue;
    for (const key of common) {
      const [ab, outside] = key.split('|');
      if (outside !== '1') continue;
      const [a, b] = ab.split(',').map(Number);
      if (inGroup.has(a) || inGroup.has(b)) continue;
      // a and b are the two ends of one line, whatever the pairing: everything that would join them (or only be able to) is out
      const info = { pair: es.slice(0, 2), ends: es, far: [a, b], cells: group, k: es.length };
      const waysOut = (c, ignore = -1) => {
        const ex = [];
        for (let d = 0; d < 4; d++) {
          const x = P.ed[c * 4 + d];
          const j = P.nb[c * 4 + d];
          if (x < 0 || j === ignore || st.e[x] === E_OFF || st.cell[j] === SHADED) continue;
          if (st.e[x] !== E_ON && onCount(P, st, j) >= 2) continue;
          ex.push({ x, j });
        }
        return ex;
      };
      const isAB = (e) => e.length >= 2 && [a, b].every((t) => e.some((o) => o.j === t));
      for (let d = 0; d < 4; d++) {                      // a segment between them
        const x = P.ed[a * 4 + d];
        if (x < 0 || P.nb[a * 4 + d] !== b || st.e[x] !== E_UNKNOWN) continue;
        out.push(firing([setEdge(x, E_OFF)], { ...info, kind: 'edge', edge: x }));
      }
      for (let c = 0; c < P.N; c++) {
        if (c === a || c === b || inGroup.has(c)) continue;
        if (st.cell[c] === UNKNOWN && onCount(P, st, c) === 0) {
          const ex = waysOut(c);
          if (ex.length === 2 && isAB(ex)) out.push(firing([setCell(c, SHADED)], { ...info, kind: 'box', cell: c }));   // its only two ways out
          for (let d = 0; d < 4; d++) {                  // a box here would leave a neighbour with only those two ways out
            const n = P.nb[c * 4 + d];
            if (n < 0 || n === a || n === b || st.cell[n] !== UNKNOWN || onCount(P, st, n) > 0) continue;
            const exn = waysOut(n, c);
            if (exn.length === 2 && isAB(exn)) { out.push(firing([setCell(c, LOOP)], { ...info, kind: 'dot', cell: c, neighbor: n })); break; }
          }
        } else if (st.cell[c] === LOOP && onCount(P, st, c) === 0) {
          const ex = waysOut(c);
          // (c itself lies on the loop that would close, so it must not be what makes the loop "not finished": another loop cell must lie outside)
          const roots = linkRoots.get(ab);
          let other = false;
          for (let i = 0; i < P.N && !other; i++) if (i !== c && st.cell[i] === LOOP && !inGroup.has(i) && !roots.has(path(i))) other = true;
          if (ex.length === 3 && isAB(ex) && other) {    // three ways out, two of them lead to a and b: it uses the third
            const third = ex.find((o) => o.j !== a && o.j !== b);
            out.push(firing([setEdge(third.x, E_ON)], { ...info, kind: 'third', cell: c, third: third.j }));
          }
        }
      }
    }
  }
  return out;
}

/**
 * UNIQUENESS. A group of cells that can still be joined, all of them known loop cells, holds some open ends that must be paired up
 * through the group. A pairing that can be drawn in two different ways (same cells, different segments) cannot be the real one:
 * swapping one drawing for the other would give a second solution (the clues count boxes, and the boxes did not change). Drop those
 * pairings; if something is then settled (a segment in every drawing left, or in none), say so. This rule ASSUMES THE PUZZLE HAS ONE
 * SOLUTION, so it is not used where rule-solved is taken to prove uniqueness (see ASSUMES_UNIQUE).
 */
export function uniqueRoute(P, st) {
  const g = openEndGroups(P, st);
  if (!g) return [];
  const { find, ends, needy } = g;
  const roots = new Set(ends.map((i) => find(i)));
  const out = [];
  for (const root of roots) {
    const cells = [];
    for (let i = 0; i < P.N; i++) if (needy[i] && find(i) === root) cells.push(i);
    if (cells.length > 12 || cells.some((i) => st.cell[i] !== LOOP)) continue;
    const inGroup = new Set(cells);
    const need = new Map(cells.map((i) => [i, 2 - onCount(P, st, i)]));
    const xs = [];
    for (let x = 0; x < P.numEdges; x++) {
      if (st.e[x] !== E_UNKNOWN || !validEdge(P, x)) continue;
      const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
      if (inGroup.has(a) && inGroup.has(b)) xs.push(x);
    }
    if (xs.length > 18) continue;
    const endsHere = cells.filter((i) => need.get(i) === 1);
    // every way to give each cell exactly its missing segments
    const deg = new Map(cells.map((i) => [i, 0]));
    const picked = [], solutions = [];
    const dfs = (k) => {
      if (k === xs.length) { if (cells.every((i) => deg.get(i) === need.get(i))) solutions.push(picked.slice()); return; }
      const [a, b] = edgeCells(P, xs[k]);
      if (deg.get(a) < need.get(a) && deg.get(b) < need.get(b)) {
        deg.set(a, deg.get(a) + 1); deg.set(b, deg.get(b) + 1); picked.push(xs[k]);
        dfs(k + 1);
        picked.pop(); deg.set(a, deg.get(a) - 1); deg.set(b, deg.get(b) - 1);
      }
      dfs(k + 1);
    };
    dfs(0);
    // the pairing each drawing makes of the open ends (a drawing with a closed loop of its own is no drawing at all)
    const byPairing = new Map();
    for (const sol of solutions) {
      const adj = new Map(cells.map((i) => [i, []]));
      for (const x of sol) { const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1; adj.get(a).push(b); adj.get(b).push(a); }
      const seen = new Set(), pairs = [];
      for (const u of endsHere) {
        if (seen.has(u)) continue;
        let prev = -1, cur = u; seen.add(u);
        for (let guard = 0; guard < 40; guard++) {
          const nxt = adj.get(cur).find((j) => j !== prev);
          if (nxt === undefined) break;
          prev = cur; cur = nxt; seen.add(cur);
          if (need.get(cur) === 1) break;
        }
        pairs.push([Math.min(u, cur), Math.max(u, cur)]);
      }
      if (cells.some((i) => !seen.has(i))) continue;
      const key = pairs.sort((p, q) => p[0] - q[0]).map((p) => p.join('-')).join(',');
      if (!byPairing.has(key)) byPairing.set(key, []);
      byPairing.get(key).push(sol);
    }
    const kept = [];
    let dropped = false;
    for (const sols of byPairing.values()) { if (sols.length === 1) kept.push(sols[0]); else dropped = true; }
    if (!dropped || !kept.length) continue;
    const sets = [];
    for (const x of xs) {
      const n = kept.filter((sol) => sol.includes(x)).length;
      if (n === kept.length) sets.push(setEdge(x, E_ON));
      else if (n === 0) sets.push(setEdge(x, E_OFF));
    }
    sets.sort((p, q) => (q[2] === E_ON) - (p[2] === E_ON));   // segments that are there first: they make the better headline
    if (sets.length) out.push(firing(sets, { cells, ends: endsHere, edge: sets[0][1], value: sets[0][2] }));
  }
  return out;
}

export function noEarlyClose(P, st) {
  const { find } = components(P, st);
  const loopRoots = new Set();
  let loopCells = 0;
  for (let i = 0; i < P.N; i++) if (st.cell[i] === LOOP) { loopCells++; loopRoots.add(find(i)); }
  if (loopRoots.size < 2) return []; // closing is fine only if everything known is on this one path
  const out = [];
  for (let x = 0; x < P.numEdges; x++) {
    if (st.e[x] !== E_UNKNOWN || !validEdge(P, x)) continue;
    const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
    if (st.cell[a] === SHADED || st.cell[b] === SHADED) continue;
    if (find(a) === find(b)) out.push(firing([setEdge(x, E_OFF)], { edge: x }));
  }
  return out;
}

/** pairedEnds with just two open ends: they must join each other (Medium); pairedEnds itself keeps the areas with four or six. */
export const twoEndsJoin = (P, st) => pairedEnds(P, st).filter((f) => f.info.k === 2);

export const pairedEndsMany = (P, st) => pairedEnds(P, st).filter((f) => f.info.k > 2);
