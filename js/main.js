// App controller: books and puzzle selection, marks, undo/redo, persistence, checks, settings.
import { rotated, turnMarks, realEdges } from './rotate.js';
import { compile, parseCsv, puzzleHash, solve, storedSolution, checkSolved, isHexPolygon, E_ON, SHADED, LOOP } from './logic.js';
import { Board, LABEL } from './board.js';
import { clueStates } from './clues.js';
import { $, store } from './dom.js';
import { toast, hideHintToast, dropToast } from './toast.js';
import { setupModal, modalOpen, closeOpenModal } from './modals.js';
import { keyAction } from './keys.js';
import { setupHint } from './hintui.js';
import { setupPickers, syncBookButton } from './pickers.js';
import { setupPrint } from './printui.js';
import { setupOffline } from './offlineui.js';
import { setupPaletteUI, paletteOptions } from './paletteui.js';
import { nextMark, reconcile as reconcileDots, applyAutoDots } from './marks.js';
import { sanitizeCustom, validId } from './palettes.js';
import { helpContent } from './help.js';

const state = {
  books: [],        // [{ id, name, label, group, blurb, file | puzzles }]
  groups: [],       // [{ name, blurb, layout }]: the book picker's sections, in order
  loaded: new Map(),// book id -> its raw puzzles (for the solved counts in the picker)
  compiled: new Map(), // book id -> compiled puzzles cache
  book: null,       // the loaded book: { id, name, puzzles: [compiled puzzle] }
  idx: 0,
  P: null,
  marks: null,      // { cells: Uint8Array, edges: Uint8Array }
  undo: [], redo: [],
  pending: null,    // snapshot at the start of the current gesture
  drawMode: 1,
  solved: false,
  lastCell: -1,     // cell most recently drawn into, so the solve wave starts where the loop closed
  hint: null,       // { sig, kind: 'wrong'|'stuck'|'step', visible, ... } for the Hint button
};

// Settings (all remembered in localStorage)
const savedCustom = (() => { try { return sanitizeCustom(JSON.parse(store.get('yj_pathCustom'))); } catch { return null; } })();
const settings = {
  colorLines: store.get('yj_colorLines') === '1', // color each separate path differently
  palette: validId(store.get('yj_pathPalette'), savedCustom), // ... with this palette: a preset's id, or 'custom' (js/palettes.js)
  custom: savedCustom,                                         // the player's own palette: a list of '#rrggbb' for the white board
  autoDots: store.get('yj_autoDots') === '1',     // automatic dots: next to a box, and along a satisfied clue
};

const board = new Board($('board'), {
  onStart: () => { state.pending = snapshot(); state.drawMode = -1; state.dragDirty = false; },
  onTap: (cell) => cycleCell(cell),
  onStep: (a, b, first) => dragStep(a, b, first),
  onMoved: () => { if (state.dragDirty) { state.dragDirty = false; refresh(); } },
  onEnd: (cancelled) => endGesture(cancelled),
  onRight: (cell) => toggleBox(cell),
});
board.setOptions({ colorLines: settings.colorLines, ...paletteOptions(settings) });

// ------------------------------------------------------------ marks

const snapshot = () => ({ cells: state.marks.cells.slice(), edges: state.marks.edges.slice(), auto: state.marks.auto.slice() });
const sameMarks = (a, b) => a.cells.every((v, i) => v === b.cells[i]) && a.edges.every((v, i) => v === b.edges[i]) && a.auto.every((v, i) => v === b.auto[i]);
const emptyMarks = (P) => {
  const m = { cells: new Uint8Array(P.N), edges: new Uint8Array(P.numEdges), auto: new Uint8Array(P.N) };
  for (const i of P.boxIdx) m.cells[i] = 1; // pre-placed boxes are always there
  return m;
};
const isBox = (i) => state.P.boxIdx.includes(i);

/** Nothing of the player's own on the board (automatic dots do not count). */
function isPristine(m) {
  const P = state.P;
  if (m.edges.some((v) => v)) return false;
  for (let i = 0; i < P.N; i++) {
    const want = P.boxIdx.includes(i) ? 1 : 0;
    if (m.cells[i] === want) continue;
    if (!(m.cells[i] === 2 && m.auto[i])) return false;
  }
  return true;
}

