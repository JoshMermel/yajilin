// SVG board rendering and pointer gestures. Knows nothing about undo, saving or books: main.js owns those.
//
// Gestures (decoded geometrically, nothing depends on timing):
//   * a press and release in one cell      -> handlers.onTap(cell)
//   * a right-click on a cell              -> handlers.onRight(cell)
//   * a press that moves into other cells  -> handlers.onStep(fromCell, toCell, isFirstStep) for each step
// handlers.onStart() / handlers.onEnd() bracket every gesture, so a whole gesture is one undo step.
import { colName, hexStep, hexDistance, isHexPolygon, hexPolygonVoids, hexAxialCol } from './logic.js';
import { hexClueLayout, arrowPathData, octagonPoints } from './hexarrow.js';
import { makeColorKeeper, assignPathColors } from './pathcolors.js';
import { makeGrace } from './grace.js';
import { otherEnd, loopOrder } from './lineends.js';

const S = 44;     // cell size in SVG units
const PAD = 4;    // room for the frame
export const LABEL = 16; // extra room at the top and left for row/column numbers
const ARROWS = ['↑', '→', '↓', '←', '↗', '↘', '↙', '↖'];
// Hex boards: pointy-top hexagons that are S wide (flat side to flat side), every odd row shifted half a cell right (see logic.js).
const HR = S / Math.sqrt(3);          // the hexagon's circumradius
const HROW = 1.5 * HR;                // distance between the centres of two rows
const BAD_DELAY_MS = 300; // how long a newly red arrow or box waits, so a double tap can finish first (see js/grace.js)
const SVG_NS = 'http://www.w3.org/2000/svg';

/** The arrows whose line counts cell i (their indexes in P.clues). The inverse of P.rays, made once per puzzle and remembered. */
function pointersAt(P, i) {
  if (!P._pointers) {
    P._pointers = Array.from({ length: P.N }, () => []);
    P.clues.forEach((cl, k) => { if (cl.n >= 0 && !cl.region) for (const j of P.rays[k]) P._pointers[j].push(k); });
  }
  return P._pointers[i];
}

export class Board {
  constructor(el, handlers) {
    this.el = el;
    this.h = handlers;
    this.P = null;
    this.gesture = null;
    this.hoverCell = -1;
    this.pinned = -1;                                  // an arrow tapped or clicked: its line stays tinted (see pinArrow())
    this.opts = { colorLines: false, pathColors: null, pathAlike: null };
    this.grace = makeGrace(); this._badTimer = 0; this._graceNow = true;
    this._wave = null;                                 // active post-solve loop wave: { d, start, dur }
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', (e) => this.up(e));
    el.addEventListener('pointercancel', (e) => this.cancelPointer(e));
    el.addEventListener('lostpointercapture', (e) => { if (e.target === el && this.gesture && e.pointerId === this.gesture.pointerId) this.abandon(); });
    el.addEventListener('pointerleave', () => { if (!this.gesture) this.setHover(-1); });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  setPuzzle(P) { this.P = P; this._outerHex = P && isHexPolygon(P) ? hexPolygonVoids((P.rows - 1) >> 1) : null; this.pinned = -1; this.colors = null; this._wave = null; this.grace.reset(); clearTimeout(this._badTimer); this._graceNow = true; }   // the first render of a puzzle shows its red at once

  isOuterHex(i) { return !!(this._outerHex && this._outerHex.has(i)); }

  /** Trigger a one-shot highlight pulse that sweeps once around the completed loop (square or hex). */
  playSolveWave(startCell = -1) {
    const P = this.P;
    if (!P || !this.marks) return;
    const order = loopOrder(P, this.marks.edges, startCell);
    if (!order.length) { this._wave = null; return; }
    const pt = P.hex
      ? (i) => this.hexCenter((i / P.cols) | 0, i % P.cols).map((v) => +v.toFixed(1))
      : (i) => [PAD + (i % P.cols) * S + S / 2, PAD + ((i / P.cols) | 0) * S + S / 2];
    const d = 'M' + order.map((i) => pt(i).join(' ')).join('L') + 'Z';
    const dur = Math.min(1400, Math.max(550, order.length * 12));
    this._wave = { d, start: performance.now(), dur };
    this.render(this.marks, this.info, this.hint);
  }

  clearSolveWave() { this._wave = null; }

  _waveMarkup() {
    if (!this._wave) return '';
    const elapsed = performance.now() - this._wave.start;
    if (elapsed >= this._wave.dur) { this._wave = null; return ''; }
    return `<path class="solve-wave" pathLength="1" stroke-width="${S * 0.19}" style="animation-duration:${this._wave.dur}ms;animation-delay:${-Math.round(elapsed)}ms" d="${this._wave.d}"/>`;
  }

  /**
   * Display options: { colorLines: color each separate path differently, pathColors: the colors to use for that (a list of '#rrggbb', see
   * js/palettes.js), pathAlike: how much those colors look alike (alikeMatrix in js/palettes.js; used to give a new line a color that
   * stands out from its neighbors) }.
   */
  setOptions(opts) {
    // a palette of another size: the colors lines were given are indexes into the old one, so every line gets a fresh one
    if (opts.pathColors && this.opts.pathColors && opts.pathColors.length !== this.opts.pathColors.length) this.colors = null;
    Object.assign(this.opts, opts);
    if (this.marks) this.render(this.marks, this.info, this.hint);
  }

  get offset() { return LABEL; }

  /** Number of loop segments at each cell, and the color index of the path each segment belongs to. */
  analyseLines(marks) {
    const P = this.P;
    const deg = new Uint8Array(P.N);
    const parent = new Int32Array(P.N);
    for (let i = 0; i < P.N; i++) parent[i] = i;
    const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
    for (let x = 0; x < P.numEdges; x++) {
      if (!marks.edges[x]) continue;
      const a = P.edgeA[x], b = P.edgeB[x];
      deg[a]++; deg[b]++;
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); // the root is the path's lowest cell
    }
    // colors stay with their lines: see pathcolors.js (a new line never recolors the others; a joined line keeps the older color)
    if (!this.opts.colorLines) return { deg, colorOf: new Map(), find };
    if (!this.colors || this.colors.birth.length !== P.numEdges) this.colors = makeColorKeeper(P.numEdges);
    const alike = this.opts.pathAlike;
    const near = alike ? { cols: P.cols, alike: (i, j) => alike[i][j], ...(P.hex ? { ends: (x) => [P.edgeA[x], P.edgeB[x]], dist: hexDistance } : {}) } : null;
    const colorOf = assignPathColors(this.colors, marks.edges, (x) => find(P.edgeA[x]), (this.opts.pathColors || [0]).length, near);
    return { deg, colorOf, find };
  }

