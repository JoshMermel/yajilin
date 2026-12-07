// What a key press on the page asks for, kept apart from the page so it can be tested. The browser keeps every key it has a use for:
// typing in a field, and the arrows with a modifier (Cmd/Alt+arrow is Back and Forward in some browsers, Shift+arrow selects text).

const typingIn = (t) => !!t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable === true);

/**
 * `e` a keydown event (only key, metaKey, ctrlKey, altKey, shiftKey and target are read); `gesture`: is a stroke being drawn;
 * `modal`: is a dialog open. Returns 'cancel' | 'close' | 'undo' | 'redo' | 'prev' | 'next' | null.
 */
export function keyAction(e, { gesture = false, modal = false } = {}) {
  if (e.key === 'Escape') return gesture ? 'cancel' : 'close';
  if (typingIn(e.target) || modal) return null;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
    if (k === 'y' && !e.shiftKey) return 'redo';
    return null;
  }
  if (mod || e.altKey || e.shiftKey) return null;
  if (e.key === 'ArrowLeft') return 'prev';
  if (e.key === 'ArrowRight') return 'next';
  return null;
}

/**
 * Browse: which tile a key moves to. `centers` are the tiles' [x, y] centres on screen, in order; `from` the focused one. Left and right go
 * one tile back or on, up and down to the nearest row above or below (section headings break the rows, so rows are found by position, not
 * by counting columns), to the tile in it closest across; Home and End to the first and last. Returns the tile's index, or -1 for a key
 * that is not a move.
 */
export function tileMove(centers, from, key) {
  const n = centers.length;
  if (!n || from < 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  if (key === 'ArrowLeft') return Math.max(0, from - 1);
  if (key === 'ArrowRight') return Math.min(n - 1, from + 1);
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return -1;
  const [x, y] = centers[from], down = key === 'ArrowDown', SAME = 2;   // px: centres this close are one row
  let row = null;
  for (const [, cy] of centers) if ((down ? cy > y + SAME : cy < y - SAME) && (row === null || (down ? cy < row : cy > row))) row = cy;
  if (row === null) return from;                                           // already in the first or last row
  let best = from, bestD = Infinity;
  centers.forEach(([cx, cy], i) => { if (Math.abs(cy - row) <= SAME && Math.abs(cx - x) < bestD) { bestD = Math.abs(cx - x); best = i; } });
  return best;
}
