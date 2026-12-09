import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRng } from '../js/generator.js';
import {
  HEX_SYM_GROUPS, hexSymBucket, pickSymmetricHexVoids,
  generateHexArrowSymmetry, generateHexRegionalSymmetry, classifyHexSymmetry,
} from '../js/generator_hex_symmetry.js';
import { compile, decodeSolution, checkSolved, hexPolygonVoids, hexPolygonSymmetries, hexStep, SHADED, E_ON } from '../js/logic.js';
import { hexDifficulty } from '../js/hexhint.js';

test('pickSymmetricHexVoids produces interior voids strictly invariant under every D6 group', () => {
  const rng = makeRng(42);
  for (const radius of [3, 4]) {
    const side = 2 * radius + 1, outer = hexPolygonVoids(radius), allSyms = hexPolygonSymmetries(radius);
    for (const group of Object.keys(HEX_SYM_GROUPS)) {
      const inner = pickSymmetricHexVoids(radius, group, rng);
      assert.ok(inner.length >= 1, `${radius} ${group}: at least 1 interior void`);
      const vset = new Set(inner);
      for (const i of inner) assert.ok(!outer.has(i), `${radius} ${group}: interior void must be inside hexagon`);
      for (const idx of HEX_SYM_GROUPS[group]) {
        const s = allSyms[idx];
        for (const i of inner) {
          const [r, c] = s.cell((i / side) | 0, i % side);
          assert.ok(vset.has(r * side + c), `${radius} ${group}: void ${i} not invariant under sym ${idx}`);
        }
      }
    }
  }
});

test('generateHexArrowSymmetry: exact arrow symmetry on Side-4 and Side-5 passes checkSolved, hexDifficulty, and classifier', () => {
  for (const [radius, group, seed] of [
    [3, 'rot180', 101], [3, 'mirror_vertex', 102], [3, 'rot120', 103],
    [4, 'double_mirror', 104], [4, 'rot120', 105],
  ]) {
    let res = null;
    for (let k = 0; k < 4 && !res; k++) {
      res = generateHexArrowSymmetry(radius, group, makeRng(seed + k * 97), { budgetMs: 8000 });
    }
    assert.ok(res, `generated exact arrow symmetry R${radius} ${group}`);
    const P = res.puzzle;
    const sol = decodeSolution(P, P.solution);
    assert.ok(checkSolved(P, Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0)), Int8Array.from(sol.e, (v) => (v === E_ON ? 1 : 0))));
    const d = hexDifficulty(P);
    assert.ok(d, `R${radius} ${group} solved by hexDifficulty`);
    // Verify exact symmetry of clues, directions, and numbers under every transform of `group`
    const side = 2 * radius + 1, outer = hexPolygonVoids(radius), allSyms = hexPolygonSymmetries(radius);
    const clueMap = new Map();
    for (const cl of P.clues) if (!outer.has(cl.r * side + cl.c)) clueMap.set(cl.r * side + cl.c, cl);
    for (const idx of HEX_SYM_GROUPS[group]) {
      const s = allSyms[idx];
      for (const [i, cl] of clueMap) {
        const [nr, nc] = s.cell(cl.r, cl.c);
        const other = clueMap.get(nr * side + nc);
        assert.ok(other && other.n === cl.n && other.d === s.dir(cl.d), `R${radius} ${group}: exact arrow mismatch at ${i}`);
      }
    }
    assert.notEqual(classifyHexSymmetry(P), 'none');
  }
});

test('generateHexRegionalSymmetry: symmetric region layouts across D6 families (incl. 6-fold rot60 & d3) are connected, valid, and solvable', () => {
  for (const [radius, group, seed] of [
    [3, 'rot180', 201], [3, 'mirror_vertex', 202], [3, 'rot120', 203],
    [3, 'rot60', 204], [3, 'd3', 205], [4, 'rot120', 206],
  ]) {
    let res = null;
    for (let k = 0; k < 4 && !res; k++) {
      res = generateHexRegionalSymmetry(radius, group, makeRng(seed + k * 83), { budgetMs: 10000 });
    }
    assert.ok(res, `generated regional hex symmetry R${radius} ${group}`);
    const P = compile(res.puzzle);
    const sol = decodeSolution(P, P.solution);
    assert.ok(checkSolved(P, Uint8Array.from(sol.cell, (v) => (v === SHADED ? 1 : 0)), Int8Array.from(sol.e, (v) => (v === E_ON ? 1 : 0))));
    assert.ok(hexDifficulty(P), `R${radius} ${group} solved by hexDifficulty`);
    // Every region is 6-neighbor connected
    for (const [g, cells] of P.regionCells.entries()) {
      const seen = new Set([cells[0]]), st = [cells[0]];
      while (st.length) {
        const i = st.pop();
        for (let d = 0; d < 6; d++) {
          const [nr, nc] = hexStep((i / P.cols) | 0, i % P.cols, d);
          if (nr < 0 || nc < 0 || nr >= P.rows || nc >= P.cols) continue;
          const j = nr * P.cols + nc;
          if (P.regionOf[j] === g && !seen.has(j)) { seen.add(j); st.push(j); }
        }
      }
      assert.equal(seen.size, cells.length, `R${radius} ${group}: region ${g} must be connected`);
    }
    assert.notEqual(classifyHexSymmetry(P), 'none');
  }
});