  /**
   * marks = { cells: Uint8Array (0 blank, 1 shaded, 2 dot), edges: Uint8Array (1 = loop segment) }
   * info  = { clueState: array of 'ok'|'bad'|'' per clue, badShaded: Set of cell indexes }
   * hint  = optional overlay (ghost marks, nothing is changed):
   *   { roles: { clue, range, focus, problem, path: [cells] }, undecided: [cells], shaded: [cells], loop: [cells],
   *     imagined: { shaded: [cells], loop: [cells] } (what an imagined move forces), segOn: [edges], segOff: [edges], chain: [edges: the lines an imagined box would force], wrongCells: [cells], wrongEdges: [edges] }
   */
  render(marks, info, hint = null) {
    const P = this.P;
    if (!P) { this.el.innerHTML = ''; return; }
    this.marks = marks; this.info = info; this.hint = hint;
    // Red is the only thing that scolds, and a state that is bad right now may just be the first tap of a double tap, so newly bad arrows
    // and boxes wait BAD_DELAY_MS before they show (any change that clears them cancels it; clearing red is immediate).
    const wanted = new Set();
    info.clueState.forEach((st, k) => { if (st === 'bad') wanted.add(`c${k}`); });
    for (const i of info.badShaded) wanted.add(`s${i}`);
    const { show, waiting, fresh } = this.grace.update(wanted, this._graceNow);
    this._graceNow = false;
    if (!waiting.size) clearTimeout(this._badTimer);
    else if (fresh) {
      clearTimeout(this._badTimer);
      this._badTimer = setTimeout(() => { this.grace.commit(); if (this.marks) this.render(this.marks, this.info, this.hint); }, BAD_DELAY_MS);
    }
    if (P.hex) { this.el.innerHTML = this.hexMarkup(marks, info, show, hint); return; }
    const OFF = this.offset;
    const W = P.cols * S + 2 * PAD + OFF, H = P.rows * S + 2 * PAD + OFF;
    const cx = (c) => PAD + c * S + S / 2, cy = (r) => PAD + r * S + S / 2;
    const cellX = (i) => PAD + (i % P.cols) * S, cellY = (i) => PAD + ((i / P.cols) | 0) * S;
    const { deg, colorOf, find } = this.analyseLines(marks);
    // One rect behind everything instead of one per blank cell: the same picture from a third of the markup (a 20x36 board had 617 of them),
    // and the browser's parse-and-layout of every redraw takes about 40% less.
    let g = `<rect class="cell-bg" x="${PAD}" y="${PAD}" width="${P.cols * S}" height="${P.rows * S}"/>`;
    for (let r = 0; r < P.rows; r++) {
      for (let c = 0; c < P.cols; c++) {
        const i = r * P.cols + c;
        const x = PAD + c * S, y = PAD + r * S;
        const k = P.clueAt[i];
        if (k >= 0 && P.clues[k].n < 0) {
          // a void cell: nothing goes here. Drawn like a clue cell (same gray, no number), not like the player's boxes: it is a given, part of the
          // board's wall. The thick outline round the walls is drawn after the grid lines below.
          g += `<rect class="void-bg" x="${x}" y="${y}" width="${S}" height="${S}"/>`;
        } else if (k >= 0) {
          const cl = P.clues[k];
          g += `<rect class="clue-bg ${info.clueState[k] === 'bad' ? (show.has(`c${k}`) ? 'bad' : '') : info.clueState[k] || ''}" x="${x}" y="${y}" width="${S}" height="${S}"/>`;
          if (cl.koburin) {
            const mx = x + S / 2, my = y + S / 2;
            if (cl.koburin === 'minesweeper') g += `<polygon class="clue-oct" points="${octagonPoints(mx, my, S * 0.38)}"/>`;
            g += `<text class="clue-text" x="${mx}" y="${my + 0.5}" font-size="${S * (cl.koburin === 'minesweeper' ? 0.46 : 0.52)}">${cl.n}</text>`;
          } else {
            const horiz = cl.d === 1 || cl.d === 3;
            // number and arrow side by side along the arrow's axis keeps the glyph readable in every direction
            g += `<text class="clue-text" x="${x + S / 2 - (horiz ? 0 : 7)}" y="${y + S / 2 + (horiz ? -8 : 1)}" font-size="${S * 0.46}">${cl.n}</text>`;
            g += `<text class="clue-text" x="${x + S / 2 + (horiz ? 0 : 11)}" y="${y + S / 2 + (horiz ? 12 : 1)}" font-size="${S * 0.42}">${ARROWS[cl.d]}</text>`;
          }
        }                                                    // (a blank cell has no rect of its own: see the one behind the grid below)
      }
    }
    // hint tints, under the grid lines
    if (hint) {
      const rect = (i, cls) => `<rect class="${cls}" x="${cellX(i)}" y="${cellY(i)}" width="${S}" height="${S}"/>`;
      for (const i of hint.undecided || []) g += rect(i, 'hint-undecided');
      const roles = hint.roles || {};
      for (const role of ['range', 'clue', 'path', 'problem', 'focus']) for (const i of roles[role] || []) g += rect(i, `hint-${role}`);
    }
    // hovering an arrow (or tapping or clicking it, which keeps it) tints every cell it counts in: the open ones (no box, dot or line yet) strongest,
    // since that is where its boxes can still go
    for (const at of new Set([this.gesture ? -1 : this.hoverCell, this.pinned])) {
      const k = at >= 0 ? P.clueAt[at] : -1;
      if (k >= 0 && P.clues[k].n >= 0 && !P.clues[k].region) for (const i of P.rays[k]) g += `<rect class="hover-ray${marks.cells[i] === 0 && deg[i] === 0 ? '' : ' decided'}" x="${cellX(i)}" y="${cellY(i)}" width="${S}" height="${S}"/>`;
    }
    for (let r = 0; r <= P.rows; r++) g += `<line class="grid-line" x1="${PAD}" y1="${PAD + r * S}" x2="${PAD + P.cols * S}" y2="${PAD + r * S}"/>`;
    for (let c = 0; c <= P.cols; c++) g += `<line class="grid-line" x1="${PAD + c * S}" y1="${PAD}" x2="${PAD + c * S}" y2="${PAD + P.rows * S}"/>`;
    // the walls: a thick line on every edge between a gray cell (a void or a clue) and a cell that is part of the board, so gray cells side by side
    // (voids, arrows, or a frame of both) read as one shape, and an arrow looks the same whether or not it touches a void
    {
      const isGray = (i) => i >= 0 && P.clueAt[i] >= 0;
      let d = '';
      for (let i = 0; i < P.N; i++) {
        if (!isGray(i)) continue;
        const r = (i / P.cols) | 0, c = i % P.cols, x = PAD + c * S, y = PAD + r * S;
        // (P.nb leaves clue cells out, so the neighbours are found from the grid)
        const nbr = [r > 0 ? i - P.cols : -1, c < P.cols - 1 ? i + 1 : -1, r < P.rows - 1 ? i + P.cols : -1, c > 0 ? i - 1 : -1];      // up, right, down, left
        const sides = [[x, y, x + S, y], [x + S, y, x + S, y + S], [x, y + S, x + S, y + S], [x, y, x, y + S]];
        for (let q = 0; q < 4; q++) { const j = nbr[q]; if (j >= 0 && !isGray(j)) d += `M${sides[q][0]} ${sides[q][1]}L${sides[q][2]} ${sides[q][3]}`; }
      }
      if (d) g += `<path class="void-wall" d="${d}"/>`;
    }
    // regional puzzles: the regions' borders, heavier than the grid (one path for all of them)
    if (P.regional) {
      let d = '';
      for (let i = 0; i < P.N; i++) {
        const r = (i / P.cols) | 0, c = i % P.cols;
        if (c + 1 < P.cols && P.regionOf[i] !== P.regionOf[i + 1]) d += `M${PAD + (c + 1) * S} ${PAD + r * S}v${S}`;
        if (r + 1 < P.rows && P.regionOf[i] !== P.regionOf[i + P.cols]) d += `M${PAD + c * S} ${PAD + (r + 1) * S}h${S}`;
      }
      if (d) g += `<path class="region-line" d="${d}"/>`;
    }
    // a cell with three or four segments is an error
    for (let i = 0; i < P.N; i++) if (deg[i] > 2) g += `<rect class="over" x="${cellX(i) + 2}" y="${cellY(i) + 2}" width="${S - 4}" height="${S - 4}" rx="6"/>`;
    // shaded cells and dots
    const boxes = new Set(P.boxIdx);
    for (let i = 0; i < P.N; i++) {
      const r = (i / P.cols) | 0, c = i % P.cols;
      if (marks.cells[i] === 1) {
        g += `<rect class="shaded ${show.has(`s${i}`) ? 'bad' : ''}" x="${cellX(i) + 3}" y="${cellY(i) + 3}" width="${S - 6}" height="${S - 6}" rx="5"/>`;
        if (boxes.has(i)) g += `<rect class="given-ring" x="${cellX(i) + 9}" y="${cellY(i) + 9}" width="${S - 18}" height="${S - 18}" rx="3"/>`;
      } else if (marks.cells[i] === 2 && deg[i] === 0) {
        // a dot only says "on the loop, exits unknown": once a segment passes through, the line says it better
        g += `<circle class="dot${marks.auto && marks.auto[i] ? ' auto' : ''}" cx="${cx(c)}" cy="${cy(r)}" r="${S * 0.055}"/>`;
      }
    }
    // loop segments, centre to centre (each separate path its own color, if asked)
    for (let x = 0; x < P.numEdges; x++) {
      if (!marks.edges[x]) continue;
      const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
      const pc = this.opts.pathColors;
      const style = this.opts.colorLines && pc ? ` style="stroke:${pc[colorOf.get(find(a)) % pc.length]}"` : '';
      g += `<line class="seg"${style} stroke-width="${S * 0.13}" x1="${cx(a % P.cols)}" y1="${cy((a / P.cols) | 0)}" x2="${cx(b % P.cols)}" y2="${cy((b / P.cols) | 0)}"/>`;
    }
    g += this._waveMarkup();
    if (hint) {
      const seg = (x) => { const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1; return [cx(a % P.cols), cy((a / P.cols) | 0), cx(b % P.cols), cy((b / P.cols) | 0)]; };
      const roles = hint.roles || {};
      // outlines on top of the marks: the cell being decided
      for (const i of roles.focus || []) g += `<rect class="hint-focus-ring" x="${cellX(i) + 2}" y="${cellY(i) + 2}" width="${S - 4}" height="${S - 4}" rx="6"/>`;
      for (const i of hint.shaded || []) g += `<rect class="ghost-shade" x="${cellX(i) + 6}" y="${cellY(i) + 6}" width="${S - 12}" height="${S - 12}" rx="5"/>`;
      for (const i of hint.loop || []) g += `<circle class="ghost-dot" cx="${cx(i % P.cols)}" cy="${cy((i / P.cols) | 0)}" r="${S * 0.1}"/>`;
      // what an imagined move would force (a what-if, in the problem colour; the yellow ghosts above are the answer)
      for (const i of (hint.imagined && hint.imagined.shaded) || []) g += `<rect class="imag-shade" x="${cellX(i) + 6}" y="${cellY(i) + 6}" width="${S - 12}" height="${S - 12}" rx="5"/>`;
      for (const i of (hint.imagined && hint.imagined.loop) || []) g += `<circle class="imag-dot" cx="${cx(i % P.cols)}" cy="${cy((i / P.cols) | 0)}" r="${S * 0.1}"/>`;
      // ghost segments stop short of the cell centres, so a dot or box in the cell stays visible
      for (const x of hint.segOn || []) {
        const [x1, y1, x2, y2] = seg(x);
        const len = Math.hypot(x2 - x1, y2 - y1), k = (S * 0.3) / len;
        const gx1 = x1 + (x2 - x1) * k, gy1 = y1 + (y2 - y1) * k, gx2 = x2 - (x2 - x1) * k, gy2 = y2 - (y2 - y1) * k;
        g += `<line class="ghost-seg-halo" stroke-width="${S * 0.21}" x1="${gx1}" y1="${gy1}" x2="${gx2}" y2="${gy2}"/>`;
        g += `<line class="ghost-seg" stroke-width="${S * 0.14}" x1="${gx1}" y1="${gy1}" x2="${gx2}" y2="${gy2}"/>`;
      }
      // the lines an imagined move would force (Hint's lookahead steps): thin dotted orange under the ghost marks
      for (const x of hint.chain || []) { const [x1, y1, x2, y2] = seg(x); g += `<line class="chain-seg" stroke-width="${S * 0.09}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`; }
      // re-draw ONLY the existing player dots touched by the hint overlay so they stay visible through tints/chains without changing unrelated dots
      const touched = new Set();
      for (const r of ['range', 'clue', 'path', 'problem', 'focus']) for (const i of roles[r] || []) touched.add(i);
      for (const x of [...(hint.chain || []), ...(hint.segOn || []), ...(hint.segOff || [])]) {
        const a = x >> 1, b = (x & 1) ? a + P.cols : a + 1;
        touched.add(a); touched.add(b);
      }
      for (const i of touched) {
        if (marks.cells[i] === 2 && deg[i] === 0) {
          g += `<circle class="dot-hint${marks.auto && marks.auto[i] ? ' auto' : ''}" cx="${cx(i % P.cols)}" cy="${cy((i / P.cols) | 0)}" r="${S * 0.068}"/>`;
        }
      }
      for (const x of hint.segOff || []) {
        const [x1, y1, x2, y2] = seg(x), mx = (x1 + x2) / 2, my = (y1 + y2) / 2, d = S * 0.17;
        const path = `M${mx - d} ${my - d} L${mx + d} ${my + d} M${mx - d} ${my + d} L${mx + d} ${my - d}`;
        g += `<path class="ghost-x-halo" d="${path}"/><path class="ghost-x" d="${path}"/>`;
      }
      for (const i of hint.wrongCells || []) g += `<rect class="wrong" x="${cellX(i) + 2}" y="${cellY(i) + 2}" width="${S - 4}" height="${S - 4}" rx="6"/>`;
      for (const x of hint.wrongEdges || []) { const [x1, y1, x2, y2] = seg(x); g += `<line class="wrong-seg" stroke-width="${S * 0.2}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`; }
    }
    // regional puzzles: each region's number sits in a corner of one of its cells (that cell is an ordinary cell: a box or a dot can go there too).
    // Drawn after the hint overlays, so a ghost box or a highlight on that cell never hides it.
    if (P.regional) {
      P.clues.forEach((cl, k) => {
        if (!cl.region) return;
        const i = cl.r * P.cols + cl.c, st = info.clueState[k];
        g += `<text class="region-num ${st === 'bad' ? (show.has(`c${k}`) ? 'bad' : '') : st || ''}" x="${cellX(i) + 5}" y="${cellY(i) + 16}" font-size="15">${cl.n}</text>`;
      });
    }
    const over = this.gesture ? -1 : this.hoverCell;
    if (over >= 0) {
      g += `<rect class="hover" x="${cellX(over)}" y="${cellY(over)}" width="${S}" height="${S}"/>`;
      // every arrow that counts this cell gets an outline, so on a big board it is easy to see what points at the cell under the cursor
      for (const k of pointersAt(P, over)) { const i = P.clues[k].r * P.cols + P.clues[k].c; g += `<rect class="hover-pointer" x="${cellX(i) + 1.5}" y="${cellY(i) + 1.5}" width="${S - 3}" height="${S - 3}" rx="3"/>`; }
    }
    // the pointer on the end of a line: ring both ends of it, to help follow it across the board (not on a line that branches, see otherEnd())
    if (over >= 0 && deg[over] === 1) {
      const far = otherEnd(P, marks.edges, over);
      if (far >= 0) for (const i of [over, far]) g += `<circle class="line-end-halo" cx="${cx(i % P.cols)}" cy="${cy((i / P.cols) | 0)}" r="${S * 0.19}"/><circle class="line-end" cx="${cx(i % P.cols)}" cy="${cy((i / P.cols) | 0)}" r="${S * 0.19}"/>`;
    }
    g += `<rect class="frame" x="${PAD}" y="${PAD}" width="${P.cols * S}" height="${P.rows * S}"/>`;
    // row and column labels; those of the cell under the cursor stand out
    const hc = over >= 0 ? over % P.cols : -1, hr = over >= 0 ? (over / P.cols) | 0 : -1;
    for (let c = 0; c < P.cols; c++) g += `<text class="axis-label${c === hc ? ' here' : ''}" x="${cx(c)}" y="${PAD - 6}">${colName(c)}</text>`;
    for (let r = 0; r < P.rows; r++) g += `<text class="axis-label side${r === hr ? ' here' : ''}" x="${PAD - 6}" y="${cy(r)}">${r + 1}</text>`;
    const defs = '<defs><pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" class="hatch-bg"/><line x1="0" y1="0" x2="0" y2="8" class="hatch-line" stroke-width="4"/></pattern>'
      + '<pattern id="void-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" class="void-hatch-bg"/><line x1="0" y1="0" x2="0" y2="7" class="void-hatch-line"/></pattern>'
      + '</defs>';
    this.el.innerHTML = `<svg xmlns="${SVG_NS}" viewBox="0 0 ${W} ${H}" role="img">${defs}<g transform="translate(${OFF} ${OFF})">${g}</g></svg>`;
  }

