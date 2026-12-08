import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { solve, parseCsv, decodeSolution, checkSolved, SHADED } from '../js/logic.js';
import { rate, solvedByRules } from '../js/rating.js';
import { makeRng } from '../js/generator.js';
import {
  symmetrySpec, pointSymOps, fullSymOps, regionOrbits, verifyLayoutSymmetry, verifyExactClueSymmetry,
  symmetricRegionalLayout, exactSymmetricLoop, generateSymmetricRegional,
  isSwastikaCenter, classifyRegionalSymmetry,
} from '../js/generator_regional_symmetry.js';
import { proportionalAlloc, pickSpread } from '../tools/quota.mjs';

test('symmetrySpec validates dimensions and computes group orders', () => {
  assert.equal(symmetrySpec(8, 8, 'rot180', 'none').ops.length, 2);
  assert.equal(symmetrySpec(8, 8, 'mirror', 'none').ops.length, 2);
  assert.equal(symmetrySpec(8, 8, 'diagonal', 'none').ops.length, 2);
  assert.equal(symmetrySpec(8, 8, 'double_mirror', 'none').ops.length, 4);
  assert.equal(symmetrySpec(8, 8, 'double_diagonal', 'none').ops.length, 4);
  assert.equal(symmetrySpec(8, 8, 'rot90', 'none').ops.length, 4);
  assert.equal(symmetrySpec(8, 8, 'octo', 'none').ops.length, 8);
  assert.equal(symmetrySpec(8, 8, 'diagonal', 'quadrants').copies.length, 4);
  assert.throws(() => symmetrySpec(7, 8, 'none', 'vsplit'), /even rows/);
  assert.throws(() => symmetrySpec(8, 8, 'diagonal', 'vsplit'), /square sub-board/);
});

test('symmetricRegionalLayout produces connected, orphan-free symmetric layouts for all symmetries, translations and hybrids', () => {
  const cases = [
    // Point symmetries (even and odd sizes)
    [8, 8, 'rot180', 'none'],
    [7, 7, 'rot180', 'none'],
    [8, 8, 'mirror', 'none'],
    [7, 7, 'mirror', 'none'],
    [8, 8, 'hmirror', 'none'],
    [7, 7, 'hmirror', 'none'],
    [8, 8, 'diagonal', 'none'],
    [7, 7, 'diagonal', 'none'],
    [8, 8, 'antidiagonal', 'none'],
    [8, 8, 'double_mirror', 'none'],
    [9, 9, 'double_mirror', 'none'],
    [8, 8, 'double_diagonal', 'none'],
    [9, 9, 'double_diagonal', 'none'],
    [8, 8, 'rot90', 'none'],
    [9, 9, 'rot90', 'none'],
    [8, 8, 'octo', 'none'],
    [9, 9, 'octo', 'none'],
    [10, 10, 'octo', 'none'],
    // Pure translations
    [8, 8, 'none', 'vsplit'],
    [8, 8, 'none', 'hsplit'],
    [8, 8, 'none', 'quadrants'],
    [10, 10, 'none', 'quadrants'],
    // Hybrids (point symmetry x translation)
    [8, 8, 'mirror', 'vsplit'],
    [8, 8, 'rot180', 'vsplit'],
    [8, 8, 'rot180', 'hsplit'],
    [8, 8, 'hmirror', 'hsplit'],
    [8, 8, 'mirror', 'quadrants'],
    [8, 8, 'rot180', 'quadrants'],
    [8, 8, 'diagonal', 'quadrants'],
    [10, 10, 'diagonal', 'quadrants'],
    [8, 8, 'double_mirror', 'quadrants'],
    [10, 10, 'mirror', 'vsplit'],
  ];
  for (const [rows, cols, sym, tile] of cases) {
    for (let seed = 1; seed <= 3; seed++) {
      const owner = symmetricRegionalLayout(rows, cols, makeRng(seed * 97 + rows * 13), { sym, tile, avg: 4.5, max: 8 });
      assert.equal(owner.length, rows * cols);
      assert.ok(verifyLayoutSymmetry(rows, cols, owner, sym, tile), `${rows}x${cols} (${sym}, ${tile}) seed ${seed} must verify`);
      const counts = new Map();
      for (const g of owner) counts.set(g, (counts.get(g) || 0) + 1);
      for (const [g, n] of counts) assert.ok(n >= 2, `${rows}x${cols} (${sym}, ${tile}) region ${g} has ${n} cell(s)`);
    }
  }
});