// ---- automatic dots: the rules live in js/marks.js (reasonsOf, reconcile, applyAutoDots); `settings.autoDots` says whether they are on.
const reconcile = (P, prev, cur) => reconcileDots(P, prev, cur, settings.autoDots);
/**
 * Make a stored position (a save, or an undo step kept from an earlier visit) agree with the switch. Off: no automatic dots. On: none that has
 * lost its reasons, and none are added, so dots the player cleared stay cleared.
 */
function settleDots(P, m) {
  if (settings.autoDots) reconcileDots(P, null, m, false);
  else applyAutoDots(P, m, false);
  return m;
}

/** The empty board (with automatic dots for reasons that exist from the start: pre-placed boxes, clues of 0). */
function freshMarks(P) {
  const m = emptyMarks(P);
  if (settings.autoDots) reconcile(P, null, m);
  return m;
}

/** Shade cell i: a shaded cell is not on the loop, so its segments go. (Automatic dots follow in reconcile.) */
function shade(i) {
  const m = state.marks;
  m.cells[i] = 1; m.auto[i] = 0;
  removeEdgesAt(i);
}

function cycleCell(i) {
  const P = state.P;
  if (P.clueAt[i] >= 0 || isBox(i)) return;
  const m = state.marks, before = state.pending || snapshot();
  // empty -> dot -> box -> empty; a cell a segment passes through is already on the loop, so it goes straight to a box (see js/marks.js)
  let lined = false;
  for (let d = 0; d < P.K; d++) { const x = P.ed[i * P.K + d]; if (x >= 0 && m.edges[x]) lined = true; }
  const next = nextMark(m.cells[i], lined);
  if (next === 1) shade(i); else { m.cells[i] = next; m.auto[i] = 0; }
  reconcile(P, before, m);
  refresh();
}

/** Right-click: put a box on the cell, or take it off again. */
function toggleBox(i) {
  const P = state.P;
  if (P.clueAt[i] >= 0 || isBox(i)) return;
  const m = state.marks, before = state.pending || snapshot();
  if (m.cells[i] === 1) { m.cells[i] = 0; m.auto[i] = 0; } else shade(i);
  reconcile(P, before, m);
  refresh();
}

function removeEdgesAt(i) {
  const P = state.P;
  for (let d = 0; d < P.K; d++) { const x = P.ed[i * P.K + d]; if (x >= 0) state.marks.edges[x] = 0; }
}

function dragStep(a, b, first) {
  const P = state.P, m = state.marks;
  let x = -1;
  for (let d = 0; d < P.K; d++) if (P.nb[a * P.K + d] === b) x = P.ed[a * P.K + d];
  if (x < 0 || m.cells[a] === 1 || m.cells[b] === 1) return; // clue cells and shaded cells carry no loop
  if (first || state.drawMode < 0) state.drawMode = m.edges[x] ? 0 : 1;
  m.edges[x] = state.drawMode;
  state.lastCell = b;
  state.dragDirty = true;
}

function endGesture(cancelled) {
  const before = state.pending;
  state.pending = null;
  if (!before) return;
  if (cancelled) { state.marks = before; refresh(); return; }
  if (!sameMarks(before, state.marks)) {
    state.undo.push(before);
    state.redo = [];
    save();
  }
  updateButtons();
}

function undo() {
  if (!state.undo.length) return;
  state.redo.push(snapshot());
  state.marks = state.undo.pop();
  save(); refresh();
}
function redo() {
  if (!state.redo.length) return;
  state.undo.push(snapshot());
  state.marks = state.redo.pop();
  save(); refresh();
}
function reset() {
  if (!state.P || isPristine(state.marks)) return;
  state.undo.push(snapshot()); state.redo = [];
  state.marks = freshMarks(state.P);
  save(); refresh();
}

// ------------------------------------------------------------ analysis for drawing

function analyse() {
  const P = state.P, m = state.marks;
  const clueState = clueStates(P, m);
  const badShaded = new Set();
  for (let i = 0; i < P.N; i++) {
    if (m.cells[i] !== 1) continue;
    for (let d = 0; d < P.K; d++) { const j = P.nb[i * P.K + d]; if (j >= 0 && m.cells[j] === 1) { badShaded.add(i); badShaded.add(j); } }
  }
  return { clueState, badShaded };
}