  /** The drawing's size in SVG units (labels included). */
  size() {
    const P = this.P, OFF = this.offset;
    return P.hex ? { W: P.cols * S + S / 2 + 2 * PAD + OFF, H: HROW * P.rows + HR / 2 + 2 * PAD + OFF } : { W: P.cols * S + 2 * PAD + OFF, H: P.rows * S + 2 * PAD + OFF };
  }

  /** Centre of a hex cell, in the board's own coordinates (before the label offset). */
  hexCenter(r, c) { return [PAD + S / 2 + c * S + (r & 1) * (S / 2), PAD + HR + r * HROW]; }

  /** The markup of a hex board: the same marks, colours and classes as the square board. The hint overlay is the part of the square one that js/hexhint.js uses. */
  hexMarkup(marks, info, show, hint = null) {
    const P = this.P, OFF = this.offset, { W, H } = this.size();
    const ctr = (i) => this.hexCenter((i / P.cols) | 0, i % P.cols);
    const verts = (i, k = 1) => {
      const [x, y] = ctr(i), w = (S / 2) * k, h = (HR / 2) * k, t = HR * k;
      return [[x, y - t], [x + w, y - h], [x + w, y + h], [x, y + t], [x - w, y + h], [x - w, y - h]];
    };
    const points = (i, k = 1) => verts(i, k).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const outline = (i) => 'M' + verts(i).map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L') + 'Z';
    const { deg, colorOf, find } = this.analyseLines(marks);
    const isOuter = (i) => this.isOuterHex(i);
    const isGray = (i) => P.clueAt[i] >= 0;
    const isVoid = (i) => P.clueAt[i] >= 0 && P.clues[P.clueAt[i]].n < 0;
    let g = '', bg = '';
    for (let i = 0; i < P.N; i++) if (!isOuter(i)) bg += outline(i);
    g += `<path class="cell-bg" d="${bg}"/>`;
    for (let k = 0; k < P.clues.length; k++) {
      const cl = P.clues[k], i = cl.r * P.cols + cl.c, [x, y] = ctr(i);
      if (cl.region) continue;                              // regional: the cell is ordinary; the number is drawn on top below
      if (cl.n < 0) { if (!isOuter(i)) g += `<polygon class="void-bg" points="${points(i)}"/>`; continue; }
      const st = info.clueState[k] === 'bad' ? (show.has(`c${k}`) ? 'bad' : '') : info.clueState[k] || '';
      g += `<polygon class="clue-bg ${st}" points="${points(i)}"/>`;
      if (cl.koburin) {
        g += `<text class="clue-text" x="${x.toFixed(1)}" y="${(y + 0.5).toFixed(1)}" font-size="${S * 0.50}">${cl.n}</text>`;
      } else {
        const lay = hexClueLayout(cl.d);                      // the arrow is drawn at its true angle (see js/hexarrow.js), the number beside it
        g += `<text class="clue-text" x="${(x + lay.num[0] * S).toFixed(1)}" y="${(y + lay.num[1] * S).toFixed(1)}" font-size="${S * 0.46}">${cl.n}</text>`;
        g += `<path class="clue-arrow" stroke-width="${S * 0.07}" d="${arrowPathData(x + lay.arrow[0] * S, y + lay.arrow[1] * S, lay.u[0], lay.u[1], lay.len * S, (v) => +v.toFixed(1))}"/>`;
      }
    }
    const roles = (hint && hint.roles) || {};
    if (hint) {
      for (const i of hint.undecided || []) g += `<polygon class="hint-undecided" points="${points(i)}"/>`;
      for (const i of roles.range || []) g += `<polygon class="hint-range" points="${points(i)}"/>`;
      for (const i of roles.clue || []) g += `<polygon class="hint-clue" points="${points(i)}"/>`;
      for (const i of roles.path || []) g += `<polygon class="hint-path" points="${points(i)}"/>`;
      for (const i of roles.problem || []) g += `<polygon class="hint-problem" points="${points(i)}"/>`;
      for (const i of roles.focus || []) g += `<polygon class="hint-focus" points="${points(i)}"/>`;
    }
    // an arrow that is hovered (or tapped, which keeps it) tints the cells it counts in
    for (const at of new Set([this.gesture ? -1 : this.hoverCell, this.pinned])) {
      const k = at >= 0 ? P.clueAt[at] : -1;
      if (k >= 0 && P.clues[k].n >= 0) for (const i of P.rays[k]) g += `<polygon class="hover-ray${marks.cells[i] === 0 && deg[i] === 0 ? '' : ' decided'}" points="${points(i)}"/>`;
    }
    g += `<path class="grid-line" fill="none" d="${bg}"/>`;
    // the walls: outer board frame, thick walls around gray cells (arrows and interior voids, matching square boards), and thick borders between regions
    let wall = '', voidWall = '', regWall = '';
    for (let i = 0; i < P.N; i++) {
      if (isOuter(i)) continue;
      const v = verts(i), r = (i / P.cols) | 0, c = i % P.cols;
      const sides = [[v[1], v[2]], [v[2], v[3]], [v[3], v[4]], [v[4], v[5]], [v[5], v[0]], [v[0], v[1]]];       // the side facing direction d
      for (let d = 0; d < 6; d++) {
        const [nr, nc] = hexStep(r, c, d);
        const out = nr < 0 || nc < 0 || nr >= P.rows || nc >= P.cols;
        const j = out ? -1 : nr * P.cols + nc;
        if (out || isOuter(j)) {
          const [a, b] = sides[d];
          wall += `M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}`;
        } else if (d < 3) {
          if (isGray(i) !== isGray(j)) {
            const [a, b] = sides[d];
            voidWall += `M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}`;
          } else if (P.regional && !isVoid(i) && !isVoid(j) && P.regionOf[i] !== P.regionOf[j]) {
            const [a, b] = sides[d];
            regWall += `M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}`;
          }
        }
      }
    }
    if (regWall) g += `<path class="region-line" stroke-linejoin="round" stroke-linecap="round" d="${regWall}"/>`;
    if (voidWall) g += `<path class="void-wall" stroke-linejoin="round" stroke-linecap="round" d="${voidWall}"/>`;
    g += `<path class="frame" stroke-linejoin="round" d="${wall}"/>`;
    for (let i = 0; i < P.N; i++) if (deg[i] > 2) g += `<polygon class="over" points="${points(i, 0.85)}"/>`;
    const boxes = new Set(P.boxIdx);
    for (let i = 0; i < P.N; i++) {
      const [x, y] = ctr(i);
      if (marks.cells[i] === 1) {
        g += `<polygon class="shaded ${show.has(`s${i}`) ? 'bad' : ''}" stroke-linejoin="round" points="${points(i, 0.72)}"/>`;
        if (boxes.has(i)) g += `<polygon class="given-ring" stroke-linejoin="round" points="${points(i, 0.44)}"/>`;
      } else if (marks.cells[i] === 2 && deg[i] === 0) g += `<circle class="dot${marks.auto && marks.auto[i] ? ' auto' : ''}" cx="${x}" cy="${y}" r="${S * 0.055}"/>`;
    }
    for (let x = 0; x < P.numEdges; x++) {
      if (!marks.edges[x]) continue;
      const a = P.edgeA[x], b = P.edgeB[x], [x1, y1] = ctr(a), [x2, y2] = ctr(b), pc = this.opts.pathColors;
      const style = this.opts.colorLines && pc ? ` style="stroke:${pc[colorOf.get(find(a)) % pc.length]}"` : '';
      g += `<line class="seg"${style} stroke-width="${S * 0.13}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
    }
    g += this._waveMarkup();
    if (hint) {
      const seg = (x) => { const [x1, y1] = ctr(P.edgeA[x]), [x2, y2] = ctr(P.edgeB[x]); return [x1, y1, x2, y2]; };
      for (const i of roles.focus || []) g += `<polygon class="hint-focus-ring" stroke-linejoin="round" points="${points(i, 0.94)}"/>`;
      for (const i of hint.shaded || []) g += `<polygon class="ghost-shade" stroke-linejoin="round" points="${points(i, 0.5)}"/>`;
      for (const i of hint.loop || []) { const [x, y] = ctr(i); g += `<circle class="ghost-dot" cx="${x}" cy="${y}" r="${S * 0.1}"/>`; }
      for (const i of (hint.imagined && hint.imagined.shaded) || []) g += `<polygon class="imag-shade" stroke-linejoin="round" points="${points(i, 0.5)}"/>`;
      for (const i of (hint.imagined && hint.imagined.loop) || []) { const [x, y] = ctr(i); g += `<circle class="imag-dot" cx="${x}" cy="${y}" r="${S * 0.1}"/>`; }
      for (const x of hint.chain || []) { const [x1, y1, x2, y2] = seg(x); g += `<line class="chain-seg" stroke-width="${S * 0.09}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`; }
      const touched = new Set();
      for (const r of ['range', 'clue', 'path', 'problem', 'focus']) for (const i of roles[r] || []) touched.add(i);
      for (const x of [...(hint.chain || []), ...(hint.segOn || []), ...(hint.segOff || [])]) {
        touched.add(P.edgeA[x]); touched.add(P.edgeB[x]);
      }
      for (const i of touched) {
        if (marks.cells[i] === 2 && deg[i] === 0) {
          const [x, y] = ctr(i);
          g += `<circle class="dot-hint${marks.auto && marks.auto[i] ? ' auto' : ''}" cx="${x}" cy="${y}" r="${S * 0.068}"/>`;
        }
      }
      for (const x of hint.segOn || []) {                                      // ghost segments stop short of the centres, so a dot or box in the cell stays visible
        const [x1, y1, x2, y2] = seg(x), k = (S * 0.3) / Math.hypot(x2 - x1, y2 - y1);
        const gx1 = x1 + (x2 - x1) * k, gy1 = y1 + (y2 - y1) * k, gx2 = x2 - (x2 - x1) * k, gy2 = y2 - (y2 - y1) * k;
        g += `<line class="ghost-seg-halo" stroke-width="${S * 0.21}" x1="${gx1}" y1="${gy1}" x2="${gx2}" y2="${gy2}"/>`;
        g += `<line class="ghost-seg" stroke-width="${S * 0.14}" x1="${gx1}" y1="${gy1}" x2="${gx2}" y2="${gy2}"/>`;
      }
      for (const i of hint.wrongCells || []) g += `<polygon class="wrong" stroke-linejoin="round" points="${points(i, 0.92)}"/>`;
      for (const x of hint.wrongEdges || []) { const [x1, y1, x2, y2] = seg(x); g += `<line class="wrong-seg" stroke-width="${S * 0.2}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`; }
    }
    if (P.regional) {
      P.clues.forEach((cl, k) => {
        if (!cl.region) return;
        const [x, y] = this.hexCenter(cl.r, cl.c), st = info.clueState[k];
        g += `<text class="region-num ${st === 'bad' ? (show.has(`c${k}`) ? 'bad' : '') : st || ''}" text-anchor="middle" x="${x.toFixed(1)}" y="${(y - HR * 0.34).toFixed(1)}" font-size="14">${cl.n}</text>`;
      });
    }
    const over = this.gesture ? -1 : this.hoverCell;
    if (over >= 0) {
      g += `<polygon class="hover" points="${points(over)}"/>`;
      for (const k of pointersAt(P, over)) g += `<polygon class="hover-pointer" stroke-linejoin="round" points="${points(P.clues[k].r * P.cols + P.clues[k].c, 0.92)}"/>`;
    }
    if (over >= 0 && deg[over] === 1) {
      const far = otherEnd(P, marks.edges, over);
      if (far >= 0) for (const i of [over, far]) { const [x, y] = ctr(i); g += `<circle class="line-end-halo" cx="${x}" cy="${y}" r="${S * 0.19}"/><circle class="line-end" cx="${x}" cy="${y}" r="${S * 0.19}"/>`; }
    }
    const hc = over >= 0 ? over % P.cols : -1, hr = over >= 0 ? (over / P.cols) | 0 : -1;
    if (this._outerHex) {
      // Regular hexagon: horizontal row numbers (1..2R+1) hug the left perimeter (NW + SW edges), and
      // SW-diagonal letters (A..2R+1) sit directly outside the NE face of each diagonal's starting hex (top + NE edges).
      const R = (P.rows - 1) >> 1;
      const hDiag = over >= 0 ? hexAxialCol(R, hr, hc) : -1;
      const neDx = (S / 2 + 10) * 0.5, neDy = -(S / 2 + 10) * (Math.sqrt(3) / 2);
      for (let r = 0; r < P.rows; r++) {
        let firstC = -1, lastC = -1;
        for (let c = 0; c < P.cols; c++) {
          if (isOuter(r * P.cols + c)) continue;
          if (firstC < 0) firstC = c;
          lastC = c;
        }
        if (firstC < 0) continue;
        const [lx, ly] = this.hexCenter(r, firstC);
        g += `<text class="axis-label side${r === hr ? ' here' : ''}" x="${(lx - S / 2 - 7).toFixed(1)}" y="${ly.toFixed(1)}">${r + 1}</text>`;
        if (r === 0) {
          for (let c = firstC; c <= lastC; c++) {
            const dIdx = hexAxialCol(R, 0, c);
            const [tx, ty] = this.hexCenter(0, c);
            g += `<text class="axis-label diag${dIdx === hDiag ? ' here' : ''}" x="${(tx + neDx).toFixed(1)}" y="${(ty + neDy).toFixed(1)}">${colName(dIdx)}</text>`;
          }
        } else if (r <= R) {
          const dIdx = hexAxialCol(R, r, lastC);
          const [rx, ry] = this.hexCenter(r, lastC);
          g += `<text class="axis-label diag${dIdx === hDiag ? ' here' : ''}" x="${(rx + neDx).toFixed(1)}" y="${(ry + neDy).toFixed(1)}">${colName(dIdx)}</text>`;
        }
      }
    } else {
      for (let c = 0; c < P.cols; c++) g += `<text class="axis-label${c === hc ? ' here' : ''}" x="${this.hexCenter(0, c)[0]}" y="${PAD - 6}">${colName(c)}</text>`;
      for (let r = 0; r < P.rows; r++) g += `<text class="axis-label side${r === hr ? ' here' : ''}" x="${PAD - 6}" y="${this.hexCenter(r, 0)[1]}">${r + 1}</text>`;
    }
    return `<svg xmlns="${SVG_NS}" viewBox="0 0 ${W} ${H}" role="img"><defs><pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" class="hatch-bg"/><line x1="0" y1="0" x2="0" y2="8" class="hatch-line" stroke-width="4"/></pattern><pattern id="void-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" class="void-hatch-bg"/><line x1="0" y1="0" x2="0" y2="7" class="void-hatch-line"/></pattern></defs><g transform="translate(${OFF} ${OFF})">${g}</g></svg>`;
  }

