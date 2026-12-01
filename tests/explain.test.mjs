import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, solve } from '../js/logic.js';
import { rate, RULE_IDS } from '../js/rating.js';
import { explainStep, describeMarks } from '../js/explain.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

test('every step of every rated puzzle can be explained', () => {
  const rand = rng(31337);
  const seen = new Set();
  let puzzles = 0;
  for (let t = 0; t < 30000 && puzzles < 60; t++) {
    const rows = 4 + ((rand() * 2) | 0), cols = 4 + ((rand() * 3) | 0), n = 2 + ((rand() * 5) | 0);
    const cells = [...Array(rows * cols).keys()], clues = [];
    for (let k = 0; k < n; k++) {
      const i = cells.splice((rand() * cells.length) | 0, 1)[0];
      clues.push({ r: (i / cols) | 0, c: i % cols, d: (rand() * 4) | 0, n: (rand() * 3) | 0 });
    }
    const P = compile({ name: 'x', rows, cols, clues });
    if (solve(P, { limit: 2 }).count !== 1) continue;
    puzzles++;
    for (const step of rate(P).steps) {
      if (step.info && step.info.bookkeeping) continue;   // bookkeeping is charged but has nothing to show
      const e = explainStep(P, step);
      seen.add(step.rule);
      assert.ok(e.text.length > 20 && !/undefined|NaN/.test(e.text), `${step.rule}: ${e.text}`);
      assert.ok(describeMarks(e.targets).length > 0, `${step.rule} marks nothing`);
      assert.ok(e.sourceCells.every((c) => c >= 0 && c < P.N), step.rule);
    }
  }
  assert.ok(puzzles >= 30, `only ${puzzles} puzzles`);
  // the common rules must all have been explained at least once
  for (const id of ['clueDone', 'clueFull', 'shadedNeighbor', 'deadEnd', 'forcedExits', 'imagine', 'noEarlyClose']) {
    assert.ok(seen.has(id), `${id} never occurred`);
  }
  assert.ok(RULE_IDS.length > 0);
});

test('a lookahead step says how many lines the box forces and hands the board those lines to draw dashed', async () => {
  const { compile, initialState, cluesFromString } = await import('../js/logic.js');
  const { nextStep, applySets, RULES } = await import('../js/rating.js');
  // (a book puzzle that still needs a chain after the Medium rules: the position where the solver first has to imagine something; the old
  // short-chain rule, still in the table for the generator's solvability check, finds a firing there)
  const P = compile({ name: 'sfl', rows: 8, cols: 8, clues: cluesFromString('1:5:U:0;2:5:L:1;2:7:D:1;3:0:U:0;3:2:U:0;3:3:U:1;4:0:R:1;5:2:U:1;6:4:D:0;6:5:R:0;7:0:R:0;7:7:L:0') });
  const st = initialState(P);
  for (let g = 0; g < 300; g++) {
    const step = nextStep(P, st);
    if (!step || step.rule.startsWith('imagine')) break;
    applySets(st, step.sets);
  }
  const f = RULES.find((r) => r.id === 'shadeShortChain').find(P, st, {})[0];
  assert.ok(f, 'the puzzle needs a short-chain step');
  const step = { rule: 'shadeShortChain', info: f.info, sets: f.sets };
  const e = explainStep(P, step, st);
  assert.match(e.text, /would force \d+ line segments? \(dashed\)/);
  assert.ok(e.chain.length > 0 && e.chain.every((x) => x >= 0 && x < P.numEdges));
  assert.equal(explainStep(P, step).chain.length, 0, 'without a position there is nothing to draw');
});

test('boxStarvesClueByLines talks about the lines the box forces, dashed', async () => {
  const { compile, initialState, LOOP } = await import('../js/logic.js');
  const { RULES } = await import('../js/rating.js');
  // a 1-arrow pointing left along the bottom row of a 3x5 board, with B3 on the loop: a box at B2 would force A3-B3 and B3-C3
  const P = compile({ name: 'bsc2', rows: 3, cols: 5, clues: [{ r: 2, c: 3, d: 3, n: 1 }] });
  const st = initialState(P); st.cell[2 * 5 + 1] = LOOP;
  const f = RULES.find((r) => r.id === 'boxStarvesClueByLines').find(P, st, {}).find((x) => x.info.cell === 1 * 5 + 1);
  const e = explainStep(P, { rule: 'boxStarvesClueByLines', info: f.info, sets: f.sets }, st);
  assert.match(e.text, /^A box at B2 would force the dashed lines, which violates the 1← clue at D3\.$/);
  assert.ok(e.chain.length >= 2 && e.chain.every((x) => x >= 0 && x < P.numEdges));
});

