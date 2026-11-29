// The Hint button: asks the draft solver for a next step and shows it, on the board and in the message box.
import { colName, initialState, E_ON, SHADED, LOOP, UNKNOWN } from './logic.js';
import { hexNextStep, describeHexStep } from './hexhint.js';
import { nextMarkableStep, reliesOn } from './hintstep.js';
import { explainStep, ROLES, KEYED_ROLES, ruleName } from './explain.js';
import { $ } from './dom.js';
import { toast, retireToast, holdToast } from './toast.js';

/** `state` is the app's state, `analyse` what the board is drawn with, `solutionOf` the puzzle's solution or null. */
export function setupHint({ state, board, analyse, solutionOf }) {
  function dismissToast() {
    const t = $('toast');
    if (t.hidden || t.classList.contains('ghost')) return;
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
    } else {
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
      } else {
        const st = solverState();
        const t0 = performance.now();
        if (P.hex) {                                 // hex boards: the machine's own reasoning (js/hexhint.js), not the square rules
          const step = hexNextStep(P, st), ms = Math.round(performance.now() - t0);
          if (step) state.hint = { sig, kind: 'hexstep', visible: true, step, ms };
          else {
            const undecided = [];
            for (let i = 0; i < P.N; i++) if (st.cell[i] === UNKNOWN) undecided.push(i);
            state.hint = { sig, kind: 'stuck', visible: true, undecided, ms };
          }
          showHint();
          return;
        }
        const next = nextMarkableStep(P, st);       // skips steps that only rule a segment out (nothing to mark); see js/hintstep.js
        const res = next && next.res;
        const ms = Math.round(performance.now() - t0);
        if (!res) {
          const undecided = [];
          for (let i = 0; i < P.N; i++) if (st.cell[i] === UNKNOWN) undecided.push(i);
          state.hint = { sig, kind: 'stuck', visible: true, undecided, ms };
        } else {
          state.hint = { sig, kind: 'step', visible: true, res, idx: 0, ms, st, background: next.background };
        }
      }
    }
    showHint();
  }

  function showHint() {
    const h = state.hint, P = state.P;
    const t = $('toast');
    holdToast();
    t.classList.remove('ghost');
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
      if (h.background && h.background.length) {     // the skipped "no segment here" facts this step needs (not the ones merely passed on the way): see reliesOn
        const used = reliesOn(P, h.st, h.res.rule, f, h.background), shown = used.slice(-2);
        if (shown.length) line('hint-more', `Relies on: ${shown.map((b) => b.text).join(' ')}${used.length > shown.length ? ` (and ${used.length - shown.length} more)` : ''}`);
      }
      legend(e.roles, e.chain, e.imagined);
      if (h.res.firings.length > 1) line('hint-more', `${h.idx + 1} of ${h.res.firings.length} steps of this rule; press Hint for the next.`);
    }
    t.hidden = false;
    // sit at the bottom of the window unless that would cover the board: then it goes in the page, just under the board (scrolled into view)
    t.classList.remove('below');
    const b = $('board').getBoundingClientRect(), tr = t.getBoundingClientRect();
    if (tr.top < b.bottom && tr.bottom > b.top) {
      t.classList.add('below');
      const r = t.getBoundingClientRect();
      if (r.bottom > innerHeight) t.scrollIntoView({ block: 'end', behavior: 'smooth' });
    }
    board.render(state.marks, analyse(), overlay);
  }

  $('hint-btn').addEventListener('click', hint);
}