  // ---- pointer decoding

  /** The hex cell under a point in board coordinates (SVG units, label offset already removed), or -1. */
  hexCellAt(px, py) {
    const P = this.P;
    let best = -1, bestD = Infinity;
    const r0 = Math.round((py - PAD - HR) / HROW);
    for (let r = Math.max(0, r0 - 1); r <= Math.min(P.rows - 1, r0 + 1); r++) {
      const c = Math.min(P.cols - 1, Math.max(0, Math.round((px - PAD - S / 2 - (r & 1) * (S / 2)) / S)));
      const [x, y] = this.hexCenter(r, c), d = Math.hypot(px - x, py - y);
      if (d < bestD) { bestD = d; best = r * P.cols + c; }
    }
    return bestD <= HR && !this.isOuterHex(best) ? best : -1;                       // (the hexagon fits inside a circle of its circumradius)
  }

  /** Do two cells touch (a step of the loop from one to the other)? */
  adjacent(a, b) {
    const P = this.P;
    if (!P.hex) return Math.abs(((a / P.cols) | 0) - ((b / P.cols) | 0)) + Math.abs((a % P.cols) - (b % P.cols)) === 1;
    for (let d = 0; d < 6; d++) { const [r, c] = hexStep((a / P.cols) | 0, a % P.cols, d); if (r * P.cols + c === b && c >= 0 && c < P.cols) return true; }
    return false;
  }

