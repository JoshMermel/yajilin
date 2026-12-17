// Settings -> Offline play: the switch, and a line under it saying what is saved on this device (js/offline.js does the work, sw.js serves it).
import { offlineSupported, offlineIsOn, setOfflineOn, removeOffline, saveForOffline } from './offline.js';
import { $ } from './dom.js';

/** Returns { keep }: call it once the list of books is loaded, to save whatever is still missing if offline play is on. */
export function setupOffline({ state }) {
  const box = $('setting-offline');
  const say = (text) => { $('offline-status').textContent = text; };

  /** Save the app and every listed book; true unless the save was abandoned (offline play switched off meanwhile). */
  async function save() {
    const books = state.books.filter((b) => b.file && !b.hidden).map((b) => b.file);
    if (!books.length) { say('Nothing saved: the list of books did not load.'); return false; }
    say('Saving the books…');
    const result = await saveForOffline(['data/manifest.json', ...books]);
    if (!result) { if (!offlineIsOn()) say(''); return false; }
    say(result.missing ? `Not fully saved: ${result.missing} of ${result.total} files are missing. They will be tried again next time.`
      : `Ready: the app and all ${books.length} books are saved on this device.`);
    return true;
  }

  function keep() {
    if (!offlineSupported() || !offlineIsOn()) return;
    save().catch((err) => { console.warn('Offline copy not saved:', err); say('Not saved on this device yet.'); });
  }

  box.checked = offlineIsOn();
  box.addEventListener('change', async () => {
    if (!offlineSupported()) {
      box.checked = false;
      say(window.isSecureContext ? 'This browser does not support offline play.' : 'Offline play needs the https:// address.');
      return;
    }
    const turningOn = box.checked;
    setOfflineOn(turningOn);
    try {
      if (turningOn) {
        const ok = await save();
        if (!ok) { box.checked = false; setOfflineOn(false); }
      } else { say(''); await removeOffline(); }
    } catch (err) {
      console.error(err);
      box.checked = false;
      setOfflineOn(false);
      say(turningOn ? 'Could not turn offline play on.' : 'Could not clear the offline copy.');
    }
  });
  window.addEventListener('online', keep);          // back on a connection: fetch whatever is still missing
  return { keep };
}
