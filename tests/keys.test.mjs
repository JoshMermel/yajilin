import test from 'node:test';
import assert from 'node:assert/strict';
import { keyAction } from '../js/keys.js';

const key = (k, more = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, target: { tagName: 'BODY' }, ...more });

test('arrows step through the book, but not with a modifier held (the browser keeps Cmd/Alt+arrow for Back and Forward)', () => {
  assert.equal(keyAction(key('ArrowLeft')), 'prev');
  assert.equal(keyAction(key('ArrowRight')), 'next');
  for (const m of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey']) {
    assert.equal(keyAction(key('ArrowLeft', { [m]: true })), null, m);
    assert.equal(keyAction(key('ArrowRight', { [m]: true })), null, m);
  }
});

test('undo and redo shortcuts', () => {
  assert.equal(keyAction(key('z', { metaKey: true })), 'undo');
  assert.equal(keyAction(key('Z', { ctrlKey: true, shiftKey: true })), 'redo');
  assert.equal(keyAction(key('y', { ctrlKey: true })), 'redo');
  assert.equal(keyAction(key('z', { metaKey: true, altKey: true })), null);
  assert.equal(keyAction(key('z')), null);
});

test('keys are left alone while typing in a field or with a dialog open; Escape cancels a stroke first, then closes', () => {
  for (const tagName of ['INPUT', 'SELECT', 'TEXTAREA']) assert.equal(keyAction(key('ArrowLeft', { target: { tagName } })), null, tagName);
  assert.equal(keyAction(key('ArrowLeft', { target: { tagName: 'DIV', isContentEditable: true } })), null);
  assert.equal(keyAction(key('ArrowRight'), { modal: true }), null);
  assert.equal(keyAction(key('z', { metaKey: true }), { modal: true }), null);
  assert.equal(keyAction(key('Escape'), { gesture: true }), 'cancel');
  assert.equal(keyAction(key('Escape'), { modal: true }), 'close');
});

import { tileMove } from '../js/keys.js';

test('Browse: arrow keys move by tile and by row, rows found by position (a section heading breaks them); Home and End', () => {
  // two sections: tiles 0-6 in rows of 5 (0-4, 5-6), a heading, then 7-11 (7-11 in one row)
  const at = (col, row) => [col * 50 + 22, row * 50 + 22];
  const centers = [at(0, 0), at(1, 0), at(2, 0), at(3, 0), at(4, 0), at(0, 1), at(1, 1), at(0, 3), at(1, 3), at(2, 3), at(3, 3), at(4, 3)];
  assert.equal(tileMove(centers, 2, 'ArrowRight'), 3);
  assert.equal(tileMove(centers, 4, 'ArrowRight'), 5, 'right at the end of a row wraps to the next tile');
  assert.equal(tileMove(centers, 0, 'ArrowLeft'), 0);
  assert.equal(tileMove(centers, 11, 'ArrowRight'), 11);
  assert.equal(tileMove(centers, 1, 'ArrowDown'), 6);
  assert.equal(tileMove(centers, 4, 'ArrowDown'), 6, 'a short row: the closest tile across');
  assert.equal(tileMove(centers, 6, 'ArrowDown'), 8, 'over the heading to the next section');
  assert.equal(tileMove(centers, 10, 'ArrowUp'), 6);
  assert.equal(tileMove(centers, 2, 'ArrowUp'), 2, 'first row: stays');
  assert.equal(tileMove(centers, 9, 'ArrowDown'), 9, 'last row: stays');
  assert.equal(tileMove(centers, 5, 'Home'), 0);
  assert.equal(tileMove(centers, 5, 'End'), 11);
  assert.equal(tileMove(centers, 5, 'Enter'), -1, 'not a move: the button handles it');
  assert.equal(tileMove(centers, -1, 'ArrowRight'), -1, 'no tile focused');
});
