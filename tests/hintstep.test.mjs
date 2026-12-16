import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, compile, cluesFromString, initialState, decodeSolution, checkSolved, SHADED, LOOP, E_ON } from '../js/logic.js';
import { nextSteps, applySets } from '../js/rating.js';
import { nextMarkableStep, isMarkable, promoteHint } from '../js/hintstep.js';
import { runHintTask } from '../js/hintwork.js';
import { explainStep } from '../js/explain.js';
import { nudgeOf } from '../js/hintui.js';

const root = new URL('..', import.meta.url).pathname;
const load = (id) => parseCsv(fs.readFileSync(`${root}data/${id}.csv`, 'utf8')).map(compile);

// the player's marks as a solver position, the way hintui.js builds it: shaded, dot and segment only (there is no "no segment" mark)
const marksToState = (P, m) => {
  const st = initialState(P);
  for (let i = 0; i < P.N; i++) { if (P.clueAt[i] >= 0) continue; if (m.cells[i] === 1) st.cell[i] = SHADED; else if (m.cells[i] === 2) st.cell[i] = LOOP; }
  for (let x = 0; x < P.numEdges; x++) if (m.edges[x]) st.e[x] = E_ON;
  return st;
};
const blank = (P) => ({ cells: new Uint8Array(P.N), edges: new Uint8Array(P.numEdges) });
// what a player does with the step that is shown: marks the first firing's boxes, dots and segments (the rest of the step they cannot mark)
const follow = (m, firing) => { for (const [kind, idx, v] of firing.sets) { if (kind === 'c') m.cells[idx] = v === SHADED ? 1 : v === LOOP ? 2 : m.cells[idx]; else if (v === E_ON) m.edges[idx] = 1; } };

test('isMarkable: a box, a dot or a segment is something to mark; ruling out a segment alone is not', () => {
  assert.equal(isMarkable({ sets: [['e', 3, 2]] }) || false, false, 'E_OFF only');
  assert.equal(isMarkable({ sets: [['c', 3, SHADED]] }), true);
  assert.equal(isMarkable({ sets: [['c', 3, LOOP]] }), true);
  assert.equal(isMarkable({ sets: [['e', 3, E_ON]] }), true);
  assert.equal(isMarkable({ sets: [['e', 3, 2], ['e', 4, E_ON]] }), true, 'mixed');
});

test('following the hint always makes progress and finishes the puzzle (the old hint repeated a "no segment" step forever)', () => {
  let silentSeen = 0, solved = 0, total = 0;
  for (const P of [...load('bonus-intro').slice(0, 30), ...load('8x8').slice(0, 25)]) {
    total++;
    const m = blank(P);
    let done = false;
    for (let step = 0; step < 600 && !done; step++) {
      const st = marksToState(P, m);
      const first = nextSteps(P, marksToState(P, m));
      const r = nextMarkableStep(P, st);
      assert.ok(r, `${P.name}: the hint has a step while the puzzle is unfinished`);
      if (first && !first.firings.some(isMarkable)) silentSeen++;
      assert.ok(r.res.firings.every(isMarkable), 'only steps with something to mark are shown');
      const before = JSON.stringify([...m.cells, ...m.edges]);
      follow(m, r.res.firings[0]);
      assert.notEqual(JSON.stringify([...m.cells, ...m.edges]), before, `${P.name}: the hint made no progress`);
      done = checkSolved(P, Uint8Array.from(m.cells, (v) => (v === 1 ? 1 : 0)), m.edges);
    }
    if (done) solved++;
  }
  assert.ok(silentSeen > 0, 'the test must meet at least one cheapest-step-is-silent position, or it proves nothing');
  assert.equal(solved, total, `${solved} of ${total} solved by following the hints`);
});

