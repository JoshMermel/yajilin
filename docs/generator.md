# Making puzzles

The pattern from the sibling projects: pools in `tools/library/` (git-ignored), then books in `data/`.

```bash
node tools/generate.mjs --size 12x12 --count 3 --seed 1 --budget 600   # COLSxROWS, rows*cols even; appends to tools/library/
node tools/build_book.mjs --id bonus-intro --name "Bonus: gentle intro" --glob intro3_   # pools -> data/<id>.csv; a rebuilt book keeps its place, group and blurb in manifest.json
sh tools/make_bonus_standard.sh   # tops up the pools of the bonus books at their standard sizes (flags per book are in the script; ONLY="skinny" (the old name of the Skyscraper pools) SEED=5000 limits it to some books)
sh tools/make_bonus_split.sh && node tools/build_bonus_split.mjs   # pools, then the themed books (long way round, one direction, all zeros, no zeros; 8x8 and 12x12, or --sizes 16x16 with ONLYSIZE=16x16 for the pools; 250 each by default via --limit, an even share from each recipe)
node tools/generate.mjs --size 10x10 --numbers zeros       # style options: --voids K (K void cells), --numbers big|small|zeros|twos|nozeros (every arrow at least 1), --boxes LO,HI (share of boxes among the non-loop cells), --one-dir, --edge-bias q
```

`generate.mjs` re-checks every puzzle (stored solution valid; exactly one solution by a *complete* exhaustive search) and rates it
before storing. A search that hit its node limit is reported by `solve()` as `exceeded` and never counts as proof of uniqueness.

`node tools/generate.mjs --diagonal 1` makes every arrow diagonal, `--diagonal 0.5` half of them. `tools/overnight.mjs` makes many puzzles
per board size in resumable chunks with a stop time and a summary (`tools/library/overnight/`), for long unattended runs;
`build_book.mjs --dir <pool dir> --glob <prefix>` turns a pool directory into a book. Before publishing, run `tools/audit_books.mjs`: an
independent audit of every shipped puzzle (valid stored solution, exactly one solution proved by the sound rules or an exhaustive search,
no duplicates, manifest counts; `--rate` also re-checks tiers and scores).

## How the generator works

`js/generator.js` is solution-first: a random loop (2-factor plus cycle merging), whose holes become boxes or clue cells, then simulated
annealing aims the clues until the human rules (or the rules plus a tiny search) solve the puzzle.

1. **A loop that is unique by construction** (`tightLoop`). Clues can only decide which non-loop cells are boxes, never how the loop
   routes through the others, so the hole pattern itself has to admit exactly one loop. Alternative loops come from two flips (one
   splits the loop in two, a second merges the halves again): each 2x2 block with two parallel loop edges is a *chord* of the cycle,
   and two interleaving chords give another loop (`crossingChords`: a loop with a crossing pair is never unique, one without was
   unique every time in testing). `tightLoop` starts from a random loop with few holes and adds hole pairs beside a crossing, keeping
   a move only if the crossing count drops. Random loops are unique 55% of the time at 8x8 but almost never beyond 14x14; this builds
   a verified-unique loop at every size, 12x12 to 20x36, in under half a second with 24-28% non-loop cells (Nikoli: about 28%).
2. **Clues aimed at the rules.** The non-loop cells become boxes (a non-touching subset) or clue cells; simulated annealing re-aims
   clues and moves clue/box roles until the human rules (no trial and error) solve it. The rules are sound, so a puzzle they solve is
   unique with no exhaustive search. The climb uses only the cheap rules and asks the full set when few cells remain (on a stuck
   20x36 board: 4 ms instead of 112 ms).
3. **Style knobs** in the same climb: `--edge-bias` (arrows toward the nearer edge, Nikoli 66-84%), `--one-dir`, `--numbers big|small`,
   `--max-tier medium`. The climb's objective includes how far the puzzle is from the requested style.

Rating a generated puzzle is instant (a 20x36 takes under a second).

## Beginner puzzles on larger boards

With the ordinary generator a large Beginner puzzle needs more arrows than usual (about 17-18% of the cells against 15% in the Default
books). `js/generator_beginner.js` gets the usual number: it plants forced edge arrows before the loop is built (3.5 asked for per 100
cells, so a board offers many places to start), generates with only the Beginner rules, then squeezes arrows into boxes while those rules
still solve the puzzle. Measurements: `experiments/easy-large/README.md`.

```bash
caffeinate -i node tools/make_beginner_pool.mjs --size 16x16 --count 100   # pools in tools/library/beginner/16x16/; resumable
node tools/balance_books.mjs --book 16x16                                  # the book takes its share of Beginners from the pool
node tools/audit_books.mjs --book 16x16 --rate
```

The pool keeps a puzzle with at most as many arrows as the median of that book above Beginner. A seed gives the same puzzle on any
machine unless an attempt runs into its time limit (`--budget`, ten minutes).

