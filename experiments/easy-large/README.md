# Large Beginner puzzles (experiment, 2026-11-29)

Question: can 16x16, 20x20 and 20x36 puzzles be Beginner without adding arrows? (The Default books of those sizes hold no Beginner puzzle.)
The drafts used to choose the recipe were a local, hidden book made by `build_draft.mjs` (not committed).

## Recipe

1. Plant forced edge arrows before the loop is built (`plantTightArrows`: a number n with 2n-1 cells between the arrow and the wall).
2. Generate with only the Beginner rules (`--max-tier beginner`, as `generate.mjs` already offers). This alone works, but ends at about
   17-18% arrows against 15-15.7% in the Default books.
3. **Squeeze** (`lib.mjs`): turn arrows into boxes while the Beginner rules still solve the puzzle, repairing by re-aiming nearby arrows,
   until 15% are left.

```bash
node experiments/easy-large/make.mjs --size 16x16 --seeds 1-8 --plant 3.5 --out /tmp/pool/a.jsonl
node experiments/easy-large/build_draft.mjs /tmp/pool --summary --pick 16x16:0,3.5
```

## Results

Means over each pool. `plant` is forced arrows asked for per 100 cells; `forced` is how many the finished puzzle has. `choices` is the
median number of cells that could be settled at a given moment, `pinches` the moments with at most 2, and `tracing` the moments where every
move needs a line followed to its other end. All three are measured by replaying the Beginner rules; **they are proxies, not play-tested**.

| size | plant | made | at 15% | arrows % | boxes % | zeros % | forced | choices | pinches | tracing | score |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 16x16 | 0 | 12 | 9 | 15.2 | 11.3 | 42 | 0.4 | 15 | 6.3 | 10 | 941 |
| 16x16 | 2 | 12 | 7 | 15.0 | 13.4 | 32 | 4.2 | 25 | 6.0 | 8 | 868 |
| 16x16 | 3.5 | 11 | 6 | 15.2 | 14.0 | 31 | 4.5 | 32 | 4.4 | 8 | 872 |
| 16x16 | 5 | 12 | 4 | 15.6 | 15.5 | 28 | 6.3 | 41 | 6.7 | 5 | 818 |
| 20x20 | 0 | 8 | 7 | 15.1 | 12.4 | 34 | 0.9 | 19 | 7.8 | 18 | 1455 |
| 20x20 | 2 | 8 | 6 | 15.2 | 14.0 | 28 | 5.0 | 20 | 4.4 | 10 | 1338 |
| 20x20 | 3.5 | 8 | 4 | 15.2 | 14.5 | 25 | 7.9 | 34 | 3.0 | 11 | 1314 |
| 20x20 | 5 | 8 | 2 | 15.4 | 14.6 | 27 | 9.6 | 40 | 5.0 | 9 | 1301 |
| 20x36 | 0 | 5 | 2 | 15.4 | 10.4 | 32 | 1.6 | 23 | 9.8 | 28 | 2439 |
| 20x36 | 2.5 | 3 | 1 | 15.6 | 15.0 | 23 | 11.3 | 36 | 3.0 | 21 | 2355 |
| 20x36 | 4 | 6 | 1 | 15.6 | 15.2 | 21 | 14.0 | 48 | 4.2 | 12 | 2291 |

For scale, the Default books (Medium and Hard) average scores of 1348, 2236 and 4461 at these sizes.

- The **rule cap** is what makes a puzzle Beginner; the **squeeze** is what keeps the arrows at the usual density; **forced arrows** change
  how it plays: at 3.5 per 100 and up about twice the choices, with less line tracing and a somewhat lower score. They also bring more
  boxes and fewer zeros.
- Pushing the planting further costs density: at 5 per 100 most pools stop short of 15%.
- The pools are small, 20x36 especially. `pinches` is noisy.

## Knobs that did not do it