test('a silent step is skipped, reported as background, and the step that follows is shown', () => {
  let found = 0;
  outer: for (const P of load('bonus-intro').concat(load('8x8').slice(0, 40))) {
    const m = blank(P);
    for (let step = 0; step < 300; step++) {
      const probe = marksToState(P, m);
      const raw = nextSteps(P, probe);
      if (!raw) break;
      const st = marksToState(P, m);
      const r = nextMarkableStep(P, st);
      if (!r) break;
      if (!raw.firings.some(isMarkable)) {
        found++;
        assert.ok(r.background.length >= 1);
        assert.match(r.background[0].text, /./);
        assert.ok(r.background.every((b) => b.targets.segOn.length === 0 && b.targets.shaded.length === 0 && b.targets.loop.length === 0), 'background steps are silent ones only');
        assert.notEqual(r.res.rule + JSON.stringify(r.res.firings[0].sets), raw.rule + JSON.stringify(raw.firings[0].sets));
        break outer;
      }
      assert.equal(r.background.length, 0, 'nothing skipped when the cheapest step is markable');
      assert.equal(r.res.rule, raw.rule);
      follow(m, r.res.firings[0]);
    }
  }
  assert.equal(found, 1, 'found a position where the cheapest step is silent');
});

test('when there is nothing left to say (a finished board) there is no step', () => {
  const P = load('8x8')[0];
  const sol = decodeSolution(P, P.solution);
  const st = initialState(P);
  for (let i = 0; i < P.N; i++) if (P.clueAt[i] < 0) st.cell[i] = sol.cell[i];
  for (let x = 0; x < P.numEdges; x++) st.e[x] = sol.e[x];
  assert.equal(nextSteps(P, st), null, 'precondition: the solver has nothing to add either');
  assert.equal(nextMarkableStep(P, st), null);
});

test('reliesOn names only the skipped facts a step needs, not every fact passed on the way', async () => {
  const { reliesOn } = await import('../js/hintstep.js');
  let withBackground = 0, kept = 0, dropped = 0, total = 0;
  for (const P of load('8x8').slice(0, 25).concat(load('bonus-longway-12x12').slice(0, 20))) {
    const m = blank(P);
    for (let step = 0; step < 400; step++) {
      const st = marksToState(P, m);
      const r = nextMarkableStep(P, st);
      if (!r) break;
      for (const f of r.res.firings) {
        const used = reliesOn(P, st, r.res.rule, f, r.background);
        assert.ok(used.every((b) => r.background.includes(b)), 'only skipped facts are named');
        if (r.background.length) { withBackground++; kept += used.length; dropped += r.background.length - used.length; }
      }
      total++;
      follow(m, r.res.firings[0]);
    }
  }
  assert.ok(withBackground > 0, 'met steps that come after skipped facts');
  assert.ok(dropped > 0, `some skipped facts are not needed by the step shown (kept ${kept}, dropped ${dropped} over ${total} steps)`);
});