// two puzzles of the old Sparse books, whose hints imagine boxes and dots
const SPARSE_PAIR = 'name,rows,cols,clues,solution,rules,tier,score,boxes\nSPARSE-8X8-BOTH-29,8,8,1:2:R:0;2:0:R:0;3:4:Z:2;3:6:L:0;6:6:Q:0,6aacx6ac3c#3a969#3c6ac3c6c39#5#553cx69695x3c3c3c3cx3a9#5x3aaaaa9,tryCell,Hard,2103,\nSPARSE-8X8-BOTH-30,8,8,1:1:R:0;1:6:Z:4;6:5:R:0;7:3:L:1,6aacx6ac5#6969#556969x695569x69x539x696c5x6c3a953c53c#69x39#3a9x,tryCell,Hard,2552,';

test('an imagined box or dot is told step by step, the lines it forces are drawn dashed, and the chain ends in what breaks', async () => {
  const fs = await import('node:fs');
  const { compile, parseCsv, initialState, SHADED, LOOP, E_ON } = await import('../js/logic.js');
  const { nextMarkableStep } = await import('../js/hintstep.js');
  const [raw] = parseCsv(SPARSE_PAIR);
  const P = compile(raw);
  const cells = new Uint8Array(P.N), edges = new Uint8Array(P.numEdges);
  for (const i of P.boxIdx) cells[i] = 1;
  const imagined = [];
  for (let n = 0; n < 300; n++) {                                     // press Hint and mark the first firing, as a player does
    const st = initialState(P);
    for (let i = 0; i < P.N; i++) if (P.clueAt[i] < 0) { if (cells[i] === 1) st.cell[i] = SHADED; else if (cells[i] === 2) st.cell[i] = LOOP; }
    for (let x = 0; x < P.numEdges; x++) if (edges[x]) st.e[x] = E_ON;
    const nx = nextMarkableStep(P, st);
    if (!nx) break;
    const f = nx.res.firings[0];
    const e = explainStep(P, { rule: nx.res.rule, tier: nx.res.tier, weight: nx.res.weight, sets: f.sets, info: f.info }, st);
    if (nx.res.rule.startsWith('imagine')) imagined.push({ e, f });
    for (const [k, i, v] of f.sets) { if (k === 'c') cells[i] = v === SHADED ? 1 : 2; else if (v === E_ON) edges[i] = 1; }
  }
  assert.ok(imagined.length > 0, 'the puzzle needs an imagined box or dot');
  for (const { e, f } of imagined) {
    const word = f.info.hyp === 'box' ? 'a box' : 'a dot';
    assert.match(e.text, new RegExp(`^Imagine ${word} at [A-Z]\\d+(: .+)?, and then .+\\. So [A-Z]\\d+ is a ${f.info.hyp === 'box' ? 'dot' : 'box'}\\.$`), e.text);
    assert.deepEqual(e.roles.focus, [f.info.cell]);
    assert.ok(e.chain.every((x) => x >= 0 && x < P.numEdges));
    if (/\(dashed\)/.test(e.text)) assert.ok(e.chain.length > 0, 'the dashed lines are handed to the board');
  }
});

