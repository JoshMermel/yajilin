// Why does an imagined mark break a hex position? The propagation in logic.js finds the contradiction but cannot say how; this redoes the same easy
// reasoning one fact at a time, remembering what each fact was concluded from, and then tells the story of only the facts the contradiction needs:
//
//   If E7 were a dot:
//     1. Clue E9 needs both E4 and E1 to reach 2 boxes, so both become boxes.
//     2. Box E1 leaves D1 with only two ways out (E2 and D2), forcing lines to both (dashed) — putting D2 on the loop.
//     3. Box E4 forces D4 to be a dot (boxes never touch).
//     4. Clue D7 asks for 1 box, but its line only has room for 0.
//   So E7 must be a box.
//
// The rules are the ones propagate() uses: a box's neighbours are on the loop; an undecided cell with fewer than two neighbours it could join is a box;
// a loop cell with exactly two such neighbours joins both, with two lines it takes no more; an arrow with all its boxes leaves the rest of its line to the
// loop, one with exactly as many open cells as it needs makes them all boxes; and a line that would close a loop that leaves out other loop cells is no line.
// The contradictions: too many or too few boxes on a line, a loop cell with fewer than two ways out or with three lines, two touching boxes, and a loop
// that closes early. Pure (no DOM).
import { UNKNOWN, SHADED, LOOP, E_UNKNOWN, E_ON, E_OFF } from './logic.js';

const list = (xs) => (xs.length > 2 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs.join(' and '));
const plural = (n, one, many) => (n === 1 ? one : many);

/**
 * Explain why imagining `assume` on top of `base` (a solver state: the player's marks, with every cell a segment touches on the loop) cannot be right.
 * assume: { kind: 'cell', i, v: SHADED | LOOP } or { kind: 'edge', x, v: E_ON | E_OFF }.  name(i): a cell's name ("C4").
 * Returns { text, intro, items, verdict, roles: { clue, range, problem, focus }, imagined: { shaded, loop }, chain: [segments], steps: n }
 * or null if this reasoning finds no contradiction (the caller then falls back to a plainer sentence).
 */