function isSolved() {
  const m = state.marks;
  const shaded = Uint8Array.from(m.cells, (v) => (v === 1 ? 1 : 0));
  return checkSolved(state.P, shaded, m.edges);
}

/** Size the board so a cell is comfortable on big puzzles too: up to 46px, down to 26px, widening the page if needed. */
function fitBoard() {
  const P = state.P;
  if (!P) return;
  const off = LABEL;
  const avail = Math.min(window.innerWidth - 24, 1500);
  const px = Math.max(26, Math.min(46, Math.floor(avail / (P.cols + 0.5))));
  const width = Math.round((board.size().W * px) / 44);
  $('board').style.width = `${width}px`;
  $('game-container').style.maxWidth = `${Math.max(640, width + 24)}px`;
}
window.addEventListener('resize', fitBoard);

function refresh() {
  state.hint = null; hintUI.cancel(); hideHintToast(); // any change to the board clears the hint, and stops one being looked for
  const solved = isSolved();
  if (!solved) board.clearSolveWave();
  board.render(state.marks, analyse());
  if (solved && !state.solved) { markSolved(); board.playSolveWave(state.lastCell); }
  state.solved = solved;
  $('board').classList.toggle('solved', solved);
  $('status').textContent = solved ? 'Solved!' : '';
  $('status').classList.toggle('solved', solved);
  updateButtons();
}

function updateButtons() {
  $('undo-btn').disabled = !state.undo.length;
  $('redo-btn').disabled = !state.redo.length;
  $('reset-btn').disabled = isPristine(state.marks);
}

// ------------------------------------------------------------ persistence

const saveKey = (P) => `yj_save_${puzzleHash(P)}`;
const hasSave = (P) => store.get(saveKey(P)) !== null;

// progress is stored in the puzzle's ORIGINAL orientation, whichever way the board is shown (js/rotate.js)
function save() {
  const P = state.P;
  const m = P.rotated ? turnMarks(state.marks, state.orig.rows, state.orig.cols, false) : state.marks;
  if (isPristine(state.marks)) { store.del(saveKey(P)); return; }
  store.set(saveKey(P), JSON.stringify({ c: Array.from(m.cells).join(''), e: Array.from(m.edges).join(''), a: Array.from(m.auto).join('') }));
}

function load(P) {
  let m = null;
  const O = P.rotated ? state.orig : P;       // the saved marks are in the original's orientation
  try {
    const s = JSON.parse(store.get(saveKey(P)) || 'null');
    if (s && s.c.length === O.N && s.e.length === O.numEdges) {
      m = emptyMarks(O);
      for (let i = 0; i < O.N; i++) m.cells[i] = +s.c[i];
      const real = O.hex ? Array.from(O.edgeA, (a) => a >= 0) : realEdges(O.rows, O.cols);       // saves written by an older build may hold segments on slots that are no edge (a turning bug): drop them
      for (let i = 0; i < O.numEdges; i++) m.edges[i] = real[i] ? +s.e[i] : 0;
      if (s.a && s.a.length === O.N) for (let i = 0; i < O.N; i++) m.auto[i] = +s.a[i];
      if (P.rotated) m = turnMarks(m, O.rows, O.cols, true);
    }
  } catch { m = null; /* corrupt save: start fresh */ }
  if (!m) return freshMarks(P);
  for (const i of P.boxIdx) m.cells[i] = 1;
  return settleDots(P, m);
}

