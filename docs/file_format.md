# Puzzle CSV format

The books in `data/` and the files the app can load (Settings → Load puzzles from a file) use this format. `data/manifest.json` lists the
books the app shows (id, name, label, group, sub, blurb, count, file) and the groups (name, icon, blurb, subs); a book with
`"hidden": true` is left out of the picker and opens from a link (`index.html?book=<id>`).

```
name,rows,cols,clues,solution,rules,tier,score,boxes,regions,grid
```

- `clues`: items joined by `;`, each `row:col:dir:n` with `dir` one of `U R D L` or, for **diagonal arrows** (experiment, branch `experiment/diagonal`), `E C Z Q` = up-right, down-right, down-left, up-left, the keyboard's diagonal keys (0-based row and column). A diagonal arrow counts the shaded cells on its diagonal to the edge; directions 4 to 7 in the code; `turnDir`/`oppositeDir`/`isDiagonal` in logic.js. A **void** cell is written
  `row:col:V:-1` (a clue with no arrow and no number): nothing goes there. It is not shaded and not on the loop, arrows skip over it when they
  count (as they skip clue cells), and a shaded cell may touch it. Everything (solver, rules, hints, GUI, print, generator) supports voids;
  the rest of the code simply treats them as clues with `n < 0`, which have no line and no count.
- **Inequality clues** (experiment, branch `experiment/inequality`): an arrow's number may carry an operator, written in front of it, `row:col:dir:>=2` (at least 2
  boxes in that direction), `<=2` (at most 2) or `!=2` (anything but 2); a plain `2` is exactly 2. A clue object has `op` (absent for exact), and `compile` turns each
  clue into what it allows: `P.lo[k]`, `P.hi[k]` (the count lies in lo..hi) and `P.ne[k]` (the count is not this; -1 if nothing excluded), `P.exact[k]`, `P.inequality`.
  The solver, checker, `clueStates` (green/red), rating rules and imagine chains use those, so they are sound for every operator (a random cross-check against the
  brute-force reference and a soundness test of every rule are in `tests/inequality.test.mjs`). Rules that reason about exactly n boxes (pairs of arrows on one line, placements
  of exactly n boxes in the dead-end search) skip inequality clues; `clueDone`, `clueFull`, `clueTight`, `cluePlacements`, the starve rules and the imagine rules use the bounds,
  and a new Beginner rule `clueNot` handles a "not n" clue with one open cell left. Shown as a small sign in front of the number (board, print, hint text). Square boards only
  so far (the hex hints still assume exact counts).
- **Regional puzzles**: no arrows and no clue cells. A tenth CSV column, `regions`, gives each cell's
  region id (ids joined by `.`, row-major), and a region's number is written `row:col:G:n` (the number sits in that cell and counts the
  cell's whole region; a region may have no number). `compile` turns a region clue into an ordinary clue whose line is the region
  (`P.regional`, `P.regionOf`, `P.regionCells`, `P.labelAt`), so the exhaustive solver and most rules work unchanged; `regionDeduce`
  (rating.js) is the placement rule for a two-dimensional line.
- **Hex puzzles**: an eleventh CSV column, `grid`, says `hex` (the tenth, `regions`, is then empty). The board is pointy-top hexagons stored as `rows`
  x `cols` with every odd row shifted half a cell right, so it is a rectangle with a zigzag edge. A cell has six neighbours, and an arrow points in one of
  six directions written `A B C D E F` = east, south-east, south-west, west, north-west, north-east (clockwise from east); it counts the
  boxes along the straight line that way to the edge. Everything else is the same rule: boxes never touch (here: none of the six neighbours),
  one loop through every other cell. `compile` (js/logic.js) takes `p.grid === 'hex'` and builds the topology (`P.K` = 6 neighbours, `P.edgeA/edgeB` = the two cells
  of every edge, edge `3i + 0/1/2` = cell i's east / south-east / south-west edge), and the solver, checker, clue colouring and board work on it. In a hex
  `solution` string a loop cell's exits are one of 64 symbols (bit d = direction d), not a hex digit. Not yet for hex: the human-style rules and
  rating (rating.js is square-only) and turning the board. Hint works (js/hexhint.js): the marks propagation forces, or else one cell where imagining a box
  (or a dot, or a missing segment) makes the position impossible; following the hints from an empty board always solves a hex puzzle. An imagine step tells the story of the contradiction (js/hexwhy.js redoes the
  propagation one fact at a time, remembers what each fact came from, and keeps only the chain the contradiction needs: "Imagine a box at D3: E3 and D2 would
  be dots...; then the arrow at D1 could only get its 2 boxes by using E4 and F6...; and then F5 would be on the loop with only one way out. So D3 is a dot."),
  with the arrow, the cells it counts and the trouble spots marked on the board; the tests check it never claims a contradiction propagation does not find. A hex board's symmetries (`hexSymmetries`: a vertical flip when the rows are odd, a half
  turn when they are even; never a horizontal mirror) are folded into `symmetryKey`, and printing draws hexagons (`hexBoardSvg` in js/print.js).

- `solution`: one char per cell, row-major: `#` clue cell, `x` shaded, otherwise a hex digit of the loop cell's exits
  (U=1, R=2, D=4, L=8; so `6` is a corner joining right and down, `a` a horizontal straight, `5` a vertical one).
- `rules`, `tier`, `score`: difficulty from the human-style solver (`tools/generate.mjs` fills them in).
- `boxes`: optional pre-placed boxes, `row:col` items joined by `;`. They are shaded from the start and cannot be changed (drawn with an inner
  ring); they are not clues and not on the loop. The solver, rater, checker and GUI support them; the generator does not make them yet.
- The header line is optional, and trailing columns may be left off. `parseCsv` rejects a row it cannot use (a size outside 1 to 100, a clue or box that is malformed or off the board,
  an unknown direction, a solution or regions of the wrong length) and names its line; the app shows that message and keeps the book it had.
  A stored solution is used only if it solves the puzzle. A puzzle loaded from a file without a usable one is solved in the browser with a
  limit on the search; past it, "Correct so far?" says there is no solution on file.
