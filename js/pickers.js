// The two ways to choose what to play: the book picker, and Browse (the puzzles of the current book).
import { puzzleHash, isHexPolygon } from './logic.js';
import { $ } from './dom.js';
import { toast } from './toast.js';
import { setupModal } from './modals.js';
import { tileMove } from './keys.js';

// --- Book picker: a button showing the current book opens a modal to choose one from, with what each holds and how many of its puzzles are
// solved (the same idea as polyomino-panel's and Star Battle's). Books and groups come from data/manifest.json.
/** The button that opens the picker names the book on screen. */
export function syncBookButton(state) {
  const btn = $('book-btn');
  btn.textContent = '';
  const name = document.createElement('span');
  name.className = 'book-btn-name';
  const entry = state.books.find((b) => state.book && b.id === state.book.id);
  name.textContent = entry ? entry.label || entry.name : 'Choose a book';
  btn.append(name);
}

export function setupPickers({ state, openBook, openPuzzle, fetchBook, dropPendingBook, solvedSet, bookSolved, hasSave }) {
  // --- Puzzle selector (Browse): a grid of tiles for the current book that augments the prev/next arrows and the number box
  // (the same idea as polyomino-panel's Browse). A tile is solved, in progress (the saved game is not pristine) or not started.
  function renderBrowse() {
    const book = state.book;
    if (!book) return;
    const solved = solvedSet();
    const isDone = (P) => solved.has(puzzleHash(P));
    const grid = $('browse-grid');
    grid.textContent = '';
    const doneCount = book.puzzles.filter(isDone).length;
    $('browse-summary').textContent = `${book.name}: ${doneCount} of ${book.puzzles.length} solved`;
    // Headings only where they help: tiers if the book runs through them in order, otherwise board sizes if it runs through those in order.
    const TIER_ORDER = ['Beginner', 'Medium', 'Hard', 'Expert', 'Unsolved'];
    const inOrder = (vals) => new Set(vals).size > 1 && vals.every((v, i) => i === 0 || v >= vals[i - 1]);
    const byTier = book.puzzles.every((P) => P.tier) && inOrder(book.puzzles.map((P) => TIER_ORDER.indexOf(P.tier)));
    const bySize = !byTier && inOrder(book.puzzles.map((P) => P.rows * P.cols));
    const dimOf = (P) => (isHexPolygon(P) ? `Side ${(P.rows + 1) >> 1}` : `${P.cols}×${P.rows}`);
    const section = (P) => (byTier ? P.tier : bySize ? dimOf(P) : null);
    let current = null;
    const heads = [], tiles = [];                          // (where the jump buttons scroll to)
    book.puzzles.forEach((P, i) => {
      const sec = section(P);
      if (sec && sec !== current) {
        current = sec;
        const head = document.createElement('div');
        head.className = 'browse-section-header';
        head.innerHTML = '<span class="browse-section-name"></span>';
        head.firstChild.textContent = sec;
        grid.append(head);
        heads.push({ label: sec, el: head, tile: i });
      }
      const done = isDone(P), started = !done && hasSave(P);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'browse-tile' + (done ? ' bt-solved' : started ? ' bt-in-progress' : '') + (i === state.idx ? ' bt-current' : '');
      b.textContent = i + 1;
      b.tabIndex = i === state.idx ? 0 : -1;                // the grid is one Tab stop; the arrow keys move inside it (see below)
      const what = `${P.name} · ${dimOf(P)}${P.tier ? ' · ' + P.tier : ''}`;
      b.title = what;
      b.setAttribute('aria-label', `Puzzle ${i + 1}, ${what}${done ? ' (solved)' : started ? ' (in progress)' : ''}`);
      b.addEventListener('click', () => { browseModal.close(); openPuzzle(i); });
      grid.append(b);
      tiles.push(b);
    });
    // Jump buttons (as in the loops project): one per section of a long book (Beginner, Medium, Hard, Expert), or per hundred puzzles of a
    // long book without sections. Each scrolls the grid to its place.
    const jumps = heads.length > 1 && book.puzzles.length > 60 ? heads
      : book.puzzles.length > 100 && !heads.length ? Array.from({ length: Math.ceil(book.puzzles.length / 100) }, (_, k) => ({ label: `${100 * k + 1}–${Math.min(book.puzzles.length, 100 * k + 100)}`, el: tiles[100 * k], tile: 100 * k }))
        : [];
    const bar = $('browse-jumps');
    bar.textContent = '';
    bar.hidden = jumps.length < 2;
    for (const j of jumps) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'browse-jump-pill';
      pill.textContent = j.label;
      pill.addEventListener('click', () => { j.el.scrollIntoView({ behavior: 'smooth', block: 'start' }); focusTile(tiles, j.tile, false); });
      bar.append(pill);
    }
    // the modal is shown right after this runs: then the current tile is scrolled to and takes the focus, so the arrow keys start from it
    requestAnimationFrame(() => focusTile(tiles, state.idx));
  }

  /** Make tile `i` the grid's one Tab stop and focus it (scrolling it into view unless the caller scrolls). */
  function focusTile(tiles, i, scroll = true) {
    if (!tiles[i]) return;
    for (const t of tiles) if (t.tabIndex === 0) t.tabIndex = -1;
    tiles[i].tabIndex = 0;
    tiles[i].focus({ preventScroll: true });
    if (scroll) tiles[i].scrollIntoView({ block: 'nearest' });
  }
  // Arrow keys, Home and End move between the tiles; Enter or Space opens the focused one (they are buttons)
  $('browse-grid').addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const tiles = [...$('browse-grid').querySelectorAll('.browse-tile')];
    const from = tiles.indexOf(document.activeElement);
    const to = tileMove(tiles.map((t) => { const r = t.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }), from, e.key);
    if (to < 0) return;
    e.preventDefault();                                      // (the grid would scroll as well)
    focusTile(tiles, to);
  });

  // The picker is two or three screens deep, like the Star Battle one: cards for the manifest's groups; a group with books in more than one
  // sub-category ("sub" on the book, described by the group's "subs") shows a card per sub-category; and the last screen lists the books. A
  // group or sub-category with a single book opens it straight away. Books and groups come from data/manifest.json:
  //   groups: [{ name, icon, blurb, subs: { "Sub name": { icon, blurb } } }]    books: [{ ..., group, sub }]
  function renderBookPicker(view = {}) {
    const body = $('bp-body');
    body.textContent = '';
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
    // the manifest's groups in order, then any group a book names that the manifest does not list (a file loaded from disk, say)
    const groups = [...state.groups];
    const listed = state.books.filter((b) => !b.hidden);      // a hidden book (the armory of docs/how_to_solve.md) opens from a link, not from here
    for (const b of listed) { const g = b.group || 'Your files'; if (!groups.some((x) => x.name === g)) groups.push({ name: g, icon: '📂' }); }
    const booksOf = (g) => listed.filter((b) => (b.group || 'Your files') === g.name);
    const isCurrent = (b) => !!state.book && b.id === state.book.id;
    const countText = (b) => {
      const total = b.count ?? (b.puzzles ? b.puzzles.length : null), done = bookSolved()[b.id] || 0;
      return { text: total === null ? '' : done ? `${done} / ${total} solved` : `${total} puzzles`, done: total !== null && done > 0 && done === total };
    };
    const pick = (b) => { bookModal.close(); if (isCurrent(b)) dropPendingBook(); else openBook(b.id, 0); };     // picking the book on screen drops one still loading
    const show = (v) => renderBookPicker(v);

    // a card for a group or sub-category: icon, name, blurb and a line saying what is inside
    const card = (icon, name, blurb, meta, current, onClick) => {
      const node = el('button', 'bp-card' + (current ? ' bp-current' : ''));
      node.type = 'button';
      if (current) node.setAttribute('aria-current', 'true');
      node.append(el('span', 'bp-card-icon', icon || '📖'), el('span', 'bp-card-name', name));
      if (blurb) node.append(el('span', 'bp-card-blurb', blurb));
      if (meta) node.append(el('span', 'bp-card-meta', meta));
      node.addEventListener('click', onClick);
      return node;
    };
    const header = (title, blurb, backLabel, onBack) => {
      if (onBack) { const back = el('button', 'bp-back', backLabel); back.type = 'button'; back.addEventListener('click', onBack); body.append(back); }
      body.append(el('h3', 'bp-title', title));
      if (blurb) body.append(el('p', 'bp-blurb', blurb));
    };
    const bookList = (books) => {
      const list = el('div', 'bp-list');
      for (const b of books) {
        const node = el('button', 'bp-book' + (isCurrent(b) ? ' bp-current' : ''));
        node.type = 'button';
        if (isCurrent(b)) node.setAttribute('aria-current', 'true');
        const text = el('span', 'bp-book-text');
        text.append(el('span', 'bp-book-title', b.label || b.name));
        if (b.blurb) text.append(el('span', 'bp-book-blurb', b.blurb));
        const c = countText(b), count = el('span', 'bp-count', c.text);
        count.classList.toggle('bp-count-done', c.done);
        node.append(text, count);
        node.addEventListener('click', () => pick(b));
        list.append(node);
        // a book of unknown size (no manifest count: a file loaded from disk) is fetched to be counted; the others show their manifest count
        // and the solved count remembered for them (see recordBookSolved), so opening the picker never loads a thousand-puzzle file
        if (b.count === undefined && !b.puzzles) {
          const solved = solvedSet();
          fetchBook(b).then((raw) => {
            const n = raw.filter((p) => solved.has(puzzleHash(p))).length;
            count.textContent = n ? `${n} / ${raw.length} solved` : `${raw.length} puzzles`;
          }).catch(() => { /* the count stays as it was */ });
        }
      }
      body.append(list);
      requestAnimationFrame(() => body.querySelector('.bp-current')?.scrollIntoView({ block: 'center' }));
    };
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    const group = view.group && groups.find((g) => g.name === view.group);
    if (!group) {                                                        // screen 1: the groups
      const grid = el('div', 'bp-cards');
      for (const g of groups) {
        const books = booksOf(g);
        if (!books.length) continue;
        const only = books.length === 1 ? books[0] : null;               // a lone book opens straight away
        grid.append(card(g.icon, g.name, g.blurb || (only && only.blurb), only ? countText(only).text : plural(books.length, 'book'),
          books.some(isCurrent), () => (only ? pick(only) : show({ group: g.name }))));
      }
      body.append(grid);
      return;
    }
    const books = booksOf(group);
    const subs = [...new Set(books.map((b) => b.sub).filter(Boolean))];
    const hasOther = subs.length > 0 && books.some((b) => !b.sub);
    if (subs.length < 2 && !(subs.length && hasOther)) {                 // screen 2 is the book list
      header(group.name, group.blurb, '← All books', () => show({}));
      bookList(books);
      return;
    }
    const subName = view.sub === null ? 'Other' : view.sub;
    if (view.sub !== undefined && (view.sub === null ? hasOther : subs.includes(view.sub))) {      // screen 3: one sub-category's books
      header(`${group.name} · ${subName}`, group.subs?.[view.sub]?.blurb, `← ${group.name}`, () => show({ group: group.name }));
      bookList(books.filter((b) => (view.sub === null ? !b.sub : b.sub === view.sub)));
      return;
    }
    header(group.name, group.blurb, '← All books', () => show({}));      // screen 2: the group's sub-categories
    const grid = el('div', 'bp-cards');
    for (const s of hasOther ? [...subs, null] : subs) {
      const inSub = books.filter((b) => (s === null ? !b.sub : b.sub === s));
      const info = (s !== null && group.subs?.[s]) || {};
      const only = inSub.length === 1 ? inSub[0] : null;
      grid.append(card(info.icon || group.icon, s === null ? 'Other' : s, info.blurb || (only && only.blurb), only ? countText(only).text : plural(inSub.length, 'book'),
        inSub.some(isCurrent), () => (only ? pick(only) : show({ group: group.name, sub: s }))));
    }
    body.append(grid);
  }
  const bookModal = setupModal('book-modal', 'book-btn', renderBookPicker);
  const browseModal = setupModal('browse-modal', 'browse-btn', renderBrowse);
  $('browse-jump-btn').addEventListener('click', () => {
    const solved = solvedSet();
    const next = state.book && state.book.puzzles.findIndex((P) => !solved.has(puzzleHash(P)));
    browseModal.close();
    if (next >= 0) openPuzzle(next); else toast('You have solved every puzzle in this book!');
  });
}