// ---- undo and redo, kept for each puzzle while the page is open (never written to storage), in the ORIGINAL orientation like the saves
const histories = new Map();          // puzzle hash -> { now, undo, redo }
const copyMarks = (m) => ({ cells: m.cells.slice(), edges: m.edges.slice(), auto: m.auto.slice() });
/** The same position as far as the player is concerned (automatic dots do not count). */
function samePosition(a, b) {
  const own = (m, i) => (m.cells[i] === 2 && m.auto[i] ? 0 : m.cells[i]);
  return a.edges.every((v, i) => v === b.edges[i]) && a.cells.every((_, i) => own(a, i) === own(b, i));
}
/** Remember the shown puzzle's history before another one (or the same one again) is opened. */
function keepHistory() {
  const P = state.P;
  if (!P) return;
  const back = (m) => (P.rotated ? turnMarks(m, state.orig.rows, state.orig.cols, false) : copyMarks(m));
  const key = puzzleHash(P);
  if (!state.undo.length && !state.redo.length) histories.delete(key);
  else histories.set(key, { now: back(state.marks), undo: state.undo.map(back), redo: state.redo.map(back) });
}
/** The history kept for the puzzle just loaded, if the board is still where it was left (not, say, changed since in another tab). */
function restoreHistory(P) {
  const h = histories.get(puzzleHash(P));
  const turn = (m) => settleDots(P, P.rotated ? turnMarks(m, state.orig.rows, state.orig.cols, true) : copyMarks(m));
  const same = h && samePosition(turn(h.now), state.marks);
  state.undo = same ? h.undo.map(turn) : [];
  state.redo = same ? h.redo.map(turn) : [];
}

const solvedSet = () => { try { return new Set(JSON.parse(store.get('yj_solved') || '[]')); } catch { return new Set(); } };
function markSolved() {
  const s = solvedSet(); s.add(puzzleHash(state.P));
  store.set('yj_solved', JSON.stringify([...s]));
  recordBookSolved();
}

// How many puzzles of each book are solved, remembered per book so the book picker can show it without loading every book (a book's
// puzzles are fetched only when it is opened; the count is refreshed then and whenever a puzzle is solved).
const bookSolved = () => { try { return JSON.parse(store.get('yj_book_solved') || '{}'); } catch { return {}; } };
function recordBookSolved() {
  if (!state.book) return;
  const solved = solvedSet();
  const all = bookSolved();
  all[state.book.id] = state.book.puzzles.filter((p) => solved.has(puzzleHash(p))).length;
  store.set('yj_book_solved', JSON.stringify(all));
}

// ------------------------------------------------------------ check

// A puzzle with no usable stored solution is solved here, with a limit on the search so that one without any solution cannot freeze the page
// (the limit shrinks on big boards, where each step of the search costs more).
const solveLimit = (P) => Math.max(2000, Math.round(8e6 / P.N));
function solutionOf(P) {
  if (P._sol === undefined) {
    P._sol = storedSolution(P);
    if (!P._sol) { const r = solve(P, { limit: 1, maxNodes: solveLimit(P) }); P._sol = r.solutions[0] || null; }
  }
  return P._sol;
}

function checkSoFar() {
  const P = state.P, m = state.marks;
  if (!P) return;
  const sol = solutionOf(P);
  if (!sol) { toast('This puzzle has no solution on file.'); return; }
  let wrong = 0, marked = 0;
  for (let i = 0; i < P.N; i++) {
    if (m.cells[i] === 1) { if (!isBox(i)) marked++; if (sol.cell[i] !== SHADED) wrong++; }
    else if (m.cells[i] === 2) { if (!m.auto[i]) marked++; if (sol.cell[i] !== LOOP) wrong++; }
  }
  for (let x = 0; x < P.numEdges; x++) if (m.edges[x]) { marked++; if (sol.e[x] !== E_ON) wrong++; }
  toast(wrong ? `${wrong} mark${wrong === 1 ? ' is' : 's are'} incorrect.` : marked ? 'So far so good!' : 'Nothing marked yet.');
}

// ------------------------------------------------------------ books and puzzles

async function fetchBook(entry) {
  if (entry.puzzles) return entry.puzzles;
  if (state.loaded.has(entry.id)) return state.loaded.get(entry.id);
  const res = await fetch(entry.file);
  if (!res.ok) throw new Error(`${entry.file}: ${res.status}`);
  const raw = parseCsv(await res.text());
  state.loaded.set(entry.id, raw);
  return raw;
}

