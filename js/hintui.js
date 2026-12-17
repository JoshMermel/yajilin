// The Hint button: asks the draft solver for a next step and shows it, on the board and in the message box.
import { cellName, initialState, E_ON, SHADED, LOOP } from './logic.js';
import { describeHexStep, hexStepTier } from './hexhint.js';
import { runHintTask } from './hintwork.js';
import { makeHintRunner } from './hintrunner.js';
import { promoteHint } from './hintstep.js';
import { explainStep, ROLES, KEYED_ROLES, ruleName, nudgeRuleName } from './explain.js';
import { $ } from './dom.js';
import { toast, retireToast, holdToast } from './toast.js';

const THINKING_AFTER = 250;       // ms: a quicker step shows no "looking" message

/**
 * The first press of Hint on a step: where to look, not the move. `roles` are the step's highlights (see js/explain.js ROLES); `marks` the
 * cells the step decides, ringed only when nothing else is there to show. Leaves out what would give the move away: the ghost marks, and
 * "where it goes wrong" of a what-if. Returns { roles, text }.
 */
export function nudgeOf(roles = {}, marks = []) {
  const pick = (r) => [...new Set(roles[r] || [])];
  const shown = { clue: pick('clue'), range: pick('range'), path: pick('path'), focus: pick('focus') };
  if (!shown.clue.length && !shown.range.length && !shown.path.length && !shown.focus.length) shown.focus = [...new Set(marks)];
  const n = shown.focus.length, parts = [];
  if (shown.clue.length) parts.push(shown.clue.length === 1 ? 'the highlighted clue' : 'the highlighted clues');
  if (shown.range.length) parts.push(shown.clue.length === 0 ? 'the tinted area' : shown.clue.length === 1 ? 'the cells it counts' : 'the cells they count');
  if (shown.path.length) parts.push('the ends of the path');
  if (n) parts.push(n === 1 ? 'the ringed cell' : 'the ringed cells');
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] || 'the board';
  return { roles: shown, text: `Look at ${list}. Press Hint again to see the step.` };
}

/** Shallow copy of a compiled puzzle without private caches (_rotated, _sol, _pointers, etc.) before structured clone to the worker. */
function wirePuzzle(P) {
  const out = {};
  for (const k of Object.keys(P)) if (k[0] !== '_') out[k] = P[k];
  return out;
}

/**
 * `state` is the app's state, `analyse` what the board is drawn with, `solutionOf` the puzzle's solution or null. Returns { cancel },
 * to be called whenever the board changes: a step still being looked for belongs to the position that was there.
 */