test('boxStarvesClueByPlacements says what the clue still needs against the room its line has, and draws the forced lines dashed', async () => {
  const { RULES, closure, FIRST_LOOKAHEAD } = await import('../js/rating.js');
  const { initialState, cluesFromString } = await import('../js/logic.js');
  const S = '0:0:V:-1;0:1:V:-1;0:2:D:0;0:3:V:-1;0:4:V:-1;0:5:D:3;0:6:V:-1;0:7:V:-1;0:8:D:2;0:9:V:-1;1:0:V:-1;1:1:V:-1;1:9:V:-1;2:0:R:2;2:9:L:2;3:0:V:-1;3:5:V:-1;3:9:V:-1;4:0:V:-1;4:1:V:-1;4:4:V:-1;4:7:V:-1;4:9:V:-1;5:0:R:2;5:8:V:-1;5:9:L:2;6:0:V:-1;6:9:V:-1;7:0:V:-1;7:2:V:-1;7:9:V:-1;8:0:R:0;8:5:V:-1;8:9:L:0;9:0:V:-1;9:1:V:-1;9:2:U:0;9:3:V:-1;9:4:V:-1;9:5:U:3;9:6:V:-1;9:7:V:-1;9:8:U:2;9:9:V:-1';
  const P = compile({ name: 's', rows: 10, cols: 10, clues: cluesFromString(S) });
  const rule = RULES.find((r) => r.id === 'boxStarvesClueByPlacements');
  const st = initialState(P);
  const NEW_RULES = ['dotShortChain', 'dotForcesLines', 'twoEndsJoin', 'shadeFewLines', 'segmentShortChain', 'parityPocket', 'segmentStarvesClue', 'chokepoint', 'chokepointArea'];   // (they would get there first)
  closure(P, st, RULES.slice(0, FIRST_LOOKAHEAD).filter((r) => r.id !== rule.id && !NEW_RULES.includes(r.id)).map((r) => r.id));
  const f = rule.find(P, st, {})[0];
  const ex = explainStep(P, { rule: rule.id, info: f.info, sets: f.sets }, st);
  assert.match(ex.text, /^A box at I2 would force the dashed lines, and then the 2→ clue at A3 could not fit its boxes: it would still need 2 more boxes, but only D3 is left open on its line\.$/);
  assert.ok(ex.chain.length > 0, 'the forced lines are drawn dashed');
  assert.deepEqual(ex.roles.focus, [f.info.cell]);
});

const WRONG_CLUE_PUZZLE = 'name,rows,cols,clues,solution,rules,tier,score,boxes,regions\nY6x6_s8009_3,6,6,0:5:D:1;1:2:Z:0;1:3:C:1;3:1:D:0;4:2:U:0,6aaac#3c##3c696aa95#3acx3c#x3cx3aaa9,shadeFewLines,Medium,235,,';