  cellAtPoint(clientX, clientY, rect = null) {
    if (!this.P) return -1;
    if (!rect) {
      const svg = this.el.querySelector('svg');
      if (!svg) return -1;
      rect = svg.getBoundingClientRect();
    }
    if (!rect.width || !rect.height) return -1;
    const OFF = this.offset;
    if (this.P.hex) {
      const { W, H } = this.size();
      return this.hexCellAt(((clientX - rect.left) / rect.width) * W - OFF, ((clientY - rect.top) / rect.height) * H - OFF);
    }
    const px = ((clientX - rect.left) / rect.width) * (this.P.cols * S + 2 * PAD + OFF) - PAD - OFF;
    const py = ((clientY - rect.top) / rect.height) * (this.P.rows * S + 2 * PAD + OFF) - PAD - OFF;
    const c = Math.floor(px / S), r = Math.floor(py / S);
    if (r < 0 || c < 0 || r >= this.P.rows || c >= this.P.cols) return -1;
    return r * this.P.cols + c;
  }

  // A gesture belongs to the one pointer that started it: another finger's moves, release and cancel are ignored.
  down(e) {
    const gs = this.gesture;
    if (gs) {
      // the same pointer again, or a new first finger (or mouse, or pen) of the same kind: the old one went away without telling us
      if (e.pointerId === gs.pointerId || (e.isPrimary && e.pointerType === gs.pointerType)) this.abandon();
      else {
        // a second pointer: before the first has moved, neither draws (it may be the start of a pinch); after, it is ignored, so a resting palm
        // does not throw away a long line
        if (!gs.moved) this.cancel();
        return;
      }
    }
    const cell = this.cellAtPoint(e.clientX, e.clientY);
    if (e.button === 2) { // right-click: a box, straight away
      if (cell >= 0 && this.h.onRight) { this.h.onStart(); this.h.onRight(cell); this.h.onEnd(false); }
      return;
    }
    if (e.button !== undefined && e.button > 0) return;
    if (cell < 0) return;
    this.el.setPointerCapture?.(e.pointerId);
    this.gesture = { pointerId: e.pointerId, pointerType: e.pointerType, start: cell, last: cell, moved: false, steps: 0, x: e.clientX, y: e.clientY, mouse: e.pointerType === 'mouse' };
    this.h.onStart();
  }

