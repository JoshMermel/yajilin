// The message box: short notices, and the frame the Hint panel is shown in.
import { $ } from './dom.js';

let toastTimer = null;
export function toast(msg) {
  const t = $('toast');
  t.classList.remove('hint', 'below', 'ghost', 'busy');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, Math.max(3500, msg.length * 70));     // a long message stays longer
}
// A message that sits in the page under the board keeps its space when it goes away (invisible, not removed): taking it out would shorten the page,
// the board would jump under the pointer, and the click that dismissed it would land on the wrong cell.
export function retireToast(t) {
  if (t.classList.contains('below') && !t.hidden) { t.classList.add('ghost'); } else t.hidden = true;
}
export function hideHintToast() { const t = $('toast'); if (t.classList.contains('hint')) retireToast(t); }
export function dropToast() { const t = $('toast'); t.hidden = true; t.classList.remove('hint', 'below', 'ghost', 'busy'); }   // no message and no reserved space (a new puzzle)

/** Stop a notice's timer from hiding what is put in the box next. */
export const holdToast = () => clearTimeout(toastTimer);
