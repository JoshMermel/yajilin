// The message box: short notices, and the frame the Hint panel is shown in.
import { $ } from './dom.js';

let toastTimer = null;
export function toast(msg) {
  const t = $('toast');
  t.classList.remove('hint', 'busy');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, Math.max(3500, msg.length * 70));     // a long message stays longer
}
// The message box floats over the bottom of the window and never moves the page. The Hint panel is tall, so while it is up the page gets room under
// the board (--toast-space) to scroll the last rows above it; the room stays when the panel goes, so the page does not shorten and jump.
export function retireToast(t) { t.hidden = true; }
export function hideHintToast() { const t = $('toast'); if (t.classList.contains('hint')) retireToast(t); }
export function dropToast() { const t = $('toast'); t.hidden = true; t.classList.remove('hint', 'busy'); document.documentElement.style.removeProperty('--toast-space'); }   // a new puzzle: no message, no reserved room

/** Stop a notice's timer from hiding what is put in the box next. */
export const holdToast = () => clearTimeout(toastTimer);
