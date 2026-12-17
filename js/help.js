// Contextual "How to play" rules tailored to the current puzzle type (omitting rules for unrelated variants).
import { isHexPolygon, hexPolygonVoids } from './logic.js';

/** Does the puzzle contain any visible void cells (excluding outer cutout corners of a regular hexagon)? */
function hasVisibleVoids(P) {
  if (!P || !P.voidIdx || !P.voidIdx.length) return false;
  if (!isHexPolygon(P)) return true;
  const outer = hexPolygonVoids((P.rows - 1) >> 1);
  return P.voidIdx.some((i) => !outer.has(i));
}

/**
 * Return the contextual title, goal sentence, and rule bullets (HTML strings) for compiled puzzle `P`
 * (or classic square arrow Yajilin when `P` is null).
 */
export function helpContent(P) {
  const isHex = !!P?.hex;
  const isReg = !!P?.regional;
  const kob = P?.koburin || false;
  const hasDiag = !isHex && !isReg && !kob && !!P?.clues?.some((c) => !c.region && !c.koburin && c.n >= 0 && c.d >= 4);
  const hasOrtho = !isHex && !isReg && !kob && !!P?.clues?.some((c) => !c.region && !c.koburin && c.n >= 0 && c.d < 4);
  const hasVoids = hasVisibleVoids(P);
  const hasBoxes = !!(P?.boxIdx && P.boxIdx.length);

  const label = isHex && kob ? 'Hex Koburin'
    : kob === 'minesweeper' ? 'Minesweeper Koburin'
    : kob ? 'Koburin'
    : isHex && isReg ? 'Hex Regional'
    : isHex ? 'Hex'
    : isReg ? 'Regional'
    : hasDiag ? 'Diagonal'
    : '';
  const title = label ? `How to play · ${label}` : 'How to play';

  const goal = isReg
    ? (hasVoids
      ? 'Draw <b>one closed loop</b> through every playable cell that is not shaded.'
      : 'Draw <b>one closed loop</b> through every cell that is not shaded.')
    : 'Draw <b>one closed loop</b> through every cell that is not a clue cell and not shaded.';

  const rules = [];
  if (kob) {
    if (isHex) {
      rules.push("Each clue cell's number tells how many of its <b>up to six neighbouring hexes</b> are <b>shaded</b>. Shaded cells may also appear away from any clue.");
    } else if (kob === 'minesweeper') {
      rules.push("Each octagon-framed clue number tells how many of its <b>up to eight surrounding cells</b> (side or diagonal) are <b>shaded</b>. Shaded cells may also appear away from any clue.");
    } else if (kob === 'mixed') {
      rules.push("Plain clue numbers count <b>shaded</b> cells touching them on a side (up to four); octagon-framed numbers count all <b>shaded</b> cells around them (side or diagonal, up to eight). Shaded cells may also appear away from any clue.");
    } else {
      rules.push("Each clue cell's number tells how many of its <b>orthogonally adjacent cells</b> (up, down, left, right) are <b>shaded</b>. Shaded cells may also appear away from any clue.");
    }
  } else if (isReg) {
    rules.push('Thick lines divide the board into regions. A number tells how many cells in its region are <b>shaded</b> (unnumbered regions may hold any count). Numbered cells are ordinary cells — they can be shaded or on the loop.');
  } else if (isHex) {
    rules.push("Each clue cell's number tells how many cells are <b>shaded</b> in the straight line of hexes in its arrow's direction, to the edge of the board.");
  } else if (hasDiag && hasOrtho) {
    rules.push("Each clue cell's number tells how many cells are <b>shaded</b> in its arrow's direction (straight or diagonal) to the edge of the board. Neighbours along a diagonal only touch at corners, so both may be shaded.");
  } else if (hasDiag) {
    rules.push("Each clue cell's number tells how many cells are <b>shaded</b> along that diagonal to the edge of the board. Neighbours along a diagonal only touch at corners, so both may be shaded.");
  } else {
    rules.push("Each clue cell's number tells how many cells are <b>shaded</b> in the direction of its arrow, to the edge of the board.");
  }

  if (isHex) {
    rules.push('Every cell has up to six neighbours: <b>shaded cells never share a side</b>, and the loop can step to any adjacent hex.');
  } else {
    rules.push('<b>Shaded cells never share a side</b> (touching at a corner is fine), and the loop runs horizontally and vertically.');
  }

  rules.push(isReg
    ? 'Every playable cell is either shaded or on the loop — no empty cells at the end.'
    : 'Every cell is a clue, shaded, or on the loop — no empty cells at the end.');

  if (hasVoids) {
    rules.push(isReg || isKob
      ? '<b>Hatched wall cells</b> are off-limits: nothing goes there and the loop goes around them. A shaded cell may touch a wall.'
      : '<b>Hatched wall cells</b> are off-limits: the loop avoids them and arrows skip over them when counting. A shaded cell may touch a wall.');
  }

  if (hasBoxes) {
    rules.push('<b>Pre-placed boxes</b> (marked with an inner ring) are given shaded cells and cannot be changed.');
  }

  return { title, goal, rules };
}
