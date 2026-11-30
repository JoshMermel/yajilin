// Large Beginner puzzles (experiment): how easy a Beginner puzzle is to PLAY. The generator itself moved to js/generator_beginner.js
// and js/rating.js; the scripts here still import it from this file. See README.md in this folder.
import { initialState } from '../../js/logic.js';
import { RULES, applySets, BEGINNER_UPTO, beginnerBookkeeping } from '../../js/rating.js';
import { forcedArrows } from '../../js/generator_beginner.js';

export { BEGINNER_UPTO, solvedByBeginnerRules as beginnerSolve } from '../../js/rating.js';
export { squeeze, forcedArrows } from '../../js/generator_beginner.js';
const REAL = RULES.slice(0, BEGINNER_UPTO).filter((r) => !r.free);

const TRACING = new Set(['noEarlyClose', 'sameSegmentExits', 'closingCell']);   // seen only by following a line to its other end

/**
 * How easy a Beginner puzzle is to play:
 *   arrowPct, boxPct, zeroPct (share of arrows saying 0), forced (arrows whose boxes are known at the start), forcedBoxPct;
 *   choices     median number of cells where something can be settled right now, over the first 90% of a cheapest-first solve;
 *   pinches     steps in that stretch with at most 2 such cells (the places a player has to hunt);
 *   traceOnly   steps in that stretch where every available move needs a line followed to its other end.
 */
export function playMetrics(P) {
  const boxes = [...P.solution].filter((c) => c === 'x').length, f = forcedArrows(P);
  const st = initialState(P);
  beginnerBookkeeping(P, st);
  const widths = [], tracing = [];
  const order = [...REAL].sort((a, b) => a.weight - b.weight);
  for (let guard = 0; guard < 5000; guard++) {
    const places = new Set();
    let first = null, plain = false;
    for (const r of order) {
      for (const firing of r.find(P, st, {})) {
        let news = false;
        for (const [k, i, v] of firing.sets) if ((k === 'c' ? st.cell : st.e)[i] !== v) { news = true; places.add(k === 'c' ? i : i >> 1); }
        if (!news) continue;
        first ||= firing;
        if (!TRACING.has(r.id)) plain = true;
      }
    }
    if (!first) break;
    widths.push(places.size); tracing.push(!plain);
    applySets(st, first.sets); beginnerBookkeeping(P, st);
  }
  const cut = Math.floor(widths.length * 0.9), body = widths.slice(0, cut).sort((a, b) => a - b);
  return {
    arrowPct: (100 * P.clues.length) / P.N, boxPct: (100 * boxes) / P.N,
    zeroPct: (100 * P.clues.filter((c) => c.n === 0).length) / P.clues.length,
    forced: f.clues.size, forcedBoxPct: (100 * f.boxes.size) / Math.max(1, boxes),
    steps: widths.length, choices: body[body.length >> 1] || 0, pinches: body.filter((w) => w <= 2).length,
    traceOnly: tracing.slice(0, cut).filter(Boolean).length,
  };
}
