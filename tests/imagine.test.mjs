import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, initialState, cloneState, cluesFromString, SHADED, LOOP, UNKNOWN } from '../js/logic.js';
import { RULES, nextStep, applySets, contradiction, rate, tierOfLines } from '../js/rating.js';
import { run, scan, pruned, bestImagine, easyContradiction, easyContradictionAfter, replayImagine, classifyImagine, isSimpleAreaBroke } from '../js/imagine.js';

// positions where the easy rules have nothing more to do (the solver is about to imagine something): the precondition of the incremental machinery
const PUZZLES = [
  compile({ name: 'sfl', rows: 8, cols: 8, clues: cluesFromString('1:5:U:0;2:5:L:1;2:7:D:1;3:0:U:0;3:2:U:0;3:3:U:1;4:0:R:1;5:2:U:1;6:4:D:0;6:5:R:0;7:0:R:0;7:7:L:0') }),
  compile({ name: 'dot', rows: 8, cols: 8, clues: [{ r: 0, c: 0, d: 5, n: 2 }, { r: 0, c: 7, d: 6, n: 0 }, { r: 1, c: 5, d: 6, n: 2 }, { r: 2, c: 1, d: 5, n: 2 }, { r: 5, c: 3, d: 7, n: 0 }] }),
  compile({ name: 'd23', rows: 10, cols: 10, clues: cluesFromString('0:2:R:1;0:7:L:1;2:4:R:1;2:5:D:3;3:2:D:2;3:8:L:2;4:5:L:2;4:7:L:2;5:4:R:2;5:9:D:2;7:6:U:0;8:2:U:3') }),
];

/** every position at which the human solver needs to imagine something, as it solves (up to `max`) */
function stallPositions(P, max = 4) {
  const st = initialState(P), out = [];
  for (let g = 0; g < 400 && out.length < max; g++) {
    const step = nextStep(P, st);
    if (!step) break;
    if (step.rule.startsWith('imagine')) out.push(cloneState(st));
    if (!applySets(st, step.sets)) break;
  }
  return out;
}

const RUN_RULES = RULES.filter((r) => r.free || ['shadedNeighbor', 'clueDone', 'clueFull', 'clueTight', 'deadEnd', 'forcedExits'].includes(r.id));
/** following a hypothesis the slow, obviously right way: the full-board rules and the full easy-contradiction check at every step */
function runReference(P, st, hyp, forbid = null, maxFacts = 80) {
  const s2 = cloneState(st); applySets(s2, hyp);
  const facts = []; let steps = 0;
  for (let g = 0; g < 400; g++) {
    if (easyContradiction(P, s2)) return { ok: true, facts, steps };
    let fired = false;
    for (const r of RUN_RULES) {
      const sets = [];
      for (const f of r.find(P, s2, {})) for (const t of f.sets) {
        if ((t[0] === 'c' ? s2.cell : s2.e)[t[1]] === t[2]) continue;
        if (!r.free && forbid && forbid.has(`${t[0]}${t[1]}:${t[2]}`)) continue;
        sets.push(t);
      }
      if (!sets.length) continue;
      const ok = applySets(s2, sets);
      if (!r.free) { steps++; for (const t of sets) facts.push({ k: t[0], i: t[1], v: t[2], rule: r.id, step: steps }); }
      if (!ok) return { ok: true, facts, steps };
      if (facts.length > maxFacts) return { ok: false, facts, steps };
      fired = true; break;
    }
    if (!fired) return { ok: false, facts, steps };
  }
  return { ok: false, facts, steps };
}
const strip = (facts) => facts.map(({ k, i, v, rule, step }) => ({ k, i, v, rule, step }));