test('regionOrbits partitions regions cleanly under fullSymOps (ready for exact regional symmetry)', () => {
  for (const sym of ['rot180', 'mirror', 'diagonal', 'double_mirror', 'rot90']) {
    const owner = symmetricRegionalLayout(8, 8, makeRng(11), { sym, tile: 'none', avg: 4.5, max: 8 });
    const ops = fullSymOps(8, 8, sym);
    const orbits = regionOrbits(8, 8, owner, sym);
    const flat = orbits.flat().sort((a, b) => a - b);
    const nReg = Math.max(...owner) + 1;
    assert.deepEqual(flat, Array.from({ length: nReg }, (_, i) => i), `${sym}: orbits partition all regions`);
    for (const orb of orbits) assert.ok(ops.length % orb.length === 0, `${sym}: orbit size ${orb.length} divides ${ops.length}`);
  }
});

test('generateSymmetricRegional produces unique, rule-solvable puzzles that preserve exact layout symmetry', () => {
  const cases = [
    [6, 6, 'rot180', 'none', 1],
    [6, 6, 'mirror', 'none', 2],
    [6, 6, 'diagonal', 'none', 3],
    [6, 6, 'none', 'vsplit', 4],
    [6, 6, 'mirror', 'vsplit', 5],
    [8, 8, 'rot180', 'none', 6],
    [8, 8, 'mirror', 'none', 7],
    [8, 8, 'diagonal', 'none', 8],
    [8, 8, 'none', 'quadrants', 9],
    [8, 8, 'diagonal', 'quadrants', 10],
    [6, 6, 'rot180', 'hsplit', 11],
  ];
  for (const [rows, cols, sym, tile, seed] of cases) {
    const res = generateSymmetricRegional(rows, cols, makeRng(seed * 31), {
      sym, tile, density: 0.22, avgSize: tile === 'quadrants' ? 3.2 : 4, maxSize: 8, minNumbered: 0.3, budgetMs: 45000,
    });
    assert.ok(res, `failed to generate ${rows}x${cols} (${sym}, ${tile})`);
    const P = res.puzzle;
    assert.ok(P.regional && P.clues.every((c) => c.region));
    assert.ok(verifyLayoutSymmetry(rows, cols, P.regions, sym, tile), `${rows}x${cols} (${sym}, ${tile}) kept exact layout symmetry after pruning`);
    assert.ok(solvedByRules(P).solved, 'rules solve it');
    const all = solve(P, { limit: 2 });
    assert.equal(all.count, 1, 'exhaustive solver proves uniqueness');
    const r = rate(P);
    assert.equal(r.solved, true);
    const sol = decodeSolution(P, P.solution);
    const shaded = Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0));
    assert.ok(checkSolved(P, shaded, sol.e), 'stored solution is valid');
    for (let k = 0; k < P.clues.length; k++) {
      assert.equal([...P.rays[k]].filter((i) => shaded[i]).length, P.clues[k].n, 'clue matches box count');
    }
  }
});

