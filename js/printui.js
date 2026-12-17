// --- Print puzzles (Settings -> Print puzzles): pick a range of the current book, build a print-only page (js/print.js) and open the
// browser's print dialog ("Save as PDF" there). The booklet styles apply only while a booklet is being printed, so Ctrl+P on the
// game still prints the page as usual.
import { parseSelection, planPrint, buildPrintRoot, clearPageRule, PAPERS } from './print.js';
import { storedSolution } from './logic.js';
import { $, store } from './dom.js';
import { setupModal } from './modals.js';

const endBookletPrint = () => {
  document.body.classList.remove('printing-booklet');
  clearPageRule();
  const root = $('print-root');
  if (root) root.textContent = '';
};
const printSolution = (P) => storedSolution(P);       // only stored solutions: solving a whole book here would freeze the page
export function setupPrint({ state, settingsModal }) {
  window.addEventListener('afterprint', endBookletPrint);
  matchMedia('print').addEventListener?.('change', (e) => { if (!e.matches) endBookletPrint(); });   // iOS skips afterprint
  const sel = $('print-selection'), sizeSel = $('print-size'), paperSel = $('print-paper'), keyBox = $('print-answer-key'), bindBox = $('print-binding');
  const err = $('print-error'), summary = $('print-summary'), go = $('print-go-btn');
  const savedSize = store.get('yj_printSize');
  if ([...sizeSel.options].some((o) => o.value === savedSize)) sizeSel.value = savedSize;
  const savedPaper = store.get('yj_printPaper');
  if ([...paperSel.options].some((o) => o.value === savedPaper)) paperSel.value = savedPaper;
  keyBox.checked = store.get('yj_printKey') !== '0';
  bindBox.checked = store.get('yj_printBinding') === '1';
  const update = () => {
    const puzzles = state.book ? state.book.puzzles : [];
    const { ids, error } = parseSelection(sel.value, puzzles.length);
    err.hidden = !error; err.textContent = error ?? ''; go.disabled = Boolean(error);
    if (error) { summary.textContent = ''; return null; }
    const size = sizeSel.value, paper = paperSel.value, binding = bindBox.checked;
    const keyIds = keyBox.checked ? ids.filter((id) => printSolution(puzzles[id - 1])) : [];
    const plan = planPrint({ puzzles, ids, keyIds, size, paper, binding });
    const sheetName = PAPERS[paper]?.name;
    const pages = (n) => `${n} page${n === 1 ? '' : 's'}`;
    summary.textContent = `${ids.length} puzzle${ids.length === 1 ? '' : 's'}, ${plan.perPage} per page: ${pages(plan.puzzlePages)}`
      + (plan.blankPages ? ' + 1 blank page' : '')
      + (plan.keyPages ? ` + ${pages(plan.keyPages)} of answers (${plan.keyPerPage} per page).` : '.')
      + (sheetName ? ` If the print dialog shows another paper size, choose ${sheetName}.` : '')       // not every browser takes the page's choice
      + (binding ? ' Print on both sides, flipping on the long edge.' : '');
    return { ids, puzzles, size, paper, binding };
  };
  setupModal('print-modal', 'print-btn', () => {
    settingsModal.close();
    const total = state.book ? state.book.puzzles.length : 0;
    $('print-book-name').textContent = state.book ? state.book.name : '';
    $('print-book-total').textContent = total;
    sel.value = total === 0 ? '' : total === 1 ? '1' : `${state.idx + 1}-${Math.min(total, state.idx + 10)}`;      // ten puzzles from the one you are on
    update();
    if (matchMedia('(pointer: fine)').matches) setTimeout(() => { sel.focus(); sel.select(); }, 0);   // not on a phone: it would pop the keyboard up
  });
  sel.addEventListener('input', update);
  sizeSel.addEventListener('change', () => { store.set('yj_printSize', sizeSel.value); update(); });
  paperSel.addEventListener('change', () => { store.set('yj_printPaper', paperSel.value); update(); });
  keyBox.addEventListener('change', () => { store.set('yj_printKey', keyBox.checked ? '1' : '0'); update(); });
  bindBox.addEventListener('change', () => { store.set('yj_printBinding', bindBox.checked ? '1' : '0'); update(); });
  go.addEventListener('click', () => {
    const r = update();
    if (!r) return;
    buildPrintRoot({ book: { title: state.book.name }, puzzles: r.puzzles, ids: r.ids, size: r.size, paper: r.paper, binding: r.binding, includeKey: keyBox.checked, solutionOf: printSolution });
    document.body.classList.add('printing-booklet');      // style.css prints only the booklet while this is set
    window.print();
  });
}