export function explainImagine(P, base, assume, name) {
  const { N, K, nb, ed, edgeA, edgeB, clueAt } = P;
  const cell = Int8Array.from(base.cell), e = Int8Array.from(base.e);
  const facts = [], fc = new Int32Array(N).fill(-1), fe = new Int32Array(P.numEdges).fill(-1);
  let contra = null, changed = true;
  const add = (kind, idx, val, rule, ref, deps, hidden = false, extra = null) => {
    const id = facts.length;
    facts.push({ id, kind, idx, val, rule, ref, deps: deps.filter((d) => d >= 0), hidden, extra });
    if (kind === 'c') { cell[idx] = val; fc[idx] = id; } else { e[idx] = val; fe[idx] = id; }
    changed = true;
    return id;
  };
  const fail = (rule, ref, deps, cells = [], arrows = [], count = 0, ways = []) => { if (!contra) contra = { rule, ref, deps: deps.filter((d) => d >= 0), cells, arrows, count, ways }; };

  // the neighbours of i the loop could still use (a direction each), and what rules the others out
  const exits = (i) => { const out = []; for (let d = 0; d < K; d++) { const j = nb[i * K + d]; if (j >= 0 && cell[j] !== SHADED && e[ed[i * K + d]] !== E_OFF) out.push(d); } return out; };
  const blockers = (i) => { const out = []; for (let d = 0; d < K; d++) { const j = nb[i * K + d]; if (j < 0) continue; if (cell[j] === SHADED) out.push(fc[j]); else if (e[ed[i * K + d]] === E_OFF) out.push(fe[ed[i * K + d]]); } return out; };
  const onLines = (i) => { const out = []; for (let d = 0; d < K; d++) { const x = ed[i * K + d]; if (x >= 0 && e[x] === E_ON) out.push(x); } return out; };
  // neighbours whose newly-imagined state closed off an exit of i
  const newBlockers = (i) => {
    const newBoxes = [], allBoxes = [], newFull = [];
    for (let d = 0; d < K; d++) {
      const j = nb[i * K + d];
      if (j < 0) continue;
      if (cell[j] === SHADED) {
        allBoxes.push(j);
        if (fc[j] >= 0) newBoxes.push(j);
      } else {
        const x = ed[i * K + d], fid = fe[x];
        if (x >= 0 && e[x] === E_OFF && fid >= 0 && facts[fid].rule === 'full') newFull.push(j);
      }
    }
    return { newBoxes, allBoxes, newFull };
  };

  if (assume.kind === 'cell') add('c', assume.i, assume.v, 'imagine', -1, []); else add('e', assume.x, assume.v, 'imagine', -1, []);

  for (let pass = 0; changed && !contra && pass < 4 * N; pass++) {
    changed = false;
    for (let i = 0; i < N && !contra; i++) {
      if (clueAt[i] >= 0) continue;
      if (cell[i] === SHADED) {
        for (let d = 0; d < K && !contra; d++) {
          const j = nb[i * K + d];
          if (j < 0) continue;
          const x = ed[i * K + d];
          if (x >= 0 && e[x] === E_ON) fail('box-on-line', i, [fc[i], fe[x]], [i]);
          else if (cell[j] === SHADED) fail('box-touch', i, [fc[i], fc[j]], [i, j]);
          else if (cell[j] === UNKNOWN) add('c', j, LOOP, 'box-neighbor', i, [fc[i]]);
        }
      } else if (cell[i] === UNKNOWN) {
        const lines = onLines(i);
        if (lines.length) add('c', i, LOOP, 'edge-loop', -1, lines.map((x) => fe[x]), true);
        else if (exits(i).length < 2) add('c', i, SHADED, 'no-room', i, blockers(i), false, newBlockers(i));
      } else {                                                           // a loop cell
        const ex = exits(i), lines = onLines(i), own = fc[i];
        if (ex.length < 2) fail('loop-few', i, [own, ...blockers(i)], [i], [], 0, ex.map((d) => nb[i * K + d]));
        else if (lines.length > 2) fail('loop-many', i, [own, ...lines.map((x) => fe[x])], [i]);
        else if (lines.length === 2) { for (const d of ex) { const x = ed[i * K + d]; if (e[x] === E_UNKNOWN) add('e', x, E_OFF, 'full', i, [own, ...lines.map((y) => fe[y])], true); } }
        else if (ex.length === 2) {
          const info = { ways: ex.map((q) => nb[i * K + q]), ...newBlockers(i) };
          for (const d of ex) { const x = ed[i * K + d]; if (e[x] === E_UNKNOWN) add('e', x, E_ON, 'two-exits', i, [own, ...blockers(i)], false, info); }
        }
      }
    }
    for (let k = 0; k < P.clues.length && !contra; k++) {
      const cl = P.clues[k];
      if (cl.n < 0) continue;
      const ray = P.rays[k], shaded = ray.filter((i) => cell[i] === SHADED), open = ray.filter((i) => cell[i] === UNKNOWN), loop = ray.filter((i) => cell[i] === LOOP);
      if (shaded.length > cl.n) fail('arrow-over', k, shaded.map((i) => fc[i]), shaded, [k], shaded.length);
      else if (shaded.length + open.length < cl.n) fail('arrow-short', k, loop.map((i) => fc[i]), loop, [k], shaded.length + open.length);
      else if (open.length && shaded.length === cl.n) for (const i of open) add('c', i, LOOP, 'arrow-done', k, shaded.map((j) => fc[j]));
      else if (open.length && shaded.length + open.length === cl.n) for (const i of open) add('c', i, SHADED, 'arrow-full', k, loop.map((j) => fc[j]));
    }
    if (contra) break;
    // a loop that closes early, and the lines that would close one
    const parent = Array.from({ length: N }, (_, i) => i);
    const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
    let cycleAt = -1;
    for (let x = 0; x < P.numEdges; x++) {
      if (e[x] !== E_ON) continue;
      const ra = find(edgeA[x]), rb = find(edgeB[x]);
      if (ra === rb) cycleAt = edgeA[x]; else parent[ra] = rb;
    }
    const loopCells = []; for (let i = 0; i < N; i++) if (cell[i] === LOOP) loopCells.push(i);
    const lines = (root) => { const out = []; for (let x = 0; x < P.numEdges; x++) if (e[x] === E_ON && find(edgeA[x]) === root) out.push(fe[x]); return out; };
    if (cycleAt >= 0) {
      const root = find(cycleAt), other = loopCells.find((i) => find(i) !== root);
      if (other !== undefined) fail('early-close', cycleAt, [...lines(root), fc[other]], loopCells.filter((i) => find(i) === root).slice(0, 6));
      else {
        const cycDeps = lines(root);
        for (let i = 0; i < N; i++) if (clueAt[i] < 0 && cell[i] === UNKNOWN && find(i) !== root) add('c', i, SHADED, 'outside-cycle', cycleAt, cycDeps);
      }
    } else {
      const size = new Map();
      for (const i of loopCells) size.set(find(i), (size.get(find(i)) || 0) + 1);
      for (let x = 0; x < P.numEdges; x++) {
        const a = edgeA[x];
        if (a < 0 || e[x] !== E_UNKNOWN || clueAt[a] >= 0 || clueAt[edgeB[x]] >= 0 || cell[a] === SHADED || cell[edgeB[x]] === SHADED) continue;
        const r = find(a);
        if (r === find(edgeB[x]) && size.get(r) > 0 && size.get(r) < loopCells.length) {
          const other = loopCells.find((i) => find(i) !== r && fc[i] < 0) ?? loopCells.find((i) => find(i) !== r);
          add('e', x, E_OFF, 'close-off', x, [...lines(r), ...(other !== undefined ? [fc[other]] : [])]);
        }
      }
    }
  }
  if (!contra) return null;

  // the facts the contradiction needs, in the order they were concluded
  const needed = new Set(), stack = [...contra.deps];
  while (stack.length) { const id = stack.pop(); if (needed.has(id)) continue; needed.add(id); stack.push(...facts[id].deps); }
  const shown = facts.filter((f) => needed.has(f.id) && !f.hidden && f.rule !== 'imagine' && f.rule !== 'full');
  const groups = [];
  for (const f of shown) {
    const key = f.rule === 'no-room' ? `no-room:${(f.extra?.newBoxes || []).join(',')}` : f.rule === 'close-off' ? `close-off${f.idx}` : `${f.rule}:${f.ref}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.facts.push(f); else groups.push({ key, rule: f.rule, ref: f.ref, facts: [f] });
  }

  const roles = { clue: [], range: [], problem: [], focus: [] }, chain = [], imagined = { shaded: [], loop: [] };   // imagined: the boxes and dots the move forces (drawn as a what-if)
  const arrowCell = (k) => P.clues[k].r * P.cols + P.clues[k].c;
  const clueRef = (k) => (P.clues[k].region ? `Region ${P.clues[k].n} (at ${name(arrowCell(k))})` : P.clues[k].koburin ? `Clue ${P.clues[k].n} (at ${name(arrowCell(k))})` : `Clue ${name(arrowCell(k))}`);
  const placeOf = (k) => (P.clues[k].region ? 'in its region' : P.clues[k].koburin ? 'around it' : 'on its line');
  const cellsOf = (g) => g.facts.filter((f) => f.kind === 'c').map((f) => f.idx);
  const edgeBetween = (i, j) => { for (let d = 0; d < K; d++) if (nb[i * K + d] === j) return ed[i * K + d]; return -1; };

  const pieces = groups.map((g) => {
    const cs = cellsOf(g).map(name);
    switch (g.rule) {
      case 'box-neighbor':
        imagined.loop.push(...cellsOf(g));
        return `Box ${name(g.ref)} forces ${list(cs)} to be ${plural(cs.length, 'a dot', 'dots')} (boxes never touch).`;
      case 'arrow-done': {
        const n = P.clues[g.ref].n; roles.clue.push(arrowCell(g.ref)); roles.range.push(...P.rays[g.ref]); imagined.loop.push(...cellsOf(g));
        return n === 0
          ? `${clueRef(g.ref)} says 0, so ${list(cs)} ${placeOf(g.ref)} ${plural(cs.length, 'becomes a dot', 'become dots')}.`
          : `${clueRef(g.ref)} already has its ${n} ${plural(n, 'box', 'boxes')}, so ${list(cs)} ${placeOf(g.ref)} ${plural(cs.length, 'becomes a dot', 'become dots')}.`;
      }
      case 'arrow-full': {
        const n = P.clues[g.ref].n; roles.clue.push(arrowCell(g.ref)); roles.range.push(...P.rays[g.ref]); imagined.shaded.push(...cellsOf(g));
        const whom = cs.length === 1 ? cs[0] : cs.length === 2 ? `both ${list(cs)}` : `all of ${list(cs)}`;
        const res = cs.length === 1 ? `${cs[0]} becomes a box` : cs.length === 2 ? 'both become boxes' : 'they become boxes';
        return `${clueRef(g.ref)} needs ${whom} to reach ${n} ${plural(n, 'box', 'boxes')}, so ${res}.`;
      }
      case 'no-room': {
        imagined.shaded.push(...cellsOf(g));
        const info = g.facts[0].extra || {};
        const newB = (info.newBoxes || []).map(name);
        if (cs.length === 1 && newB.length) {
          return `${plural(newB.length, 'Box', 'Boxes')} ${list(newB)} ${plural(newB.length, 'leaves', 'leave')} ${cs[0]} with fewer than two ways out, so ${cs[0]} becomes a box.`;
        }
        const beside = [...new Set(g.facts.flatMap((f) => f.extra?.allBoxes || []))].map(name);
        return `${list(cs)} ${plural(cs.length, 'is', 'are')} left with fewer than two ways out${cs.length === 1 && beside.length ? ` (next to ${plural(beside.length, 'box', 'boxes')} ${list(beside)})` : ''}, so ${cs.length === 1 ? `${cs[0]} becomes a box` : 'they become boxes'}.`;
      }
      case 'two-exits': {
        const i = g.ref, info = g.facts[0].extra;
        const { ways, newBoxes = [], newFull = [] } = info;
        // Draw EVERY un-drawn forced exit edge so the diagram always matches the text ("both" really draws both).
        const newEdges = ways.map((w) => ({ w, x: edgeBetween(i, w) })).filter(({ x }) => x >= 0 && base.e[x] !== E_ON);
        for (const { x } of newEdges) chain.push(x);
        roles.range.push(i);
        // Surface any hidden edge-loop conclusion (an undecided neighbour put on the loop by one of these lines) that the proof relies on.
        const edgeFactIds = new Set(newEdges.map(({ x }) => fe[x]).filter((id) => id >= 0));
        const putOnLoop = ways.filter((w) => base.cell[w] === UNKNOWN && fc[w] >= 0 && facts[fc[w]].rule === 'edge-loop' && needed.has(fc[w]) && facts[fc[w]].deps.some((d) => edgeFactIds.has(d)));
        const wayNames = ways.map(name);
        let lead;
        if (newBoxes.length) lead = `${plural(newBoxes.length, 'Box', 'Boxes')} ${list(newBoxes.map(name))} ${plural(newBoxes.length, 'leaves', 'leave')} ${name(i)} with only two ways out (${list(wayNames)})`;
        else if (newFull.length) lead = `Filling ${list(newFull.map(name))} leaves ${name(i)} with only two ways out (${list(wayNames)})`;
        else lead = `${name(i)} has only two ways out (${list(wayNames)})`;
        const linePart = newEdges.length >= 2 ? ', forcing lines to both (dotted)' : newEdges.length === 1 ? `, forcing a line to ${name(newEdges[0].w)} (dotted)` : '';
        const loopPart = putOnLoop.length ? ` — putting ${list(putOnLoop.map(name))} on the loop` : '';
        return `${lead}${linePart}${loopPart}.`;
      }
      case 'outside-cycle':
        imagined.shaded.push(...cellsOf(g));
        return `Since those lines already form a closed loop, ${list(cs)} outside it must be ${plural(cs.length, 'a box', 'boxes')}.`;
      default:
        return `A line between ${name(edgeA[g.facts[0].idx])} and ${name(edgeB[g.facts[0].idx])} would close a loop that leaves out other loop cells, so there is no line there.`;
    }
  });

  const c = contra, cs = c.cells.map(name);
  roles.problem.push(...c.cells); for (const k of c.arrows) roles.clue.push(arrowCell(k));
  const broken = {
    'box-touch': () => `Boxes ${list(cs)} would touch.`,
    'box-on-line': () => `${name(c.ref)} would have to be both a box and on the loop.`,
    'loop-few': () => `${cs[0]} is on the loop with ${c.ways.length ? `only one way out (${c.ways.map(name)[0]})` : 'no way out'}, and a loop cell needs two.`,
    'loop-many': () => `${cs[0]} ends up with more than two lines.`,
    'arrow-over': () => `${clueRef(c.arrows[0])} ends up with ${c.count} ${plural(c.count, 'box', 'boxes')} ${placeOf(c.arrows[0])}, more than the ${P.clues[c.arrows[0]].n} it asks for.`,
    'arrow-short': () => `${clueRef(c.arrows[0])} asks for ${P.clues[c.arrows[0]].n} ${plural(P.clues[c.arrows[0]].n, 'box', 'boxes')}, but ${P.clues[c.arrows[0]].region ? 'its region' : P.clues[c.arrows[0]].koburin ? 'the cells around it' : 'its line'} only ${P.clues[c.arrows[0]].koburin ? 'have' : 'has'} room for ${c.count}.`,
    'early-close': () => `Those lines close a loop (${list(cs)}) that leaves out other loop cells.`,
  }[c.rule]();

  let intro, verdict;
  if (assume.kind === 'cell') {
    roles.focus.push(assume.i);
    const box = assume.v === SHADED;
    intro = `If ${name(assume.i)} were ${box ? 'a box' : 'a dot'}:`;
    verdict = `So ${name(assume.i)} must be ${box ? 'a dot' : 'a box'}.`;
  } else {
    const a = edgeA[assume.x], b = edgeB[assume.x];
    roles.focus.push(a, b);
    intro = assume.v === E_OFF ? `If there were no line between ${name(a)} and ${name(b)}:` : `If there were a line between ${name(a)} and ${name(b)}:`;
    verdict = assume.v === E_OFF ? `So the loop must run between ${name(a)} and ${name(b)}.` : `So there is no line between ${name(a)} and ${name(b)}.`;
  }
  const uniq = (xs) => [...new Set(xs)];
  for (const k of Object.keys(roles)) roles[k] = uniq(roles[k]);
  for (const k of Object.keys(imagined)) imagined[k] = uniq(imagined[k]).filter((i) => !(assume.kind === 'cell' && i === assume.i));
  const told = pieces.length > 8 ? [...pieces.slice(0, 4), `(${pieces.length - 7} more steps of the same kind follow.)`, ...pieces.slice(-3)] : pieces;       // a very long chain: its start and its end
  const items = [...told, broken];
  const text = `${intro} ${items.join(' ')} ${verdict}`;
  return { text, intro, items, verdict, roles, imagined, chain: uniq(chain), steps: pieces.length };
}
