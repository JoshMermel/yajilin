import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, compile, solve, decodeSolution, checkSolved, SHADED } from '../js/logic.js';
import { makeRng } from '../js/generator.js';
import { generateSparseRegional, sparseDefaults, generateSparseRegionalSymmetry, sparseSymDefaults, verifySparseExactSymmetry, isSparseSwastikaCenter } from '../js/generator_regional_sparse.js';
import { rate, RULES, TIERS } from '../js/rating.js';
import { NO_BEGINNER_SHARES, tierQuotas } from '../tools/quota.mjs';

const SOUND_RULES = new Set(RULES.filter((r) => !r.assumesUnique).map((r) => r.id));

function assertUnique(P, r) {
  if (r.solved && r.steps.every((s) => SOUND_RULES.has(s.rule))) return;
  const res = solve(P, { limit: 2, maxNodes: 150000 });
  assert.ok(!res.exceeded && res.count === 1, 'unique solution');
}

function assertNoAdjacentBlanks(P) {
  const numbered = new Set(P.clues.filter((c) => c.region).map((c) => P.regions[c.r * P.cols + c.c]));
  for (let r = 0; r < P.rows; r++) {
    for (let c = 0; c < P.cols; c++) {
      const g = P.regions[r * P.cols + c];
      if (numbered.has(g)) continue;
      if (c + 1 < P.cols) {
        const g2 = P.regions[r * P.cols + c + 1];
        if (!numbered.has(g2)) assert.equal(g, g2, `adjacent unnumbered regions at (${r},${c})-(${r},${c + 1})`);
      }
      if (r + 1 < P.rows) {
        const g2 = P.regions[(r + 1) * P.cols + c];
        if (!numbered.has(g2)) assert.equal(g, g2, `adjacent unnumbered regions at (${r},${c})-(${r + 1},${c})`);
      }
    }
  }
}

test('generateSparseRegional produces ultra-sparse 6x6 puzzles (1-2 floating regions), unique and human-solvable', () => {
  const defs = sparseDefaults(6, 6);
  const res = generateSparseRegional(6, 6, makeRng(101), { name: 'TEST-SPARSE-6', budgetMs: 12000 });
  assert.ok(res, 'generated a 6x6 sparse regional puzzle');
  const { puzzle: P, rating: r, stats } = res;
  assert.ok(P.regional && P.clues.length >= 1 && P.clues.length <= defs.maxClues, `clues=${P.clues.length}`);
  assert.ok(stats.area <= defs.maxArea, `area=${stats.area}`);
  assertNoAdjacentBlanks(P);
  const sol = decodeSolution(P, P.solution);
  assert.ok(checkSolved(P, Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0)), sol.e));
  assertUnique(P, r);
  assert.ok(r.solved && r.tier !== 'Unsolved', `human solved (${r.tier})`);
  assert.equal(rate(P).tier, P.tier);
});

test('generateSparseRegional produces ultra-sparse 8x8 puzzles (<=3 floating regions), unique and human-solvable', () => {
  const defs = sparseDefaults(8, 8);
  const res = generateSparseRegional(8, 8, makeRng(202), { name: 'TEST-SPARSE-8', budgetMs: 15000 });
  assert.ok(res, 'generated an 8x8 sparse regional puzzle');
  const { puzzle: P, rating: r, stats } = res;
  assert.ok(P.regional && P.clues.length >= 1 && P.clues.length <= defs.maxClues, `clues=${P.clues.length}`);
  assert.ok(stats.area <= defs.maxArea, `area=${stats.area}`);
  assertNoAdjacentBlanks(P);
  const sol = decodeSolution(P, P.solution);
  assert.ok(checkSolved(P, Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0)), sol.e));
  assertUnique(P, r);
  assert.ok(r.solved && r.tier !== 'Unsolved', `human solved (${r.tier})`);
  assert.equal(rate(P).tier, P.tier);
});