Measured on 16x16. Without the squeeze, forced arrows (then still with the bug below), edge bias, number style, clumping and loop density
each moved the arrow share by about a point at most (16.3-18%), and the `big` and `nozeros` number styles mostly failed to generate. With the squeeze, asking the climb to
*aim* arrows so that they come out forced changed little (forced arrows barely arise by chance: they have to be planted), and demanding 2 or
4 per 100 cells that way succeeded 11 and 2 times out of 18.

## A bug this found

`tightLoop`'s planting dropped about a third of the planted cells: after pairing cells of opposite chessboard colours it cleared the two
colour lists, one of which *was* the list of unpaired cells. So `--tight-rate` (used for the Default books) produced far fewer forced arrows
than asked. Fixed in `js/generator.js`, which now also plants arrow by arrow and leaves out one the loop cannot take (before, one refused
cell threw the whole loop away). A seed with `--tight-rate` now gives a different puzzle; the shipped books are unaffected.

(`experiments/README.md` says a Beginner cap is infeasible at 14x14. That predates `tightLoop`.)

## Adopted

The user picked 3.5 forced arrows per 100 cells after playing the drafts. The generator now lives in `js/generator_beginner.js`
(`tools/make_beginner_pool.mjs`, `tools/balance_books.mjs`; see [Making puzzles](../../docs/generator.md)). The timings in the sections
above are out of date: the Beginner check is now used inside the generator too (about 3x faster there, same output for the same seed), and
puzzles may have as many arrows as the median of their book.

Pools of 100 Beginner puzzles were made for 12x12, 16x16, 20x20 and the long way round, one direction and no zeros themes at 12x12 and
16x16; each book takes its tenth from them (`tools/balance_books.mjs`).
At 16x16 (medians) they have 15.2% arrows, 5 forced arrows, 26 choices, 6 pinches and 7 tracing moments; the liked draft was at the open
end (42 choices, no pinches). Long way round is the least open theme (about 15 choices): it can have no forced edge arrows.

**One direction** first failed at 16x16. What fixed it, in `js/generator.js`: an edge cell that no allowed arrow can leave must be a box,
so the loop builder no longer makes two such neighbours holes and those cells are boxed first; with a single direction the climb trades an
arrow with its boxes instead of "re-aiming" it; and short climbs with many fresh starts (`maxIter` 250) make about 20 times as many
puzzles per minute at 16x16 as 6000 moves did.

## Timings (2026-11-29, one 10-core Mac, 8 or 9 processes)

Core-seconds (process time) per kept puzzle, failed attempts included. Arrows at most the median of the book above Beginner.

| book | 12x12 | 16x16 | 20x20 | 20x36 |
| --- | --- | --- | --- | --- |
| Default | 6 | 50 | 210 | 1600 (4 of 9 kept) |
| long way round | 15 | 95 | | |
| one direction | 26 | 170 (90 s limit) | | |
| no zeros | 100 | 110 | | |
| diagonal | 6 | 14 | 55 | 430 (9 of 11) |
| mixed diagonal | 3 | 21 | 35 | 240 (10 of 11) |

The Diagonal books already hold Beginners (mixed 20x36: only 1), with about 2 points more arrows than their other puzzles. New ones from
this recipe have the usual number, but play differently (median choices / pinches over up to 60 puzzles, new against the book's own):

| book | 16x16 | 20x20 | 20x36 |
| --- | --- | --- | --- |
| diagonal, new | 16 / 6 | 20 / 6 | 28 / 7 |
| diagonal, in the book | 23 / 4 | 31 / 3 | 33 / 1 |
| mixed, new | 20 / 4 | 24 / 0 | 36 / 0 |
| mixed, in the book | 24 / 3 | 27 / 5 | 25 / 5 (one puzzle) |

All-diagonal puzzles get no forced edge arrows: planting only knows rows and columns. A diagonal version (a short diagonal line to the
edge whose cells are all boxes, which may touch at corners) is untried.

Pools made and not yet in a book are in `tools/library/beginner/` (diagonal ones at every size, and 4 at 20x36).
