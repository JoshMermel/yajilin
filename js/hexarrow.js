// SVG geometry helpers shared by the interactive board (js/board.js) and the print layout (js/print.js):
// hex clue arrows, octagon outlines, pointy-top hex vertices/walls, and square regional borders.
//
// Hex clues: the arrow is DRAWN along the true direction (a hex direction is 60 degrees off the horizontal, which no text arrow glyph is: the diagonal glyphs are
// 45 degrees, and look as if they point a little wrong), through the middle of the cell, and the number sits beside it, on the upper side, at right
// angles to the arrow. So the arrow, not the number, is what the eye follows from the cell's centre to the cells it counts.
import { hexStep } from './logic.js';

export const HEX_UNIT = [[1, 0], [0.5, Math.sqrt(3) / 2], [-0.5, Math.sqrt(3) / 2], [-1, 0], [-0.5, -Math.sqrt(3) / 2], [0.5, -Math.sqrt(3) / 2]];   // E, SE, SW, W, NW, NE

/** { u: the arrow's direction, num: where the number's centre is, arrow: where the arrow's centre is, len: the arrow's length }, as offsets from the cell's centre. */
export function hexClueLayout(d) {
  const [ux, uy] = HEX_UNIT[d];
  let px = -uy, py = ux;                                  // at right angles to the arrow
  if (py > 0 || (py === 0 && px > 0)) { px = -px; py = -py; }       // the upper side (for a vertical-ish pair, the left)
  return { u: [ux, uy], num: [px * 0.28, py * 0.28], arrow: [-px * 0.12, -py * 0.12], len: 0.54 };
}

/** An arrow centred at (x, y), `len` long, pointing along unit vector (ux, uy): the shaft and two barbs, as path data (`f` rounds a number). */
export function arrowPathData(x, y, ux, uy, len, f = (v) => +v.toFixed(2)) {
  const h = len / 2, head = len * 0.36, tx = x + ux * h, ty = y + uy * h, a = Math.atan2(uy, ux);
  const barb = (sign) => `M${f(tx)} ${f(ty)}L${f(tx + Math.cos(a + sign * Math.PI * 0.75) * head)} ${f(ty + Math.sin(a + sign * Math.PI * 0.75) * head)}`;
  return `M${f(x - ux * h)} ${f(y - uy * h)}L${f(tx)} ${f(ty)}${barb(1)}${barb(-1)}`;
}

/** Regular octagon polygon points centred at (mx, my) with half-width `r` (used for Minesweeper Koburin clues on screen and in print). */
export function octagonPoints(mx, my, r, f = (v) => v.toFixed(1)) {
  const a = r * (Math.SQRT2 - 1);
  return [[mx - a, my - r], [mx + a, my - r], [mx + r, my - a], [mx + r, my + a], [mx + a, my + r], [mx - a, my + r], [mx - r, my + a], [mx - r, my - a]]
    .map(([px, py]) => `${f(px)},${f(py)}`).join(' ');
}

/** Six vertices (clockwise from the top peak) of a pointy-top hexagon centred at (cx, cy), flat-to-flat width `s`, scaled by `k`. */
export function hexVertices(cx, cy, s, k = 1) {
  const hr = s / Math.sqrt(3), w = (s / 2) * k, h = (hr / 2) * k, t = hr * k;
  return [[cx, cy - t], [cx + w, cy - h], [cx + w, cy + h], [cx, cy + t], [cx - w, cy + h], [cx - w, cy - h]];
}

/**
 * SVG path data for a hex board's outer frame (`wall`), interior wall boundaries (`voidWall`, wherever `isWallCell(i) !== isWallCell(j)`),
 * and regional borders (`regWall`). `verts(i)` returns the 6 vertices from hexVertices; `fmt` formats coordinates.
 */
export function hexWallPaths(P, verts, { isOuter, isWallCell, fmt = (v) => v.toFixed(1) }) {
  const isVoid = (i) => P.clueAt[i] >= 0 && P.clues[P.clueAt[i]].n < 0;
  let wall = '', voidWall = '', regWall = '';
  for (let i = 0; i < P.N; i++) {
    if (isOuter(i)) continue;
    const v = verts(i), r = (i / P.cols) | 0, c = i % P.cols;
    const sides = [[v[1], v[2]], [v[2], v[3]], [v[3], v[4]], [v[4], v[5]], [v[5], v[0]], [v[0], v[1]]];   // the side facing direction d
    for (let d = 0; d < 6; d++) {
      const [nr, nc] = hexStep(r, c, d);
      const out = nr < 0 || nc < 0 || nr >= P.rows || nc >= P.cols;
      const j = out ? -1 : nr * P.cols + nc;
      if (out || isOuter(j)) {
        const [a, b] = sides[d];
        wall += `M${fmt(a[0])} ${fmt(a[1])}L${fmt(b[0])} ${fmt(b[1])}`;
      } else if (d < 3) {
        if (isWallCell(i) !== isWallCell(j)) {
          const [a, b] = sides[d];
          voidWall += `M${fmt(a[0])} ${fmt(a[1])}L${fmt(b[0])} ${fmt(b[1])}`;
        } else if (P.regional && !isVoid(i) && !isVoid(j) && P.regionOf[i] !== P.regionOf[j]) {
          const [a, b] = sides[d];
          regWall += `M${fmt(a[0])} ${fmt(a[1])}L${fmt(b[0])} ${fmt(b[1])}`;
        }
      }
    }
  }
  return { wall, voidWall, regWall };
}

/** SVG path data for the heavy interior borders between regions on a square board (cell width `s`, grid origin `(pad, pad)`). */
export function squareRegionPath(P, s = 1, pad = 0) {
  let d = '';
  for (let i = 0; i < P.N; i++) {
    const r = (i / P.cols) | 0, c = i % P.cols;
    if (c + 1 < P.cols && P.regionOf[i] !== P.regionOf[i + 1]) d += `M${pad + (c + 1) * s} ${pad + r * s}v${s}`;
    if (r + 1 < P.rows && P.regionOf[i] !== P.regionOf[i + P.cols]) d += `M${pad + c * s} ${pad + (r + 1) * s}h${s}`;
  }
  return d;
}