let bookRequest = 0;       // books load at their own pace: only the latest one asked for is shown
async function openBook(id, idx = 0) {
  const entry = state.books.find((b) => b.id === id) || state.books[0];
  if (!entry) { $('puz-info').textContent = 'No puzzle books found.'; return; }
  const request = ++bookRequest;
  let puzzles;
  try {
    if (state.compiled.has(entry.id) && !entry.puzzles) {
      puzzles = state.compiled.get(entry.id);
    } else {
      puzzles = (await fetchBook(entry)).map(compile);
      if (!entry.puzzles) state.compiled.set(entry.id, puzzles);
    }
    if (!puzzles.length) throw new Error(`no puzzles in ${entry.file || entry.name}`);
  } catch (err) {
    if (request === bookRequest) bookFailed(entry, err);
    return;
  }
  if (request !== bookRequest) return;
  state.book = { id: entry.id, name: entry.name, puzzles };
  recordBookSolved();
  syncBookButton(state);
  $('puz-total').textContent = puzzles.length;
  $('puz-num').max = puzzles.length;
  const whole = Math.trunc(idx) || 0;              // (?puzzle=2.5, or a number that is none)
  openPuzzle(Math.min(Math.max(whole, 0), puzzles.length - 1));
}
/** Say that a book could not be loaded: over the board if one is showing (it stays), else in its place. */
function bookFailed(entry, err) {
  console.error(err);
  const msg = `Could not load "${entry.label || entry.name}".`;
  if (state.book) { toast(msg); return; }
  syncBookButton(state);
  $('puz-info').textContent = `${msg} Choose another book, or check your connection and reload.`;
}

function openPuzzle(idx) {
  const book = state.book;
  if (!book || !book.puzzles.length) return;
  board.cancel();                       // a stroke still being drawn belongs to the puzzle on screen: drop it before leaving
  dropToast();
  keepHistory();
  state.idx = idx;
  state.flip = false;
  state.lastCell = -1;
  const orig = state.orig = book.puzzles[idx];
  const P = state.P = shownPuzzle(orig);
  state.marks = load(P);
  restoreHistory(P);
  state.solved = isSolved();             // opening an already-solved save is not a fresh solve: refresh() must not mark it again
  board.setPuzzle(P);
  fitBoard();
  $('puz-num').value = idx + 1;
  $('prev-puz').disabled = idx === 0;
  $('next-puz').disabled = idx === book.puzzles.length - 1;
  showInfo();
  renderHelp();
  store.set('yj_last', JSON.stringify({ book: book.id, idx }));
  const url = new URL(location.href);
  url.searchParams.set('book', book.id); url.searchParams.set('puzzle', idx + 1);
  history.replaceState(null, '', url);
  refresh();
}

function showInfo() {
  const P = state.P, tier = P.tier ? ` · ${P.tier}` : '';
  const dim = isHexPolygon(P) ? `Side ${(P.rows + 1) >> 1}` : `${P.cols}×${P.rows}`;
  $('puz-info').textContent = `${P.name} · ${dim}${tier}`;
  $('rotate-btn').hidden = !state.orig || state.orig.hex || state.orig.rows === state.orig.cols && !state.flip;   // a square board looks the same turned (a hex board is never turned)
}

/** How big a cell could be if a rows x cols board had the window to itself (the width AND the height count). */
function cellFit(rows, cols) {
  const off = LABEL;
  const w = Math.min(window.innerWidth - 24, 1500) - off, h = window.innerHeight - 230;
  return Math.min(46, w / (cols + 0.5), h / (rows + 0.5));
}
/** The puzzle as it is shown: a quarter turn if that gives bigger cells, flipped by the Rotate button. */
function shownPuzzle(orig) {
  if (orig.hex) return orig;
  const sideways = orig.rows !== orig.cols && cellFit(orig.cols, orig.rows) > cellFit(orig.rows, orig.cols) * 1.1;
  return sideways !== !!state.flip ? rotated(orig, puzzleHash(orig)) : orig;
}
/** Show the current puzzle the other way up (or back), keeping the marks and the undo history. */
function reorient() {
  if (!state.orig) return;
  const P = shownPuzzle(state.orig);
  if (P === state.P) return;
  board.cancel();                       // a stroke being drawn is in the old orientation's cells
  const turn = (m) => turnMarks(m, state.orig.rows, state.orig.cols, P.rotated);   // from the old orientation to the new
  const back = (m) => (state.P.rotated ? turnMarks(m, state.orig.rows, state.orig.cols, false) : m);
  const conv = (m) => { const o = back(m); return P.rotated ? turn(o) : o; };
  state.marks = conv(state.marks);
  state.undo = state.undo.map(conv); state.redo = state.redo.map(conv);
  state.P = P; state.hint = null; dropToast();
  board.setPuzzle(P);
  fitBoard();
  showInfo();
  renderHelp();
  refresh();
}
let resizeTimer = 0;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(reorient, 200); });