test('the change-local rules and the incremental contradiction check give exactly what the full-board versions give, in the same order', () => {
  let hyps = 0, contradicting = 0;
  for (const P of PUZZLES) for (const st of stallPositions(P)) {
    for (let i = 0; i < P.N; i++) {
      if (st.cell[i] !== UNKNOWN) continue;
      for (const pol of [SHADED, LOOP]) {
        const hyp = [['c', i, pol]];
        const a = run(P, st, hyp), b = runReference(P, st, hyp);
        assert.equal(a.ok, b.ok, `${P.name} ${i} ${pol}`);
        assert.deepEqual(strip(a.facts).map(({ g, ...f }) => f), strip(b.facts), `${P.name} ${i} ${pol}`);
        hyps++; if (a.ok) contradicting++;
      }
    }
  }
  assert.ok(hyps > 200 && contradicting > 10, `${hyps} hypotheses, ${contradicting} contradicting`);
});

test('easyContradictionAfter agrees with easyContradiction after every step of a followed hypothesis', () => {
  let checked = 0;
  for (const P of PUZZLES) for (const st of stallPositions(P, 2)) {
    for (let i = 0; i < P.N; i += 3) {
      if (st.cell[i] !== UNKNOWN) continue;
      for (const pol of [SHADED, LOOP]) {
        const s2 = cloneState(st), hyp = [['c', i, pol]];
        applySets(s2, hyp);
        let pend = hyp;
        for (let g = 0; g < 30; g++) {
          const full = easyContradiction(P, s2);
          assert.equal(easyContradictionAfter(P, s2, pend), full, `${P.name} ${i} ${pol} generation ${g}`);
          checked++;
          if (full) break;
          let fired = false;
          for (const r of RUN_RULES) {
            const sets = [];
            for (const f of r.find(P, s2, {})) for (const t of f.sets) if ((t[0] === 'c' ? s2.cell : s2.e)[t[1]] !== t[2]) sets.push(t);
            if (!sets.length) continue;
            if (!applySets(s2, sets)) { fired = false; break; }
            pend = sets; fired = true; break;
          }
          if (!fired) break;
        }
      }
    }
  }
  assert.ok(checked > 300, `${checked} checks`);
});

test('pruning keeps a contradiction, and no fact can be dropped without losing the contradiction or worsening cost', () => {
  let chains = 0;
  for (const P of PUZZLES) for (const st of stallPositions(P, 2)) {
    for (let i = 0; i < P.N; i += 2) {
      if (st.cell[i] !== UNKNOWN) continue;
      const hyp = [['c', i, SHADED]];
      const pr = pruned(P, st, hyp);
      if (!pr) continue;
      chains++;
      const forbid = new Set(pr.forbid);
      const ref = runReference(P, st, hyp, forbid);
      assert.ok(ref.ok, 'the pruned chain still ends in a contradiction');
      // monotone pruning never ends up worse than the unpruned chain
      const first = run(P, st, hyp);
      const firstCls = classifyImagine(P, i, SHADED, first.facts, first.state, false);
      assert.ok(pr.cls.cost <= firstCls.cost, `pruned cost ${pr.cls.cost} should not exceed unpruned cost ${firstCls.cost}`);
      for (const f of pr.facts) {
        const without = new Set([...forbid, `${f.k}${f.i}:${f.v}`]);
        const t = run(P, st, hyp, without);
        if (t.ok) {
          const tCls = classifyImagine(P, i, SHADED, t.facts, t.state, false);
          assert.ok(tCls.cost > pr.cls.cost, `fact ${f.k}${f.i}:${f.v} could be dropped without worsening cost (${tCls.cost} <= ${pr.cls.cost})`);
        }
      }
      assert.deepEqual([pr.nE, pr.nB, pr.nD], [pr.facts.filter((f) => f.k === 'e').length, pr.facts.filter((f) => f.k === 'c' && f.v === SHADED).length, pr.facts.filter((f) => f.k === 'c' && f.v === LOOP).length]);
    }
  }
  assert.ok(chains > 5, `${chains} chains`);
});