test('shipped Regional: Symmetric books (8x8 and 10x10) strictly preserve layout symmetry and cover point, translation, and hybrid families', () => {
  const specs = [
    ['rot180', 'none'], ['mirror', 'none'], ['hmirror', 'none'], ['diagonal', 'none'],
    ['antidiagonal', 'none'], ['double_mirror', 'none'], ['double_diagonal', 'none'], ['rot90', 'none'],
    ['none', 'vsplit'], ['none', 'hsplit'], ['none', 'quadrants'],
    ['mirror', 'vsplit'], ['rot180', 'hsplit'], ['hmirror', 'hsplit'],
    ['mirror', 'quadrants'], ['rot180', 'quadrants'], ['diagonal', 'quadrants'],
  ];
  for (const [id, dim] of [['regional-symmetric-8x8', 8], ['regional-symmetric-10x10', 10]]) {
    const ps = parseCsv(fs.readFileSync(new URL(`../data/${id}.csv`, import.meta.url), 'utf8'));
    assert.equal(ps.length, 1000, `${id} has 1000 puzzles`);
    const buckets = new Set();
    let hasPoint = false, hasTrans = false, hasHybrid = false;
    for (const p of ps) {
      assert.equal(p.rows, dim); assert.equal(p.cols, dim);
      const b = classifyRegionalSymmetry(p.rows, p.cols, p.regions);
      assert.notEqual(b, 'other', `${p.name}: layout must classify into a known symmetry bucket`);
      if (b === 'rot90') assert.equal(isSwastikaCenter(p.rows, p.cols, p.regions), false, `${p.name}: rot90 must pass swastika filter`);
      buckets.add(b);
      const matched = specs.filter(([sym, tile]) => verifyLayoutSymmetry(p.rows, p.cols, p.regions, sym, tile));
      assert.ok(matched.length > 0, `${p.name}: layout must satisfy at least one symmetry`);
      if (matched.some(([s, t]) => s !== 'none' && t === 'none')) hasPoint = true;
      if (matched.some(([s, t]) => s === 'none' && t !== 'none')) hasTrans = true;
      if (matched.some(([s, t]) => s !== 'none' && t !== 'none')) hasHybrid = true;
    }
    assert.ok(hasPoint && hasTrans && hasHybrid, `${id}: mixes point, translation, and hybrid symmetries`);
    assert.equal(buckets.size, 14, `${id}: covers all 14 canonical symmetry buckets`);
  }

  // Exact-clue symmetric books: every puzzle satisfies BOTH layout symmetry AND identical clues across orbits
  const exactSpecs = [
    ['rot180', 'none'], ['mirror', 'none'], ['hmirror', 'none'], ['rot90', 'none'],
    ['none', 'vsplit'], ['none', 'hsplit'],
  ];
  for (const [id, dim] of [['regional-exact-sym-8x8', 8], ['regional-exact-sym-10x10', 10]]) {
    const ps = parseCsv(fs.readFileSync(new URL(`../data/${id}.csv`, import.meta.url), 'utf8'));
    assert.equal(ps.length, 500, `${id} has 500 puzzles`);
    const found = new Set();
    for (const p of ps) {
      assert.equal(p.rows, dim); assert.equal(p.cols, dim);
      const b = classifyRegionalSymmetry(p.rows, p.cols, p.regions);
      if (b === 'rot90') assert.equal(isSwastikaCenter(p.rows, p.cols, p.regions), false, `${p.name}: exact rot90 must pass swastika filter`);
      const matched = exactSpecs.filter(([sym, tile]) => verifyExactClueSymmetry(p, sym, tile));
      assert.ok(matched.length > 0, `${p.name}: must satisfy exact layout + clue symmetry`);
      for (const [sym, tile] of matched) found.add(`${sym}:${tile}`);
    }
    assert.ok(found.has('rot180:none') && found.has('mirror:none'), `${id}: includes rot180 and mirror`);
    assert.ok(found.has('none:vsplit') || found.has('none:hsplit'), `${id}: includes twin halves`);
    if (dim >= 10) assert.ok(found.has('rot90:none'), `${id}: includes 4-fold rot90`);
  }
});

test('isSwastikaCenter catches chiral rot90 center pinwheels and allows symmetric centers', () => {
  // 4x4 chiral rot90 swastika (top spoke turns right, not left)
  const swastika = Int16Array.from([
    3, 0, 0, 1,
    3, 0, 1, 1,
    3, 3, 2, 1,
    3, 2, 2, 1,
  ]);
  assert.equal(isSwastikaCenter(4, 4, swastika), true, 'detects chiral 4-arm swastika center');
  // Mirror swastika (left-right flip of swastika)
  const mirrorSwastika = Int16Array.from([
    1, 0, 0, 3,
    1, 1, 0, 3,
    1, 2, 3, 3,
    1, 2, 2, 3,
  ]);
  assert.equal(isSwastikaCenter(4, 4, mirrorSwastika), true, 'detects mirror swastika center');
  // Clean 4x4 quadrants (symmetric '+' cross at center)
  const cleanCross = Int16Array.from([
    0, 0, 1, 1,
    0, 0, 1, 1,
    3, 3, 2, 2,
    3, 3, 2, 2,
  ]);
  assert.equal(isSwastikaCenter(4, 4, cleanCross), false, 'allows symmetric center cross');
  // Clean 4x4 with symmetric 2x2 central region
  const cleanCenter2x2 = Int16Array.from([
    1, 1, 1, 2,
    4, 0, 0, 2,
    4, 0, 0, 2,
    4, 3, 3, 3,
  ]);
  assert.equal(isSwastikaCenter(4, 4, cleanCenter2x2), false, 'allows symmetric 2x2 center with rot90 outer ring');
});