// A CSV the player loaded from disk is remembered (the latest one), so a reload, or a link with ?book=file:name.csv, finds it again.
const rememberFileBook = (name, text) => store.trySet('yj_file_book', JSON.stringify({ name, text }));     // false: there was no room for it
/** The puzzles of a CSV file's text, once every one of them has parsed and compiled; throws, saying why, otherwise. */
function readCsvBook(text) {
  const puzzles = parseCsv(text);
  if (!puzzles.length) throw new Error('no puzzles found in it');
  puzzles.forEach((p, i) => { try { compile(p); } catch (err) { throw new Error(`puzzle ${i + 1}: ${err.message}`); } });
  return puzzles;
}
function restoreFileBook() {
  let f = null;
  try {
    f = JSON.parse(store.get('yj_file_book') || 'null');
    if (f) state.books.push({ id: `file:${f.name}`, name: f.name, puzzles: readCsvBook(f.text) });
  } catch (err) {                                     // unreadable: leave it out
    console.error(err);
    store.del('yj_file_book');                        // (kept by an older version, which did not check it first: say so once)
    if (f) toast(`Could not read your file "${f.name}": ${err.message}`);
  }
}

async function init() {
  let manifest = { books: [] }, failed = false;
  try {
    const res = await fetch('data/manifest.json');
    if (!res.ok) throw new Error(`data/manifest.json: ${res.status}`);
    manifest = await res.json();
  } catch (err) { console.error(err); failed = true; }
  state.books = manifest.books || [];
  state.groups = manifest.groups || [];
  restoreFileBook();
  offline.keep();
  if (!state.books.length) {
    syncBookButton(state);
    $('puz-info').textContent = failed ? 'Could not load the puzzle books. Check your connection and reload, or load a CSV in Settings.' : 'No puzzle books yet. Load a CSV in Settings.';
    return;
  }
  if (failed) toast('Could not load the puzzle books. Showing your file.');
  const params = new URLSearchParams(location.search);
  let last = null;
  try { last = JSON.parse(store.get('yj_last') || 'null'); } catch { /* ignore */ }
  let bookId = params.get('book') || (last && last.book) || manifest.default || state.books[0].id;
  const known = state.books.some((b) => b.id === bookId);
  if (!known) bookId = manifest.default || state.books[0].id;      // a remembered or linked book that no longer exists: start at the default
  const idx = !known ? 0 : params.has('puzzle') ? Math.trunc(+params.get('puzzle')) - 1 : (last && last.book === bookId ? last.idx : 0);
  await openBook(bookId, idx);
}

// ------------------------------------------------------------ wiring

// the arrows (and the arrow keys) stop at either end of the book rather than wrapping round
const step = (d) => { if (!state.book) return; const j = state.idx + d; if (j >= 0 && j < state.book.puzzles.length) openPuzzle(j); };
$('prev-puz').addEventListener('click', () => step(-1));
$('next-puz').addEventListener('click', () => step(1));
$('puz-num').addEventListener('change', (e) => { if (state.book) openPuzzle(Math.min(Math.max((Math.trunc(+e.target.value) || 1) - 1, 0), state.book.puzzles.length - 1)); });
$('undo-btn').addEventListener('click', undo);
$('redo-btn').addEventListener('click', redo);
$('reset-btn').addEventListener('click', reset);
$('check-btn').addEventListener('click', checkSoFar);
const clearBtn = $('clear-saves-btn');
const disarmClear = () => { clearBtn.classList.remove('danger-btn--confirm'); clearBtn.textContent = 'Clear saves'; };
const settingsModal = setupModal('settings-modal', 'settings-btn', () => {
  $('setting-dark-mode').checked = document.documentElement.dataset.theme === 'dark';
  disarmClear();
});
function renderHelp() {
  const { title, goal, rules } = helpContent(state.P);
  $('help-modal-title').textContent = title;
  $('help-goal').innerHTML = goal;
  $('help-rules').innerHTML = rules.map((r) => `<li>${r}</li>`).join('');
}
const helpModal = setupModal('help-modal', 'help-btn', renderHelp);
// the very first visit opens the rules, then remembers it was seen (like polyomino-panel and star battle)
if (!store.get('yj_seenHelp')) { store.set('yj_seenHelp', '1'); helpModal.open(); }
setupPrint({ state, settingsModal });
const offline = setupOffline({ state });
setupPickers({ state, openBook, openPuzzle, fetchBook, dropPendingBook: () => bookRequest++, solvedSet, bookSolved, hasSave });
const hintUI = setupHint({ state, board, analyse, solutionOf });