  move(e) {
    const gs = this.gesture;
    if (!gs) { if (e.pointerType !== 'touch') this.setHover(this.cellAtPoint(e.clientX, e.clientY)); return; }   // a finger does not hover
    if (e.pointerId !== gs.pointerId) return;
    const svg = this.el.querySelector('svg');
    if (!svg || !this.P) return;
    const rect = svg.getBoundingClientRect();
    const cellPx = rect.width && this.P.cols ? (rect.width * S) / this.size().W : 0;
    if (!cellPx) return;
    // Sample along the pointer's path so a fast drag cannot skip a cell.
    const n = Math.max(1, Math.ceil(Math.hypot(e.clientX - gs.x, e.clientY - gs.y) / (cellPx / 4)));
    let stepped = false;
    for (let t = 1; t <= n; t++) {
      const cell = this.cellAtPoint(gs.x + ((e.clientX - gs.x) * t) / n, gs.y + ((e.clientY - gs.y) * t) / n, rect);
      if (cell < 0 || cell === gs.last) continue;
      if (this.adjacent(gs.last, cell)) { gs.moved = true; stepped = true; this.h.onStep(gs.last, cell, gs.steps++ === 0); }
      gs.last = cell;
    }
    if (stepped) this.h.onMoved?.();
    gs.x = e.clientX; gs.y = e.clientY;
  }

