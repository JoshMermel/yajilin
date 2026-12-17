import test from 'node:test';
import assert from 'node:assert/strict';
import { nudgeOf } from '../js/hintui.js';

test('two-step hints: the first press shows where to look, never the move or where a what-if goes wrong', () => {
  const a = nudgeOf({ clue: [3], range: [4, 5, 6], focus: [], problem: [9] }, [5]);
  assert.deepEqual(a.roles, { clue: [3], range: [4, 5, 6], path: [], focus: [] });
  assert.equal(a.text, 'Look at the highlighted clue and the cells it counts. Press Hint again to see the step.');
  const b = nudgeOf({ focus: [7], problem: [8, 9] }, [7]);
  assert.deepEqual(b.roles.focus, [7]);
  assert.ok(!('problem' in b.roles));
  assert.equal(b.text, 'Look at the ringed cell. Press Hint again to see the step.');
  const c = nudgeOf({ path: [1, 9], focus: [4] });
  assert.equal(c.text, 'Look at the ends of the path and the ringed cell. Press Hint again to see the step.');
  const d = nudgeOf({ clue: [1, 2], range: [3] });
  assert.match(d.text, /^Look at the highlighted clues and the cells they count\./);
});

test('two-step hints: a step with nothing highlighted rings the cells it decides (once each)', () => {
  const n = nudgeOf({}, [4, 5, 5, 6]);
  assert.deepEqual(n.roles.focus, [4, 5, 6]);
  assert.equal(n.text, 'Look at the ringed cells. Press Hint again to see the step.');
  const empty = nudgeOf({}, []);
  assert.equal(empty.text, 'Look at the board. Press Hint again to see the step.');
});
