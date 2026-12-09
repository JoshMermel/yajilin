import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compile, parseCsv } from '../js/logic.js';
import { helpContent } from '../js/help.js';

const root = new URL('..', import.meta.url).pathname;
const firstOf = (file) => compile(parseCsv(fs.readFileSync(`${root}data/${file}`, 'utf8'))[0]);
const joined = (h) => `${h.title} ${h.goal} ${h.rules.join(' ')}`;

test('helpContent shows only classic rules on a classic square arrow puzzle', () => {
  const h = helpContent(firstOf('8x8.csv'));
  assert.equal(h.title, 'How to play');
  const txt = joined(h);
  assert.match(txt, /direction of its arrow/);
  assert.doesNotMatch(txt, /diagonal/i);
  assert.doesNotMatch(txt, /hex/i);
  assert.doesNotMatch(txt, /region/i);
  assert.doesNotMatch(txt, /wall/i);
  assert.doesNotMatch(txt, /pre-placed/i);
});

test('helpContent shows diagonal rules only on diagonal puzzles', () => {
  const hAll = helpContent(firstOf('diagonal-all-8x8.csv'));
  assert.equal(hAll.title, 'How to play · Diagonal');
  assert.match(joined(hAll), /along that diagonal/);
  assert.doesNotMatch(joined(hAll), /hex|region|wall/i);

  const hMix = helpContent(firstOf('diagonal-mixed-8x8.csv'));
  assert.equal(hMix.title, 'How to play · Diagonal');
  assert.match(joined(hMix), /straight or diagonal/);
  assert.doesNotMatch(joined(hMix), /hex|region|wall/i);
});

test('helpContent shows square regional rules without arrows, hex, or voids', () => {
  const h = helpContent(firstOf('regional-gentle.csv'));
  assert.equal(h.title, 'How to play · Regional');
  const txt = joined(h);
  assert.match(txt, /regions/);
  assert.doesNotMatch(txt, /arrow|hex|diagonal|wall/i);
});

test('helpContent shows hex arrow rules without mentioning outer corner cutouts as walls', () => {
  const h = helpContent(firstOf('hex-side-4.csv'));
  assert.equal(h.title, 'How to play · Hex');
  const txt = joined(h);
  assert.match(txt, /six neighbours/);
  assert.doesNotMatch(txt, /wall|region|diagonal/i);
});

test('helpContent shows hex regional + interior wall rules on regional hex puzzles', () => {
  const h = helpContent(firstOf('regional-hex-side-4.csv'));
  assert.equal(h.title, 'How to play · Hex Regional');
  const txt = joined(h);
  assert.match(txt, /six neighbours/);
  assert.match(txt, /regions/);
  assert.match(txt, /Hatched wall cells/);
  assert.doesNotMatch(txt, /arrow|diagonal/i);
});

test('helpContent includes pre-placed box rule only when boxes are given', () => {
  const raw = parseCsv(fs.readFileSync(`${root}data/8x8.csv`, 'utf8'))[0];
  const at = raw.solution.indexOf('x');
  const withBox = compile({ ...raw, boxes: [{ r: Math.floor(at / raw.cols), c: at % raw.cols }] });
  assert.match(joined(helpContent(withBox)), /Pre-placed boxes/);
});