The themed Bonus books and the Diagonal books follow the same steps within their theme (`THEMES`): give `--book bonus-onedir-16x16` (or
`diagonal-mixed-16x16`, ...) instead of `--size`. "The long way round" plants no forced arrows (they point at the nearest edge) and an
all-diagonal puzzle none either (planting only knows rows and columns). One direction needs short climbs and many fresh starts.

The pools behind the books' large Beginner puzzles (made 2026-11-29) used these settings:

| pool | `--target` | `--budget` |
| --- | --- | --- |
| 12×12, 16×16 | default | default |
| 20×20 | 60, later 61 | 900, later 300 |
| long way round 12×12, 16×16 | 21, 38 | 300 |
| one direction 12×12, 16×16 | 24, 43 | 300, 90 (16×16 began at 300) |
| no zeros 12×12, 16×16 | 20, 38 | 150, 200 |

## The mix of tiers

The five Default books have 400 puzzles and every other book 100 (`bookSize` in `tools/quota.mjs`). A book wants a tenth Beginner, four tenths Medium, four tenths
Hard and a tenth Expert (`TIER_SHARES`): mostly Medium and Hard, with a few for new players and a few for strong ones. Four books of boards with almost no
Beginners (pentominoes, mixed Regional, hex 8×8 and 10×10) want 45 Medium, 45 Hard and 10 Expert. What the tiers mean is in [Difficulty](difficulty.md). A
puzzle above Beginner also needs a least amount of work (`minWork`: Medium two steps above Beginner; Hard and Expert one per 25 cells, at least three).

The builders do not know the mix, so run the chooser after any of them, or after growing pools:

```bash
node tools/rescore.mjs data/*.csv            # only after the rules or weights changed
node tools/balance_books.mjs [--book id,...] [--from dir,...] [--dry-run]   # prints what each book got, and which miss their mix
```

It chooses all the books together, so that no puzzle is in two of them: the tiers that are scarcest for what their book wants go first. A book keeps its own
puzzles where the mix allows; a tier is filled further from `--from` (older copies of the books, for example `git show <rev>:data/16x16.csv`), then from the
book's pools in `tools/library/`; places no source can fill go to Hard, then Medium, then Expert. It rates every candidate with the current rules and
remembers the ratings in `tools/library/ratings.jsonl` until the rating code changes (the first run after a change takes hours of CPU time). The
all-Beginner gentle intro and the hidden books are left alone.

The Diagonal books limit the arrows of a Beginner (`BEGINNER_ARROW_LIMIT`: the median of each book's Medium and Hard puzzles on 2026-11-29, fixed since),
and the Sparse book limits the arrows of every puzzle by size and kind (`SPARSE_ARROW_LIMIT`).

No arrow may count nothing: its line must hold a cell that is not itself an arrow (`emptyLineArrows` in `js/logic.js`). The generators steer away from them (a climb treats one as a flaw to fix; the hex generator never points an arrow off the board), `tools/generate.mjs` skips any that slip through, the chooser leaves them out of books, and the audit fails a book that has one.

**Growing a short tier.** The generator's `--max-tier medium` limits its rules (a rule's `band` in `js/rating.js`), not the player's tier: at 16×16 and up most
of what it makes then rates Medium, and some of it Hard. For regional puzzles, `tools/regional_json_to_pool.mjs --tier NewMedium` finds Mediums on a few
layouts in ten (the default recipes rate Expert almost always).

## Variants