test('promoteHint: promotes a harder silent segment lookahead feeding a Beginner dead end (BONUS-SYMMETRIC-LAYOUT-8X8-052)', () => {
  const P = compile({ name: 'BONUS-SYMMETRIC-LAYOUT-8X8-052', rows: 8, cols: 8, clues: cluesFromString('0:0:R:0;0:6:D:1;0:7:D:0;1:0:D:0;2:2:R:0;2:3:L:0;2:5:R:0;3:5:U:0;4:2:L:0;5:2:U:0;5:4:R:0;5:5:D:0;6:7:U:0;7:0:R:1;7:1:U:0;7:7:L:1') });
  assert.ok(P);
  const idx = (s) => (parseInt(s.slice(1), 10) - 1) * P.cols + (s.charCodeAt(0) - 65);
  const edge = (a, b) => {
    const i = idx(a), j = idx(b);
    for (let d = 0; d < 4; d++) if (P.nb[i * 4 + d] === j) return P.ed[i * 4 + d];
    throw new Error(`not adjacent: ${a}-${b}`);
  };
  const m = blank(P);
  m.cells[idx('G8')] = 1;
  m.cells[idx('A5')] = 2;
  const chains = [
    ['A4', 'A3', 'B3', 'B2', 'B1', 'C1', 'C2', 'D2', 'D1', 'E1', 'F1', 'F2', 'E2', 'E3', 'E4'],
    ['B4', 'C4', 'D4'],
    ['B5', 'B6'],
    ['D5', 'D6', 'D7'],
    ['A6', 'A7', 'B7'],
    ['C7', 'C8', 'D8'],
    ['E5', 'F5', 'G5', 'G4', 'G3', 'G2', 'H2', 'H3', 'H4', 'H5', 'H6', 'G6', 'G7', 'F7', 'F8', 'E8'],
  ];
  for (const path of chains) for (let k = 0; k + 1 < path.length; k++) m.edges[edge(path[k], path[k + 1])] = 1;

  const taskRes = runHintTask({ kind: 'step', P, st: marksToState(P, m) });
  assert.equal(taskRes.kind, 'step');
  assert.equal(taskRes.res.rule, 'deadEnd');
  assert.ok(taskRes.relies[0]?.length === 1, 'harder silent prerequisite is resolved eagerly for first-press nudge');

  const f = taskRes.res.firings[0];
  const e = explainStep(P, { rule: taskRes.res.rule, tier: taskRes.res.tier, weight: taskRes.res.weight, sets: f.sets, info: f.info }, taskRes.st);
  const p = promoteHint(e, taskRes.relies[0]);

  assert.equal(p.promoted, true);
  assert.equal(p.nudgeTitle, 'Line lookahead · Medium');
  assert.equal(p.title, 'A line would force lines → Dead end · Medium');
  assert.deepEqual(nudgeOf(p.nudgeRoles, [idx('E7')]).roles.focus.slice().sort((a, b) => a - b), [idx('E7'), idx('E8')].sort((a, b) => a - b));
  assert.equal(nudgeOf(p.nudgeRoles, [idx('E7')]).roles.problem, undefined, 'nudge does not spoil where it breaks');
  assert.deepEqual(p.roles.focus, [idx('E7')]);
  assert.deepEqual(p.roles.problem, [idx('D8')]);
  assert.ok(p.chain.includes(edge('E7', 'E8')), 'hypothetical edge is drawn dotted');
  assert.ok(p.chain.includes(edge('D7', 'E7')), 'forced edge is drawn dotted');
  assert.deepEqual(p.segOff, [], 'no red X drawn on top of the dotted hypothetical line');
  assert.match(p.text, /^A line between E7 and E8 would force lines \(dotted\) that (?:leave D8 with just one way out|fill .+, leaving D8 with just one way out), so there is no line between E7 and E8\. Then E7 has fewer than two ways out/);
  assert.deepEqual(p.reliesTexts, []);
});

test('promoteHint: non-chain prerequisite draws segOff X, and non-promoted footnotes strip "(dashed)"', () => {
  const main = {
    rule: 'forcedExits', tier: 'Beginner', weight: 4,
    text: 'C3 has a line and one way left to go: the line continues there.',
    roles: { focus: [18] }, chain: [], imagined: { shaded: [], loop: [] },
    targets: { shaded: [], loop: [], segOn: [37], segOff: [] },
  };
  const noClose = {
    rule: 'noEarlyClose', tier: 'Beginner', weight: 6,
    text: 'C3 and C4 are the two ends of one path. A line between them would close the loop early, so there is none.',
    roles: { path: [18, 26] }, chain: [], imagined: { shaded: [], loop: [] },
    targets: { shaded: [], loop: [], segOn: [], segOff: [39] },
  };
  const p1 = promoteHint(main, [noClose]);
  assert.equal(p1.promoted, true);
  assert.equal(p1.title, 'No early close → Only two ways out · Beginner');
  assert.deepEqual(p1.segOff, [39]);
  assert.deepEqual(p1.roles.path, [18, 26]);
  assert.deepEqual(p1.chain, []);

  // Harder main step relying on an easier segment lookahead: not promoted, and "(dashed)" is stripped from the plain-text footnote
  const harderMain = {
    rule: 'imagineLong', tier: 'Hard', weight: 20,
    text: 'Imagine a box at A1, and then something breaks. So A1 is a dot.',
    roles: { focus: [0] }, chain: [5], imagined: { shaded: [], loop: [] },
    targets: { shaded: [], loop: [0], segOn: [], segOff: [] },
  };
  const easierSeg = {
    rule: 'segmentForcesLines', tier: 'Medium', weight: 14,
    text: 'A line between E7 and E8 would force lines (dashed) that leave D8 with just one way out. So there is no line between them.',
    roles: { focus: [52, 60], problem: [59] }, chain: [103], imagined: { shaded: [], loop: [] },
    targets: { shaded: [], loop: [], segOn: [], segOff: [105] },
  };
  const p2 = promoteHint(harderMain, [easierSeg]);
  assert.equal(p2.promoted, false);
  assert.equal(p2.title, 'Imagine a move (long) · Hard');
  assert.doesNotMatch(p2.reliesTexts[0], /\(dashed\)/);
});