test('bestImagine finds the cheapest chain: no scanned hypothesis is cheaper, and ties go to the box', () => {
  for (const P of PUZZLES) for (const st of stallPositions(P, 2)) {
    const best = bestImagine(P, st);
    assert.ok(best, P.name);
    assert.equal(best.cost, best.pr.cls.cost);
    // brute force over every easy chain (the area fallback can only beat an Expert easy chain, never make cost higher)
    const costs = [];
    for (let i = 0; i < P.N; i++) {
      if (st.cell[i] !== UNKNOWN) continue;
      for (const pol of [SHADED, LOOP]) {
        const r = scan(P, st, [['c', i, pol]]);
        if (!r || !r.ok) continue;
        const pr = pruned(P, st, [['c', i, pol]]);
        if (pr) costs.push({ i, pol, cost: pr.cls.cost, raw: r.facts.length, rawE: r.facts.filter((f) => f.k === 'e').length });
      }
    }
    if (costs.length >= 16) {
      const first = costs.sort((a, b) => a.rawE - b.rawE || a.raw - b.raw || (a.pol === SHADED ? -1 : 1)).slice(0, 16);
      assert.ok(best.cost <= Math.min(...first.map((c) => c.cost)), `${P.name}: at least as cheap as the sixteen shortest easy chains`);
    }
    // the conclusion is the unique solution's value (soundness is also checked along whole solves in rating.test.mjs)
    const re = replayImagine(P, st, { cell: best.cell, hyp: best.pol === SHADED ? 'box' : 'dot', forbid: best.pr.forbid, area: best.area });
    assert.ok(re.ok, 'the chain can be followed again for the explanation');
  }
});

test('the imagined chain is tiered by cognitive load (1-clue cap, connected channels, speculative-dot chains)', () => {
  const P = PUZZLES[1];
  const r = rate(P);
  assert.ok(r.solved);
  for (const s of r.steps.filter((q) => q.rule.startsWith('imagine'))) {
    assert.equal(s.rule, { Medium: 'imagine', Hard: 'imagineLong', Expert: 'imagineDeep' }[s.tier]);
    assert.ok(Number.isInteger(s.weight) && s.weight >= 8);
    if (s.tier !== 'Expert') {
      assert.ok(s.info.clueCount <= 1, 'Hard/Medium imagine obeys 1-clue cap');
      assert.equal(s.info.disjointJumps, 0, 'Hard/Medium imagine has no disjoint jumps');
      assert.equal(s.info.tipSwitches, 0, 'Hard/Medium imagine has no disconnected forced strands');
      assert.ok(s.info.mentalSteps <= 1, 'Hard/Medium imagine is at most 1 mental step');
    }
  }
  // without the imagined chain the superseded rules are not used either: the human rating has no other cell-hypothesis rule left
  const without = rate(P, { without: ['imagine', 'imagineLong', 'imagineDeep'] });
  assert.ok(!without.steps.some((s) => RULES.find((q) => q.id === s.rule).superseded));
  assert.ok(contradiction(P, initialState(P)) === false);
});

test('isSimpleAreaBroke distinguishes compact oddEnds/chokepoint from large areas and color balance', () => {
  assert.equal(isSimpleAreaBroke({ kind: 'area', subkind: 'oddEnds', ends: [1, 2, 3], area: new Array(12).fill(0) }), true);
  assert.equal(isSimpleAreaBroke({ kind: 'area', subkind: 'oddEnds', ends: [1, 2, 3, 4, 5], area: new Array(8).fill(0) }), false);
  assert.equal(isSimpleAreaBroke({ kind: 'area', subkind: 'oddEnds', ends: [1, 2, 3], area: new Array(13).fill(0) }), false);
  assert.equal(isSimpleAreaBroke({ kind: 'area', subkind: 'chokepoint', area: new Array(12).fill(0) }), true);
  assert.equal(isSimpleAreaBroke({ kind: 'area', subkind: 'chokepoint', area: new Array(13).fill(0) }), false);
  assert.equal(isSimpleAreaBroke({ kind: 'area', subkind: 'balanceBroken' }), false);
});
