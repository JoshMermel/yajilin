// What the Hint button has to work out (pure, no DOM). It runs in a worker (js/hintworker.js), because on some boards one step takes many
// seconds; the arguments and results are plain data, so they can be passed there and back.
import { UNKNOWN } from './logic.js';
import { RULES } from './rating.js';
import { hexNextStep } from './hexhint.js';
import { nextMarkableStep, reliesOn, isHarderPrereq } from './hintstep.js';

function stuck(P, st) {
  const undecided = [];
  for (let i = 0; i < P.N; i++) if (st.cell[i] === UNKNOWN) undecided.push(i);
  return { kind: 'stuck', undecided };
}

/**
 * task = { kind: 'step', P, st }: the next step from the position `st` (changed in place), as
 *          { kind: 'step', res, background, st, relies } | { kind: 'hexstep', step } | { kind: 'stuck', undecided }
 * task = { kind: 'relies', P, st, rule, firing, background }: the skipped explanation objects that firing needs (see reliesOn).
 */
export function runHintTask(task) {
  const { P, st } = task;
  if (task.kind === 'relies') return reliesOn(P, st, task.rule, task.firing, task.background);
  if (P.hex) {                                 // hex boards: the machine's own reasoning (js/hexhint.js), not the square rules
    const step = hexNextStep(P, st);
    return step ? { kind: 'hexstep', step } : stuck(P, st);
  }
  const next = nextMarkableStep(P, st);       // skips steps that only rule a segment out (nothing to mark); see js/hintstep.js
  if (!next) return stuck(P, st);
  // If any skipped silent step is harder than the markable follow-up, resolve reliesOn now so even the first press (nudge) promotes it.
  const relies = [];
  if (next.background.some((b) => isHarderPrereq(b, next.res))) {
    const meta = RULES.find((r) => r.id === next.res.rule);
    const count = meta && !meta.costly && !meta.lookahead ? next.res.firings.length : 1;
    for (let i = 0; i < count; i++) relies[i] = reliesOn(P, st, next.res.rule, next.res.firings[i], next.background);
  }
  return { kind: 'step', res: next.res, background: next.background, st, relies };
}