test('proportionalAlloc and weighted pickSpread backfill shortfalls proportionally by weight', () => {
  // 3 buckets with weights 4, 2, 1; bucket 2 is scarce (only 2 available out of target 5)
  const alloc = proportionalAlloc([
    { key: 'pure', avail: 100, weight: 4 },
    { key: 'hybrid', avail: 2, weight: 2 },
    { key: 'dhybrid', avail: 100, weight: 1 },
  ], 17, 0);
  // After hybrid caps at 2, remaining 15 splits 4:1 -> 12 pure, 3 dhybrid!
  assert.deepEqual(alloc, [12, 2, 3]);

  const items = [
    ...Array.from({ length: 20 }, (_, i) => ({ g: 'pure', score: i })),
    ...Array.from({ length: 2 }, (_, i) => ({ g: 'hybrid', score: i })),
    ...Array.from({ length: 20 }, (_, i) => ({ g: 'dhybrid', score: i })),
  ];
  const picked = pickSpread(items, 17, { group: (x) => x.g, weights: { pure: 4, hybrid: 2, dhybrid: 1 } });
  assert.equal(picked.filter((x) => x.g === 'pure').length, 12);
  assert.equal(picked.filter((x) => x.g === 'hybrid').length, 2);
  assert.equal(picked.filter((x) => x.g === 'dhybrid').length, 3);
});

test('generateSymmetricRegional with exactSym: true produces symmetric regions AND symmetric clues across rot180, mirror, vsplit, hsplit and 10x10 rot90', () => {
  const cases = [
    [8, 8, 'rot180', 'none', 1],
    [8, 8, 'mirror', 'none', 2],
    [8, 8, 'hmirror', 'none', 3],
    [8, 8, 'none', 'vsplit', 4],
    [8, 8, 'none', 'hsplit', 5],
    [10, 10, 'rot90', 'none', 6],
  ];
  for (const [rows, cols, sym, tile, seed] of cases) {
    const res = generateSymmetricRegional(rows, cols, makeRng(seed * 73), {
      sym, tile, exactSym: true, avgSize: 4, maxSize: 8, minNumbered: 0.35, budgetMs: 30000, restarts: 30,
    });
    assert.ok(res, `failed exactSym ${rows}x${cols} (${sym}, ${tile})`);
    const P = res.puzzle;
    assert.ok(verifyExactClueSymmetry(P, sym, tile), `${rows}x${cols} (${sym}, ${tile}) has exact layout + clue symmetry`);
    const br = solvedByRules(P);
    assert.ok(br.solved, 'rules solve it without assuming symmetry');
    const sol = decodeSolution(P, P.solution);
    for (let i = 0; i < P.N; i++) assert.equal(br.state.cell[i], sol.cell[i], 'sound rules match stored solution');
    const shaded = Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0));
    assert.ok(checkSolved(P, shaded, sol.e), 'valid solution');
    // Verify boxes are also invariant under (sym, tile)!
    const { subR, subC, copies, ops } = symmetrySpec(rows, cols, sym, tile);
    for (let r = 0; r < subR; r++) {
      for (let c = 0; c < subC; c++) {
        const b0 = shaded[r * cols + c];
        for (const [dr, dc] of copies) {
          for (const op of ops) {
            const j = op[r * subC + c];
            const jr = ((j / subC) | 0) + dr, jc = (j % subC) + dc;
            assert.equal(shaded[jr * cols + jc], b0, `${rows}x${cols} (${sym}, ${tile}) boxes invariant`);
          }
        }
      }
    }
  }
});
