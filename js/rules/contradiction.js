// Is a position impossible? The check behind every rule that imagines a move.
// Part of the human-style solver: the rule table and the solving loop are in ../rating.js.
import { UNKNOWN, SHADED, LOOP, CLUE, E_ON } from '../logic.js';
import { exits, onCount, components, oddOpenEnds } from './position.js';
import { balanceBroken, chokepointCheck } from './areas.js';

/** Is the position impossible? (Used by the lookahead rules.) */
export function contradiction(P, st) {
  const { N, nb } = P;
  for (let i = 0; i < N; i++) {
    const s = st.cell[i];
    if (s === CLUE) continue;
    if (s === SHADED) {
      for (let d = 0; d < 4; d++) {
        const j = nb[i * 4 + d];
        if (j >= 0 && st.cell[j] === SHADED) return true;
        const x = P.ed[i * 4 + d];
        if (x >= 0 && st.e[x] === E_ON) return true;
      }
      continue;
    }
    const on = onCount(P, st, i);
    if (on > 2) return true;
    if ((s === LOOP || on > 0) && exits(P, st, i) < 2) return true;
  }
  for (let k = 0; k < P.clues.length; k++) {
    if (P.clues[k].n < 0) continue;                      // a void cell has no count
    let s = 0, u = 0;
    for (const i of P.rays[k]) { if (st.cell[i] === SHADED) s++; else if (st.cell[i] === UNKNOWN) u++; }
    if (s > P.hi[k] || s + u < P.lo[k] || (u === 0 && s === P.ne[k])) return true;
  }
  if (balanceBroken(P, st)) return true;
  if (chokepointCheck(P, st)) return true;              // a single cell between two parts that both hold loop cells
  const { find, cycleRoot } = components(P, st);
  if (cycleRoot >= 0) {
    // a closed loop is only allowed if nothing else is on the loop
    for (let i = 0; i < N; i++) if (st.cell[i] === LOOP && find(i) !== cycleRoot) return true;
  }
  return oddOpenEnds(P, st) !== null;
}