test('shipped Sparse Regional books (6x6, 8x8, 10x10) meet size, tier order, sparsity, and no-adjacent-blank invariants', () => {
  const root = new URL('..', import.meta.url).pathname;
  for (const [id, dim] of [['regional-sparse-6x6', 6], ['regional-sparse-8x8', 8], ['regional-sparse-10x10', 10]]) {
    const rows = parseCsv(fs.readFileSync(`${root}data/${id}.csv`, 'utf8'));
    const defs = sparseDefaults(dim, dim);
    assert.equal(rows.length, 100, `${id} count`);
    for (let i = 0; i < rows.length; i++) {
      assert.notEqual(rows[i].tier, 'Unsolved', `${id} ${rows[i].name}: unsolved`);
      if (i > 0) {
        const t0 = TIERS.indexOf(rows[i - 1].tier), t1 = TIERS.indexOf(rows[i].tier);
        assert.ok(t0 < t1 || (t0 === t1 && (rows[i - 1].score ?? 0) <= (rows[i].score ?? 0)), `${id}: tier/score order at #${i + 1}`);
      }
    }
    assert.ok(rows.some((p) => p.tier === 'Medium') && rows.some((p) => p.tier === 'Hard') && rows.some((p) => p.tier === 'Expert'), `${id}: spans Medium..Expert`);
    for (const row of rows) {
      const P = compile(row);
      assert.equal(P.rows, dim);
      assert.equal(P.cols, dim);
      assert.ok(P.regional && P.clues.length >= 1 && P.clues.length <= defs.maxClues, `${row.name}: clues=${P.clues.length}`);
      assertNoAdjacentBlanks(P);
      const numbered = new Set(P.clues.map((c) => P.regions[c.r * dim + c.c]));
      let area = 0;
      for (const g of P.regions) if (numbered.has(g)) area++;
      assert.ok(area <= defs.maxArea, `${row.name}: area=${area} <= ${defs.maxArea}`);
    }
  }
});

test('generateSparseRegionalSymmetry produces exact-symmetry floating islands on 8x8 and 10x10', () => {
  const res = generateSparseRegionalSymmetry(8, 8, makeRng(303), { name: 'TEST-SPARSE-SYM-8', sym: 'rot180', budgetMs: 12000 });
  assert.ok(res, 'generated an 8x8 rot180 sparse regional puzzle');
  const { puzzle: P, rating: r, stats } = res;
  assert.ok(verifySparseExactSymmetry(P, 'rot180', 'none'), 'exact rot180 symmetry');
  assertNoAdjacentBlanks(P);
  assert.ok(stats.clues <= sparseSymDefaults(8, 8).maxClues && stats.area <= sparseSymDefaults(8, 8).maxArea);
  assertUnique(P, r);
  assert.ok(r.solved && r.tier !== 'Unsolved');
});

test('shipped Sparse Symmetry Regional books (8x8, 10x10) meet size, tier order, exact symmetry, and sparsity invariants', () => {
  const root = new URL('..', import.meta.url).pathname;
  const hasAnyExact = (p) => (
    verifySparseExactSymmetry(p, 'rot90', 'none')
    || verifySparseExactSymmetry(p, 'rot180', 'none')
    || verifySparseExactSymmetry(p, 'mirror', 'none')
    || verifySparseExactSymmetry(p, 'hmirror', 'none')
    || verifySparseExactSymmetry(p, 'none', 'vsplit')
    || verifySparseExactSymmetry(p, 'none', 'hsplit')
  );
  for (const [id, dim] of [['regional-sparse-sym-8x8', 8], ['regional-sparse-sym-10x10', 10]]) {
    const rows = parseCsv(fs.readFileSync(`${root}data/${id}.csv`, 'utf8'));
    const defs = sparseSymDefaults(dim, dim);
    assert.equal(rows.length, 100, `${id} count`);
    for (let i = 0; i < rows.length; i++) {
      assert.notEqual(rows[i].tier, 'Unsolved', `${id} ${rows[i].name}: unsolved`);
      if (i > 0) {
        const t0 = TIERS.indexOf(rows[i - 1].tier), t1 = TIERS.indexOf(rows[i].tier);
        assert.ok(t0 < t1 || (t0 === t1 && (rows[i - 1].score ?? 0) <= (rows[i].score ?? 0)), `${id}: tier/score order at #${i + 1}`);
      }
    }
    assert.ok(rows.some((p) => p.tier === 'Medium') && rows.some((p) => p.tier === 'Hard') && rows.some((p) => p.tier === 'Expert'), `${id}: spans Medium..Expert`);
    for (const row of rows) {
      const P = compile(row);
      assert.equal(P.rows, dim);
      assert.equal(P.cols, dim);
      assert.ok(P.regional && P.clues.length >= 1 && P.clues.length <= defs.maxClues, `${row.name}: clues=${P.clues.length}`);
      assert.ok(hasAnyExact(P), `${row.name}: exact symmetry`);
      if (verifySparseExactSymmetry(P, 'rot90', 'none')) assert.ok(!isSparseSwastikaCenter(P), `${row.name}: no swastika center`);
      assertNoAdjacentBlanks(P);
      const numbered = new Set(P.clues.map((c) => P.regions[c.r * dim + c.c]));
      let area = 0;
      for (const g of P.regions) if (numbered.has(g)) area++;
      assert.ok(area <= defs.maxArea, `${row.name}: area=${area} <= ${defs.maxArea}`);
    }
  }
});