$('setting-dark-mode').addEventListener('change', (e) => {
  document.documentElement.setAttribute('data-theme', e.target.checked ? 'dark' : 'light');
  store.set('yj_dark', e.target.checked ? '1' : '0');
  board.setOptions(paletteOptions(settings));
  renderPaletteUI();
});
const renderPaletteUI = setupPaletteUI({ settings, board });
$('rotate-btn').addEventListener('click', () => { state.flip = !state.flip; reorient(); });
for (const [id, key, store_key] of [['setting-color-lines', 'colorLines', 'yj_colorLines'], ['setting-auto-dots', 'autoDots', 'yj_autoDots']]) {
  const el = $(id);
  el.checked = settings[key];
  el.addEventListener('change', () => {
    settings[key] = el.checked;
    store.set(store_key, el.checked ? '1' : '0');
    if (key === 'colorLines') {
      board.setOptions({ colorLines: settings.colorLines });
      renderPaletteUI();
    } else if (key === 'autoDots' && state.P) { // on: dots for everything already on the board; off: the automatic ones go (yours stay)
      const before = snapshot();
      applyAutoDots(state.P, state.marks, settings.autoDots);
      // not an undo step of its own; the history is brought in line instead, so Undo never brings back dots the switch has turned off
      for (const m of [...state.undo, ...state.redo]) applyAutoDots(state.P, m, settings.autoDots);
      if (!sameMarks(before, state.marks)) { save(); refresh(); }
    }
  });
}
clearBtn.addEventListener('click', () => {
  if (!clearBtn.classList.contains('danger-btn--confirm')) { clearBtn.classList.add('danger-btn--confirm'); clearBtn.textContent = 'Are you sure?'; return; }
  try { Object.keys(localStorage).filter((k) => k.startsWith('yj_save_') || k === 'yj_solved' || k === 'yj_book_solved').forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
  disarmClear();
  histories.clear(); state.undo = []; state.redo = [];       // the history goes with the progress
  if (state.P) openPuzzle(state.idx);
  toast('Saved progress cleared.');
});
$('csv-btn').addEventListener('click', () => $('csv-file').click());
$('csv-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let text, puzzles;
  try {
    text = await f.text();
    puzzles = readCsvBook(text);
  } catch (err) {
    settingsModal.close();
    toast(`Could not load "${f.name}": ${err.message}`);
    return;
  }
  const kept = rememberFileBook(f.name, text);
  if (!kept) store.del('yj_file_book');                   // an older file must not come back in this one's place
  const id = `file:${f.name}`;
  state.books = state.books.filter((b) => b.id !== id);
  state.books.push({ id, name: f.name, puzzles });
  settingsModal.close();
  await openBook(id, 0);
  if (!kept) toast(`"${f.name}" is loaded, but this browser could not store it: choose it again after a reload.`);
});

document.addEventListener('keydown', (e) => {
  const act = keyAction(e, { gesture: !!board.gesture, modal: modalOpen() });
  if (!act) return;
  if (act === 'cancel') board.cancel();
  else if (act === 'close') closeOpenModal();
  else if (act === 'undo' || act === 'redo') { e.preventDefault(); (act === 'undo' ? undo : redo)(); }
  else step(act === 'prev' ? -1 : 1);
});

init();