export function setupHint({ state, board, analyse, solutionOf }) {
  const runner = makeHintRunner({ createWorker: () => new Worker(new URL('./hintworker.js', import.meta.url), { type: 'module' }), runHere: runHintTask });
  let waiting = null;             // { timer } while a step is being looked for

  function cancel() {
    runner.cancel();
    clearTimeout(waiting?.timer);
    waiting = null;
  }

  function dismissToast() {
    const t = $('toast');
    if (t.hidden || t.classList.contains('busy')) return;     // "looking for a step" stays until there is one
    retireToast(t);
    if (state.hint && state.hint.visible) { state.hint.visible = false; board.render(state.marks, analyse()); } // dismissed: keep our place in the cycle
  }
  // a click anywhere dismisses a message (the Hint button itself is exempt: pressing it again shows the next step)
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#hint-btn')) dismissToast(); }, true);

  const signature = () => `${Array.from(state.marks.cells).join('')}|${Array.from(state.marks.edges).join('')}`;

  /** The player's marks as a position for the solver: shaded = shaded, dot = loop, segment = on. */
  function solverState() {
    const P = state.P, m = state.marks, st = initialState(P);
    for (let i = 0; i < P.N; i++) {
      if (P.clueAt[i] >= 0) continue;
      if (m.cells[i] === 1) st.cell[i] = SHADED; else if (m.cells[i] === 2) st.cell[i] = LOOP;
    }
    for (let x = 0; x < P.numEdges; x++) if (m.edges[x]) st.e[x] = E_ON;
    return st;
  }

  function hint() {
    const P = state.P, m = state.marks;
    if (!P) return;
    if (state.solved) { toast('Already solved!'); return; }
    const sig = signature();
    const h = state.hint;
    if (h && h.sig === sig) {
      if (h.visible) {
        if ((h.kind === 'step' || h.kind === 'hexstep') && !h.full) h.full = true;       // pressing again: from where to look, to the step itself
        else if (h.kind === 'step') h.idx = (h.idx + 1) % h.res.firings.length;          // and then the next step of the same rule
      }
      h.visible = true;
      showHint();
      return;
    }
    if (waiting) { showWaiting(); return; }           // still looking (a change to the board would have cancelled that)
    const sol = solutionOf(P);
    const wrongCells = [], wrongEdges = [];
    if (sol) {
      for (let i = 0; i < P.N; i++) {
        if ((m.cells[i] === 1 && sol.cell[i] !== SHADED) || (m.cells[i] === 2 && sol.cell[i] !== LOOP)) wrongCells.push(i);
      }
      for (let x = 0; x < P.numEdges; x++) if (m.edges[x] && sol.e[x] !== E_ON) wrongEdges.push(x);
    }
    if (wrongCells.length || wrongEdges.length) {
      state.hint = { sig, kind: 'wrong', visible: true, wrongCells, wrongEdges };
      showHint();
      return;
    }
    waiting = { timer: setTimeout(showWaiting, THINKING_AFTER) };
    runner.run({ kind: 'step', P: wirePuzzle(P), st: solverState() }, (err, found) => {
      clearTimeout(waiting.timer);
      waiting = null;
      if (err) { console.error(err); toast('Hint failed on this position.'); return; }
      state.hint = { sig, visible: true, idx: 0, relies: [], full: false, ...found };     // full: false, the first press says only where to look
      showHint();
    });
  }

  /** The panel floats over the bottom of the window: give the page room under the board, so the last rows can be scrolled above it (it only grows). */
  function makeRoom(t) {
    const root = document.documentElement, need = Math.ceil(t.getBoundingClientRect().height) + 24;
    if (need > (parseFloat(root.style.getPropertyValue('--toast-space')) || 0)) root.style.setProperty('--toast-space', `${need}px`);
  }

  /**
   * Scroll the page only if the hint's answer (the ghost marks and the ringed cell) is out of sight or under the panel, and then only as far as it takes
   * (a hint used to scroll the panel into view, which moved the whole board, and the Hint button with it).
   */
  function revealAnswer(t) {
    let els = $('board').querySelectorAll('.ghost-shade, .ghost-dot, .ghost-seg, .hint-focus-ring, .wrong, .wrong-seg');
    if (!els.length) els = $('board').querySelectorAll('.hint-clue, .hint-range, .hint-path');           // the first press of a step: where to look
    if (!els.length) return;
    let top = Infinity, bottom = -Infinity;
    for (const el of els) { const r = el.getBoundingClientRect(); top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom); }
    const margin = 12, floor = t.getBoundingClientRect().top - margin;
    let d = 0;
    if (bottom - top > floor - margin) d = top - margin;           // taller than the room above the panel: its top edge first
    else if (bottom > floor) d = bottom - floor;
    else if (top < margin) d = top - margin;
    if (Math.abs(d) > 1) window.scrollBy({ top: d, behavior: 'smooth' });
  }

  function showWaiting() {
    const t = $('toast');
    holdToast();
    t.classList.add('hint', 'busy');
    t.textContent = 'Looking for a step… On some boards this takes a while.';
    t.hidden = false;
  }

  /** Which skipped facts the shown step needs can take as long to work out as the step: it is added to the panel when it is known. */
  function askWhatItReliesOn(h, idx) {
    if (h.asking === idx && runner.busy) return;
    h.asking = idx;
    runner.run({ kind: 'relies', P: wirePuzzle(state.P), st: h.st, rule: h.res.rule, firing: h.res.firings[idx], background: h.background }, (err, used) => {
      if (err) console.error(err);
      h.relies[idx] = used || [];
      if (state.hint === h && h.visible && h.idx === idx && h.relies[idx].length) showHint({ scroll: false });
    });
  }

  function showHint({ scroll = true } = {}) {
    const h = state.hint, P = state.P;
    const t = $('toast');
    holdToast();
    t.classList.remove('busy');
    t.classList.add('hint');
    t.replaceChildren();
    const line = (cls, text) => { const d = document.createElement('div'); if (cls) d.className = cls; d.textContent = text; t.appendChild(d); };
    const legend = (roles, chain = [], imagined = null, segOn = [], segOff = []) => {
      const used = KEYED_ROLES.filter((r) => (roles[r] || []).length);
      const hasChain = chain.length > 0;
      const hasImagCells = !!(imagined && (imagined.shaded.length || imagined.loop.length));
      if (!used.length && !hasChain && !hasImagCells) return;
      const d = document.createElement('div');
      d.className = 'hint-legend';
      for (const r of used) {
        const span = document.createElement('span');
        const chip = document.createElement('span');
        chip.className = r === 'problem' ? 'chip chip--problem' : 'chip';
        if (r !== 'problem') chip.style.background = `var(--hint-${r})`;
        span.append(chip, ROLES[r]);
        d.appendChild(span);
      }
      if (hasChain) {
        const span = document.createElement('span'), chip = document.createElement('span');
        chip.className = 'chip chip--chain';
        span.append(chip, 'imagined path');
        d.appendChild(span);
        if (segOn.length) {
          const s2 = document.createElement('span'), c2 = document.createElement('span');
          c2.className = 'chip chip--draw';
          s2.append(c2, 'draw');
          d.appendChild(s2);
        }
        if (segOff.length) {
          const s3 = document.createElement('span'), c3 = document.createElement('span');
          c3.className = 'chip chip--cross'; c3.textContent = '✕';
          s3.append(c3, 'cross out');
          d.appendChild(s3);
        }
      }
      if (hasImagCells) {
        const span = document.createElement('span'), chip = document.createElement('span');
        chip.className = 'chip'; chip.style.background = 'transparent'; chip.style.border = '2px dashed var(--hint-problem)';
        span.append(chip, 'what it would force');
        d.appendChild(span);
      }
      t.appendChild(d);
    };
    let overlay = null;
    if (h.kind === 'wrong') {
      overlay = { wrongCells: h.wrongCells, wrongEdges: h.wrongEdges };
      const n = h.wrongCells.length + h.wrongEdges.length;
      line('hint-meta', 'mistake');
      line('', `${n} mark${n === 1 ? ' is' : 's are'} incorrect (shown in red). Fix them before asking for a step.`);
    } else if (!h.full && (h.kind === 'hexstep' || h.kind === 'step')) {
      let roles, marks, title;
      if (h.kind === 'hexstep') {
        const s = h.step;
        roles = s.explain && s.explain.roles ? { ...s.explain.roles, focus: s.focus } : { focus: s.focus, clue: s.clue || [], range: s.range || [], path: s.path || [] };
        marks = [...s.shaded, ...s.loop, ...s.segOn.flatMap((x) => [P.edgeA[x], P.edgeB[x]])];
        title = `${nudgeRuleName(s.kind === 'rule' ? s.rule : s.kind)} · ${hexStepTier(s)}`;
      } else {
        const f = h.res.firings[h.idx];
        const e = explainStep(P, { rule: h.res.rule, tier: h.res.tier, weight: h.res.weight, sets: f.sets, info: f.info }, h.st);
        const p = promoteHint(e, h.relies[h.idx] || []);
        roles = p.nudgeRoles;
        marks = [...e.targets.shaded, ...e.targets.loop, ...e.targets.segOn.flatMap((x) => [P.edgeA[x], P.edgeB[x]]), ...(e.targets.segOff || []).flatMap((x) => [P.edgeA[x], P.edgeB[x]])];
        title = p.nudgeTitle;
      }
      const n = nudgeOf(roles, marks);
      overlay = { roles: n.roles };
      line('hint-meta', title);
      line('', n.text);
    } else if (h.kind === 'hexstep') {
      const s = h.step, name = (i) => cellName(P, i);
      const why = s.explain && s.explain.roles;                    // an imagine step that is explained also marks the arrows, the cells it counts and the trouble
      const imag = s.explain && s.explain.imagined;
      overlay = { roles: why ? { ...why, focus: s.focus } : { focus: s.focus, clue: s.clue || [], range: s.range || [], problem: s.problem || [], path: s.path || [] }, shaded: s.shaded, loop: s.loop, segOn: s.segOn, chain: s.chain, imagined: imag };
      line('hint-meta', `${ruleName(s.kind === 'rule' ? s.rule : s.kind)} · ${hexStepTier(s)}`);
      if (s.explain && s.explain.items && s.explain.items.length > 1) {
        line('hint-intro', s.explain.intro);
        const ol = document.createElement('ol');
        ol.className = 'hint-steps';
        for (const item of s.explain.items) {
          const li = document.createElement('li');
          li.textContent = item;
          ol.appendChild(li);
        }
        t.appendChild(ol);
        line('hint-verdict', s.explain.verdict);
      } else {
        line('', describeHexStep(s, name));
      }
      legend(overlay.roles, s.chain, imag, s.segOn, []);
    } else if (h.kind === 'stuck') {
      overlay = { undecided: h.undecided };
      line('hint-meta', 'stuck');
      line('', `The draft solver is stuck: none of its rules finds a next step from here. The tinted cells are the ${h.undecided.length} it still cannot decide.`);
      line('hint-more', 'This is a place to look for an inference the solver is missing.');
    } else {
      const f = h.res.firings[h.idx];
      const e = explainStep(P, { rule: h.res.rule, tier: h.res.tier, weight: h.res.weight, sets: f.sets, info: f.info }, h.st);
      const p = promoteHint(e, h.relies[h.idx] || []);
      overlay = { roles: p.roles, shaded: e.targets.shaded, loop: e.targets.loop, segOn: e.targets.segOn, segOff: p.segOff, chain: p.chain, imagined: p.imagined };
      line('hint-meta', p.title);
      line('', p.text);
      if (p.reliesTexts.length) {
        const shown = p.reliesTexts.slice(-2);
        line('hint-more', `Relies on: ${shown.join(' ')}${p.reliesTexts.length > shown.length ? ` (and ${p.reliesTexts.length - shown.length} more)` : ''}`);
      }
      legend(p.roles, p.chain, p.imagined, e.targets.segOn, p.segOff);
      if (h.res.firings.length > 1) line('hint-more', `${h.idx + 1} of ${h.res.firings.length} steps${p.promoted ? '' : ' of this rule'}; press Hint for the next.`);
    }
    t.hidden = false;
    makeRoom(t);
    board.render(state.marks, analyse(), overlay);
    if (scroll) revealAnswer(t);
    if (h.kind === 'step' && h.full && h.background.length && h.relies[h.idx] === undefined) askWhatItReliesOn(h, h.idx);
  }

  $('hint-btn').addEventListener('click', hint);
  return { cancel };
}