**Inequality clues.** Generator: `generatePuzzle(..., { ops: { ge, le, ne }, minOps })` gives every clue cell a random kind (shares of at least,
  at most and not; the rest are ordinary), keeping the real count for ≥ and ≤ and a count next to the real one for ≠, then the usual climb and pruning run on that
  (`makeOpFor`, `buildPuzzle`'s `opFor`); `node tools/generate.mjs --size 8x8 --ops mixed --min-ops 3`, pools by `tools/make_inequality_pools.sh`, books by
  `tools/build_inequality_books.mjs` (group "Inequality": 8×8, 10×10, 12×12). An operator that would say no more than "=" for that line (at least 0, at most the whole line)
  stays plain.

**Regional puzzles.** Generator: `generateRegional` (a unique loop with independent boxes,
  random regions, a climb that moves border cells, then number pruning); tool: `node tools/generate.mjs --regional --size 8x8 --avg-size 4`.
  The Regional books are layout-first instead: `tools/regional_layouts.mjs` (rooms, symmetric, dominoes, tetrominoes, pentominoes),
  `tools/cpsat_regional.py` (OR-tools) and `tools/regional_json_to_pool.mjs` (checks, drops numbers, rates); see `experiments/regional/LAYOUTS.md`.

**Hex puzzles.** Generator: `generateHex` (js/generator_hex.js): simulated annealing for a set of non-loop cells with exactly one loop through the rest (cost: loop segments
  still undecided after propagation; about a second at 10x10), then every one of them
  an arrow, then arrows taken away (turned into boxes the solver must find) while the puzzle still falls to propagation plus a one-step lookahead
  (the machine's "imagine a box or a dot"). The books are rated by playing each puzzle with the hex hints (`hexDifficulty`): the tier is that of the
  longest what-if the hints need (Beginner without any), `score` orders puzzles within it; the audit's `--rate` checks them. Tools: `tools/hex_pool.mjs` (a pool on worker threads),
  `tools/build_hex_books.mjs` (the books: group "Hex"), `tools/hex_spike.mjs` (one size, with statistics).
  Uniqueness is proved by the lookahead itself (its deductions are sound), so the audit does not search exhaustively for hex; an exhaustive search on a sample of
  10x10 puzzles confirmed 3 of 6 and ran out of nodes on the others (no contradiction).

## The books

Forty-four books are listed in the app (the gentle intro and 43 chosen as above). The picker drills from a card per group, through sub-categories, to the books, and shows how many
puzzles of each are solved (the manifest holds each book's puzzle count and solved counts are remembered per book, so the picker never
loads a book it does not need). Sized books say their size and tier spread in their blurbs, written by `tools/bonus_manifest.mjs` from the
builders.

- **Start here:** a gentle intro, 5×5 to 8×8.
- **Default:** five books of 400 puzzles, at 8×8, 12×12, 16×16, 20×20 and 20×36. The large books' Beginner puzzles are made specially
  (see Beginner puzzles on larger boards above).
- **Bonus** (eighteen books of 100, one sub-category per gimmick):
  - The long way round, one direction and no zeros (no arrow says 0 and the numbers run large; in some puzzles every arrow says 2 or more), each at
    8×8, 12×12 and 16×16; all zeros at 8×8 and 12×12.
  - Two Symmetry mix books (8×8 and 12×12): mirror, diagonal mirror, quarter turn and half turn, evenly within each tier. The whole puzzle, numbers and loop included, is its own image, so the loop is symmetric too
    (`js/generator_symmetry.js`, `--layout mirror|transpose|rot90|rot180`, pools by `tools/make_symmetry_exact.sh`, books by
    `tools/build_symmetry_exact.mjs`).
  - Two Symmetric layout books (8×8 and 12×12): only the clue cells are symmetric under
    a half turn, quarter turn, mirror or diagonal mirror, while arrows, numbers, boxes and the loop are free
    (`--layout layout-rot180|layout-rot90|layout-mirror|layout-transpose`, pools by `tools/make_symmetric_layout.sh`, books by
    `tools/build_symmetric_layout.mjs`). The 16×16 versions of both symmetry books are made overnight by `tools/run_symmetry_16x16.sh`.
  - Three Skyscraper books (4×36, 6×36 and 8×36): `tools/make_skyscraper.sh`,
    `tools/build_skyscraper.mjs`. They were one Skinny book of 100 until 2026-11-22.
  - The few-boxes, packed-with-boxes, voids and voids-only books were dropped on 2026-11-20.
- **Diagonal** (ten books): an every-arrow-diagonal and a mixed one at each of the Default sizes.
- **Sparse** (one book): 8×8 and 12×12 boards with orthogonal, diagonal or both kinds of arrows, as few arrows as a search could find (about one arrow per
  eleven cells, fewer with diagonals).
- **Regional** (two books; no arrows, regions with numbers): layout-first, the regions drawn before the solution and OR-tools finding one that makes the layout
  a unique puzzle (`experiments/regional/LAYOUTS.md`). Pentominoes (one of each pentomino on 12×5 and 10×6 boards mixed), and a mixed book of dominoes,
  rooms (rectangles) and symmetric regions (in half-turn pairs) at 8×8 and 10×10. Pools by `tools/make_regional_layout_pools.sh`.
- **Hex:** five books (5×5, 6×6, 7×7, 8×8 and 10×10).
- **Inequality:** two books (8×8 and 10×10).

One more book is not listed because Hint can take half a minute on its boards (it opens from `index.html?book=frame-experiment`): the Frame
experiment, with arrows only round the border and a few dozen puzzles named by recipe (`tools/build_frame_experiment.mjs`). It was inspired
by stefliew's 20×20 on Logic Masters, puzzle 0006NR, but deliberately does not copy its layout: arrows on an irregular set of rows and
columns, or on every second or fourth line with clearly varied numbers, never every third line and never one number on an even lattice
(`--layout frame` with `--lines rows/cols`, `--lattice 2|4` or `--uniform n`, and `tools/cpsat_frame2.py --row-lines --col-lines --rows
--cols` for the OR-tools version, stored with `tools/frame_json_to_pool.mjs`).