test('hint texts and highlights: no "exit" role, an imagined step names the clue that really needs the box, no cell is listed twice, drawn lines are handed to the board', async () => {
  const fs = await import('node:fs');
  const { parseCsv, initialState, SHADED, LOOP, E_ON, colName } = await import('../js/logic.js');
  const { nextMarkableStep } = await import('../js/hintstep.js');
  const name = (P, i) => `${colName(i % P.cols)}${((i / P.cols) | 0) + 1}`;
  let imagined = 0, checkedClues = 0, dashed = 0;
  for (const [file, names] of [[null, ['SPARSE-8X8-BOTH-29', 'SPARSE-8X8-BOTH-30']], ['12x12.csv', [84, 333]], ['frame-experiment.csv', [1, 2]], [null, ['Y6x6_s8009_3']]]) {   // (the last: the imagined step that used to blame the wrong clue)
    const all = parseCsv(file ? fs.readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8') : names[0].startsWith('SPARSE') ? SPARSE_PAIR : WRONG_CLUE_PUZZLE);
    for (const q of names.map((n) => (typeof n === 'string' ? all.find((p) => p.name === n) : all[n % all.length]))) {
      const P = compile(q);
      const cells = new Uint8Array(P.N), edges = new Uint8Array(P.numEdges);
      for (const i of P.boxIdx) cells[i] = 1;
      for (let n = 0; n < 300; n++) {
        const st = initialState(P);
        for (let i = 0; i < P.N; i++) if (P.clueAt[i] < 0) { if (cells[i] === 1) st.cell[i] = SHADED; else if (cells[i] === 2) st.cell[i] = LOOP; }
        for (let x = 0; x < P.numEdges; x++) if (edges[x]) st.e[x] = E_ON;
        const nx = nextMarkableStep(P, st);
        if (!nx) break;
        const f = nx.res.firings[0];
        const e = explainStep(P, { rule: nx.res.rule, tier: nx.res.tier, weight: nx.res.weight, sets: f.sets, info: f.info }, st);
        assert.equal(e.roles.exit, undefined, `${nx.res.rule} has no exit role`);
        assert.ok(/[.]$/.test(e.text), `${nx.res.rule} ends its sentence: ${e.text}`);
        if (/\(dashed\)/.test(e.text) && nx.res.rule.startsWith('segment')) { dashed++; assert.ok(e.chain.length > 0, `${nx.res.rule}: the dashed lines are drawn`); }
        if (nx.res.rule.startsWith('imagine')) {
          imagined++;
          const im = e.imagined, shownAs = new Set([...im.shaded, ...im.loop]);       // what the move forces is drawn as a what-if
          for (const i of shownAs) assert.ok(st.cell[i] === 0 && i !== f.info.cell, `imagined cell ${name(P, i)} is undecided and not the imagined cell`);
          for (const m of e.text.matchAll(/would need (?:a box|boxes) at ([^;,.]*(?:, [^;,.]*)*?)(?=[;,.]| and then)/g)) for (const c of m[1].split(/, | and /).filter(Boolean)) assert.ok(im.shaded.some((i) => name(P, i) === c), `${c} is named as a forced box but not drawn: ${e.text}`);
          for (const m of e.text.matchAll(/([A-Z]+\d+(?:, [A-Z]+\d+)*(?: and [A-Z]+\d+)?) would be (?:a dot|dots), since/g)) for (const c of m[1].split(/, | and /)) assert.ok(im.loop.some((i) => name(P, i) === c), `${c} is named as a forced dot but not drawn: ${e.text}`);
          for (const m of e.text.matchAll(/the \S+ clue at ([A-Z]+\d+) would need (?:a box|boxes) at ([^;,.]*(?:, [^;,.]*)*?)(?=[;,.]| and then)/g)) {
            const k = P.clues.findIndex((c) => name(P, c.r * P.cols + c.c) === m[1]);
            const cellsNamed = m[2].split(/, | and /).filter(Boolean);
            assert.equal(new Set(cellsNamed).size, cellsNamed.length, `a cell is listed twice: ${e.text}`);
            for (const c of cellsNamed) { checkedClues++; assert.ok(P.rays[k].some((i) => name(P, i) === c), `${m[1]} does not count ${c}: ${e.text}`); }
          }
        }
        for (const [k, i, v] of f.sets) { if (k === 'c') cells[i] = v === SHADED ? 1 : 2; else if (v === E_ON) edges[i] = 1; }
      }
    }
  }
  assert.ok(imagined > 0 && checkedClues > 0, `imagined ${imagined}, clue claims checked ${checkedClues}`);
});

test('a starved clue says what would fit, and a colour step names the cells it settles', async () => {
  const fs = await import('node:fs');
  const { parseCsv, initialState } = await import('../js/logic.js');
  const { RULES, nextStep, applySets } = await import('../js/rating.js');
  const rules = RULES.filter((r) => ['colorBalance', 'segmentStarvesClue', 'boxStarvesClueByPlacements'].includes(r.id));
  const seen = new Set();
  for (const book of ['8x8', 'regional-mixed']) {
    for (const raw of parseCsv(fs.readFileSync(new URL(`../data/${book}.csv`, import.meta.url), 'utf8')).filter((_, i) => i % 12 === 0)) {
      const P = compile(raw), st = initialState(P);
      for (let k = 0; k < 120; k++) {
        const step = nextStep(P, st);
        if (!step) break;
        for (const r of rules) for (const f of r.find(P, st, { upto: 99 }).slice(0, 2)) {
          const { text } = explainStep(P, { rule: r.id, tier: r.tier, weight: r.weight, sets: f.sets, info: f.info }, st);
          assert.doesNotMatch(text, /only \d+ fit\b|only 0 |marked cells: (it|all)|without room|into only 1 /, text);
          if (r.id === 'colorBalance' && f.info.cells.length <= 4) assert.match(text, /\. So [A-Z]+\d+.* (is a|are) (box|boxes|dot|dots)\.$/, text);
          seen.add(r.id);
        }
        if (!applySets(st, step.sets)) break;
      }
    }
  }
  assert.deepEqual([...seen].sort(), rules.map((r) => r.id).sort(), 'each sentence was met');
});
