// The two things every part of the app uses: element lookup, and the browser's storage.
export const $ = (id) => document.getElementById(id);

let warned = false;
/** Say, once, that writes to storage are failing: otherwise progress is lost without a word. */
function saveFailed() {
  if (warned) return;
  warned = true;
  $('save-warning').hidden = false;
  $('save-warning-close').addEventListener('click', () => { $('save-warning').hidden = true; });
}

export const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  /** Write, saying nothing if it fails: for what the caller reports itself. Returns whether it worked. */
  trySet(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
  set(k, v) { if (!this.trySet(k, v)) saveFailed(); },       // private mode, storage full or blocked
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