  /**
   * Tapping (or clicking) an arrow tints its line and keeps it tinted (tap it again to clear it, tap another arrow to move it).
   * It stays while you mark cells in that line, which is the use of it, and goes when you tap a cell outside the line. Touch has no hover,
   * so this is all it has; a mouse also tints the line under the pointer, and the click keeps it once the pointer moves on.
   */
  pinArrow(gs) {
    if (!this.P) return;
    const k = this.P.clueAt[gs.start], P = this.P;
    const isArrow = k >= 0 && P.clues[k].n >= 0 && !P.clues[k].region;
    const was = this.pinned;
    if (isArrow) this.pinned = gs.start === was ? -1 : gs.start;
    else if (was >= 0 && !P.rays[P.clueAt[was]].includes(gs.start)) this.pinned = -1;
    if (this.pinned !== was && this.marks) this.render(this.marks, this.info, this.hint);
  }

  /** On-screen size of one cell in CSS pixels. */
  cellPixels() {
    const svg = this.el.querySelector('svg');
    if (!svg || !this.P) return S;
    return (svg.getBoundingClientRect().width / this.size().W) * S;
  }

  up(e) {
    const gs = this.gesture;
    if (!gs || e.pointerId !== gs.pointerId) return;
    this.gesture = null;
    if (!gs.moved) { this.pinArrow(gs); this.h.onTap(gs.start); }
    this.h.onEnd(false);
  }

  cancel() {
    if (!this.gesture) return;
    this.gesture = null;
    this.h.onEnd(true);
  }

  // The browser takes a pointer away when a second finger starts to zoom the page, which a resting palm can set off in the middle of a stroke.
  cancelPointer(e) { if (this.gesture && e.pointerId === this.gesture.pointerId) this.abandon(); }

  /** End a gesture whose pointer was cancelled or lost without a release: lines already drawn stay (Undo takes them back); an unfinished tap does nothing. */
  abandon() {
    if (!this.gesture) return;
    if (!this.gesture.moved) { this.cancel(); return; }
    this.gesture = null;
    this.h.onEnd(false);
  }

  setHover(cell) {
    if (cell === this.hoverCell) return;
    this.hoverCell = cell;
    if (this.marks) this.render(this.marks, this.info, this.hint);
  }
}
