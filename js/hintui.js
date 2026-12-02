// The Hint button: asks the draft solver for a next step and shows it, on the board and in the message box.
import { colName, initialState, E_ON, SHADED, LOOP } from './logic.js';
import { describeHexStep } from './hexhint.js';
import { runHintTask } from './hintwork.js';
import { makeHintRunner } from './hintrunner.js';
import { explainStep, ROLES, KEYED_ROLES, ruleName } from './explain.js';
import { $ } from './dom.js';
import { toast, retireToast, holdToast } from './toast.js';

const THINKING_AFTER = 250;       // ms: a quicker step shows no "looking" message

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
      if (h.visible && h.kind === 'step') h.idx = (h.idx + 1) % h.res.firings.length; // pressing again: the next step of the same rule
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
    runner.run({ kind: 'step', P, st: solverState() }, (err, found) => {
      clearTimeout(waiting.timer);
      waiting = null;
      if (err) { console.error(err); toast('Hint failed on this position.'); return; }
      state.hint = { sig, visible: true, idx: 0, relies: [], ...found };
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
    const els = $('board').querySelectorAll('.ghost-shade, .ghost-dot, .ghost-seg, .hint-focus-ring, .wrong, .wrong-seg');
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
    runner.run({ kind: 'relies', P: state.P, st: h.st, rule: h.res.rule, firing: h.res.firings[idx], background: h.background }, (err, texts) => {
      if (err) console.error(err);
      h.relies[idx] = texts || [];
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
    const legend = (roles, chain = [], imagined = null) => {
      const used = KEYED_ROLES.filter((r) => (roles[r] || []).length);
      const forced = chain.length || (imagined && (imagined.shaded.length || imagined.loop.length));
      if (!used.length && !forced) return;
      const d = document.createElement('div');
      d.className = 'hint-legend';
      for (const r of used) {
        const span = document.createElement('span');
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.style.background = r === 'problem' ? 'repeating-linear-gradient(45deg, var(--hint-problem) 0 2px, transparent 2px 4px)' : `var(--hint-${r})`;
        span.append(chip, ROLES[r]);
        d.appendChild(span);
      }
      if (forced) {     // what the imagined move would force: lines, boxes and dots, all in the problem colour (dashed)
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
    } else if (h.kind === 'hexstep') {
      const s = h.step, name = (i) => `${colName(i % P.cols)}${((i / P.cols) | 0) + 1}`;
      const why = s.explain && s.explain.roles;                    // an imagine step that is explained also marks the arrows, the cells it counts and the trouble
      const imag = s.explain && s.explain.imagined;
      overlay = { roles: why ? { ...why, focus: s.focus } : { focus: s.focus, clue: s.clue || [], range: s.range || [] }, shaded: s.shaded, loop: s.loop, segOn: s.segOn, chain: s.chain, imagined: imag };
      line('hint-meta', ruleName(s.kind === 'rule' ? s.rule : s.kind));
      line('', describeHexStep(s, name));
      legend(overlay.roles, s.chain, imag);
    } else if (h.kind === 'stuck') {
      overlay = { undecided: h.undecided };
      line('hint-meta', 'stuck');
      line('', `The draft solver is stuck: none of its rules finds a next step from here. The tinted cells are the ${h.undecided.length} it still cannot decide.`);
      line('hint-more', 'This is a place to look for an inference the solver is missing.');
    } else {
      const f = h.res.firings[h.idx];
      const e = explainStep(P, { rule: h.res.rule, tier: h.res.tier, weight: h.res.weight, sets: f.sets, info: f.info }, h.st);
      overlay = { roles: e.roles, shaded: e.targets.shaded, loop: e.targets.loop, segOn: e.targets.segOn, segOff: e.targets.segOff, chain: e.chain, imagined: e.imagined };
      line('hint-meta', `${ruleName(e.rule)} · ${e.tier}`);
      line('', e.text);
      const used = h.relies[h.idx];          // the skipped "no segment here" facts this step needs (not the ones merely passed on the way): see reliesOn
      if (used?.length) {
        const shown = used.slice(-2);
        line('hint-more', `Relies on: ${shown.join(' ')}${used.length > shown.length ? ` (and ${used.length - shown.length} more)` : ''}`);
      }
      legend(e.roles, e.chain, e.imagined);
      if (h.res.firings.length > 1) line('hint-more', `${h.idx + 1} of ${h.res.firings.length} steps of this rule; press Hint for the next.`);
    }
    t.hidden = false;
    makeRoom(t);
    board.render(state.marks, analyse(), overlay);
    if (scroll) revealAnswer(t);
    if (h.kind === 'step' && h.background.length && h.relies[h.idx] === undefined) askWhatItReliesOn(h, h.idx);
  }

  $('hint-btn').addEventListener('click', hint);
  return { cancel };
}
