# Difficulty: rules, tiers and score

A rule-based solver solves each puzzle the way a person would, and never looks at the stored solution. A puzzle's **tier** is the hardest tier any of its steps needed:

| Tier | What solving it takes | Weight band |
| --- | --- | --- |
| **Beginner** | one rule at a time: clue counting, cells next to boxes, dead ends, a loop cell with two ways out, 1-pair domino patterns, not closing the loop early | 1–6 |
| **Medium** | two things together: every way to place a clue's boxes, two clues on one line, overlapping Koburin clues, corner pinch, or a short what-if | 10–24 |
| **Hard** | arguments about whole areas (even numbers of line ends, one-cell gateways, crossings), counting along facing clues, two-region pairs, or a multi-line what-if | 35–75 |
| **Expert** | long, multi-clue, or jumping what-ifs, cross-region chessboard balance, or trial and error | 95+ |
| **Unsolved** | the rules get stuck. No book holds one | +100 / cell |

A **what-if** supposes a box, a dot or a segment, follows what that forces, and finds that something breaks. For cell suppositions (`js/imagine.js`), cognitive complexity (`classifyImagine`) assigns the tier from forced lines, clue count, mental steps, disjoint focus jumps, and whether it ends in an area contradiction. Segment and starved-clue what-ifs tier by the number of forced lines they need; one ending in a starved clue or area argument is Hard at least.

The solver tries the rules a tier at a time: Beginner, Medium, short what-ifs, the Hard rules, longer what-ifs and starved clues, Expert rules (`regionBalance`, long what-ifs), and last trial and error (`nextSteps` in `js/rating.js`). Hint uses the same order. Within a tier the cheapest rule goes first.

A puzzle's **score** orders puzzles within a tier (`scoreSteps` in `js/rating.js`): the sum of the costs of its steps above Beginner (a Beginner puzzle: of all its steps), plus 100 per undecided cell if the rules get stuck. Leaving out the Beginner steps keeps a long easy stretch from counting as difficulty. Disjoint tier weight bands prevent many cheap steps from outscoring a harder step, and repeated firings of the same Medium rule apply harmonic diminishing returns (100% / 50% / 33% / 25% floor) so repetitive Medium routines do not inflate scores. Rules whose arguments grow add an extra cost per line, open end, active region, or trial step.

**Hex boards** have their own solver (`js/hexhint.js`) using the same disjoint tier weight bands and harmonic Medium diminishing returns via `scoreSteps` / `whatIfCost`: Beginner rules (including `region-tight`, `domino-blocks`, `domino-exit`), Medium regional/Koburin rules (`region-placements`, `koburin-diff`, `region-blocks`, `region-exit`, `region-loop-exit`), Hard structural rules (`chokepoint`, `parity-pocket`), and what-if chains tiered by `imagineEffort` (unexplained chains rate Expert).

**Books** also ask a least amount of work of a puzzle above Beginner, so that none is easy except for one hard step: two steps above Beginner for a Medium puzzle, and one for every 25 cells (at least three) for a Hard or Expert one (`minWork` in `tools/quota.mjs`).

The table lives in `js/rating.js` (`RULES`). A rule's `band` there is separate from its tier: it is where the rule sits in the limits the **generator** works under (`BEGINNER_UPTO`, `MEDIUM_UPTO`). After changing rules or costs, run `node tools/rescore.mjs data/*.csv` to refresh the stored ratings, then `node tools/balance_books.mjs`.

| # | Rule | What it does | Tier | Cost |
| --- | --- | --- | --- | --- |
| 1 | `edgesOffShaded` | bookkeeping: a segment touching a box is off (charged once per step in which it had something to do) | Beginner | 1 |
| 2 | `edgeEnds` | bookkeeping: a segment makes both its cells loop cells (dots) (charged once per step in which it had something to do) | Beginner | 1 |
| 3 | `fullCells` | bookkeeping: a loop cell with two segments takes no more (the others are off) (charged once per step in which it had something to do) | Beginner | 1 |
| 4 | `shadedNeighbor` | cells next to a shaded cell are loop | Beginner | 1 |
| 5 | `clueDone` | a clue already has all its shaded cells: the rest of its line/region/neighborhood is loop | Beginner | 2 |
| 6 | `clueFull` | a clue needs as many shaded cells as it has open cells left: shade them all | Beginner | 2 |
| 7 | `clueTight` | a clue still needs r >= 2 boxes and its open cells (not touching a box) form odd-length runs that hold exactly r boxes between them (a run of 2m - 1 cells holds m, on every other cell): boxes go on every other cell of each run, dots between them | Beginner | 3 |
| 7b | `regionTight` | (regional & Koburin puzzles) the 2D counterpart of `clueTight`: a small region or Koburin neighborhood needing at least 2 boxes has only one valid non-touching placement | Beginner | 3 |
| 8 | `rangeSameOne` | two clues in a line point the same way with exactly one cell between them: that cell holds (first number - second number) boxes, so it is a box if the difference is 1 and a dot if it is 0 | Beginner | 3 |
| 9 | `deadEnd` | a cell with fewer than two exits cannot be on the loop: shaded | Beginner | 4 |
| 10 | `forcedExits` | a loop cell with exactly two exits left uses both | Beginner | 4 |
| 11 | `tightCell` | a neighbour has only two cells it can ever connect to (board edge and clue cells around it): a box here would leave it one way out and it cannot be a box itself, so this cell gets a dot | Beginner | 5 |
| 12 | `noEarlyClose` | a segment joining the two ends of one path would close the loop while other loop cells are outside it | Beginner | 5 |
| 13 | `sameSegmentExits` | a loop cell has three ways out and two of them lead to the two ends of one path: using both would close the loop early, so it uses the third | Beginner | 6 |
| 14 | `closingCell` | a cell has only two ways out and both lead to the two ends of one path: using them would close the loop early, so the cell is a box | Beginner | 6 |
| 14b | `dominoBlocks` | (regional & Koburin puzzles) a cell touching both open cells of a 2-open-cell 1-box pair must be a dot | Beginner | 6 |
| 14c | `dominoExit` | (regional & Koburin puzzles) the two adjacent open cells of a 1-box pair cannot join each other, forcing a box (if <2 exits remain) or its two remaining exits as dots | Beginner | 6 |
| 15 | `cornerPinch` | 2×2 shared-corner squeeze: a box here would leave both orthogonal neighbours with only two ways out, forcing both into their shared opposite corner that already has a line (giving it three lines), so this cell is a dot | Medium | 10 |
| 16 | `closingNeighbor` | a box here would turn an undecided neighbour into a dot whose only two ways out are the two ends of one path, forcing a mini-loop: this cell is a dot | Medium | 11 |
| 17 | `cluePlacements` | try every way to place a clue's boxes without two touching: a cell they all use is shaded, a cell none uses is loop | Medium | 12 |
| 18 | `placementDeadEnd` | `cluePlacements` that throws out placements which would strand a neighbour | Medium | 14 |
| 18b | `koburinDiff` | (Koburin puzzles) two overlapping Koburin clues differ by as many remaining boxes as open cells unique to one clue (Minesweeper 1-1 / 1-2 subset subtraction) | Medium | 14 |
| 18c | `regionBlocks` | (regional & Koburin puzzles) a cell outside a numbered region/clue touches at least one box in every valid placement of that region, so it must be a dot (non-domino cases) | Medium | 15 |
| 18d | `regionExit` | (regional & Koburin puzzles) inside a region/clue, leaving an open cell unshaded forces one or more of its neighbours to be boxes, leaving fewer than two other exits (a box) or exactly two (both dots) | Medium | 16 |
| 18e | `regionLoopExit` | (regional & Koburin puzzles) a loop cell has two or more undecided exits into a region, and every valid placement blocks some of them, forcing its remaining exits | Medium | 18 |
| 19 | `rangeSame` | two clues in a line point the same way with two or more cells between them: those cells hold (first number - second number) boxes | Medium | 20 |
| 20 | `rangeFacingKnown` | two clues point at each other and one of the three line parts holds a known number of boxes, fixing the other two parts | Medium | 22 |
| 21 | `imagine` | **The unified cell what-if rule** (`js/imagine.js`). Supposes a box or dot in an open cell, follows the easy rules until something breaks (easy contradiction or, within 12 facts, an area argument), and prunes by ablation to a minimal proof. `classifyImagine` assigns **Medium** (`imagine`, cost 16–24), **Hard** (`imagineLong`, cost 45–74), or **Expert** (`imagineDeep`, cost 95+) based on forced lines, clue count, mental steps, disjoint jumps, and area arguments | Medium | 16–24 |
| 22 | `imagineLong` | `imagine` at Hard complexity (multi-line chain, single-clue multi-step, or simple area argument) | Hard | 45–74 |
| 23 | `imagineDeep` | `imagine` at Expert complexity (2+ clues, disconnected focus jumps/tip switches, long chains, or complex area arguments) | Expert | 95+ |
| 24 | `segmentForcesLines` | **A what-if with a segment.** Imagine a segment missing (or drawn) next to a loop cell and add forced lines; if a cell gets three lines or too few ways out, the segment is the other way. Tiered by forced lines: ≤1 Medium, 2–3 Hard, 4+ Expert | Medium+ | 18 |
| 25 | `segmentClosesLoop` | the same imagined segment, where the forced lines close the loop early (tiered by lines the same way) | Medium+ | 20 |
| 26 | `twoEndsJoin` | the easy case of `pairedEnds`: a sealed-off area has just two open ends, so they join each other and their far ends cannot be joined | Hard | 35 |
| 27 | `chokepoint` | imagine a segment missing or a box: if that leaves one cell as the only gateway between two parts of the board holding loop cells (smaller part ≤ 12 cells), or traps a path's ends behind a cut cell, it is the other way | Hard | 38 |
| 28 | `parityPocket` | `parityForces` when the area cut off is a small pocket: at most 3 open ends and 9 cells | Hard | 40 |
| 29 | `regionPairs` | (regional & Koburin puzzles) two neighbouring numbered regions/clues together: every valid joint non-touching placement includes (or leaves out) a cell | Hard | 48 |
| 30 | `rangeFacing` | `rangeFacingKnown` when no part is exact: room bounds on the three parts still pin counts | Hard | 50 |
| 31 | `colorBalance` | global chessboard parity: the loop alternates light and dark cells, so light boxes minus dark boxes equals light cells minus dark cells; with box-count bounds this can settle every open cell of one colour | Hard | 52 |
| 32 | `boxStarvesClueByPlacements` | a what-if (Hard, or Expert past 2 lines): imagine a box and follow forced lines; if some clue's line is left without room for its remaining boxes (`lineRoom`), the cell is a dot | Hard+ | 55 |
| 33 | `chokepointArea` | `chokepoint` when the part cut off is larger than 12 cells | Hard | 56 |
| 34 | `segmentStarvesClue` | `boxStarvesClueByPlacements` for a segment imagined drawn or missing | Hard+ | 58 |
| 35 | `crossingParity` | the loop crosses the border of any rectangle an even number of times: when all but one crossing is settled, the last is forced | Hard | 62 |
| 36 | `parityForces` | a move would cut off a group of cells holding an odd number of open ends (adds 2 per open end past 3) | Hard | 66 |
| 37 | `pairedEnds` | a sealed-off area with four or six open ends: in every non-closing pairing, two outside ends become one path and cannot join | Hard | 70 |
| 38 | `uniqueRoute` | **Assumes the puzzle has one solution.** Drops pairings over a known-loop pocket that could be drawn two different ways | Hard | 75 |
| 39 | `regionBalance` | (regional puzzles) per-region chessboard colour balance across multiple unconstrained regions narrows a region's valid placements (adds 6 per active region past 2) | Expert | 95 |
| 40 | `tryCell` | assume a cell is shaded (loop), follow the rules above to a contradiction (adds 2 per step of the chain) | Expert | 140 |
| 41 | `tryEdge` | the same for a segment (on / off; adds 2 per step of the chain) | Expert | 160 |
| 42 | `deadEndNeighbor` | *(superseded in rating/Hint by `imagine`; still used by generator solvability & `closure()`)* shading a cell would strand a neighbour | - | 10 |
| 43 | `shadeShortChain` | *(superseded in rating/Hint; generator/closure only)* short forced-line box contradiction (≤2 lines to a 3-line cell) | - | 15 |
| 44 | `boxStarvesClue` | *(superseded in rating/Hint; generator/closure only)* a box's adjacent dots leave a clue without room | - | 16 |
| 45 | `boxStarvesClueByLines` | *(superseded in rating/Hint; generator/closure only)* a box's adjacent dots plus 1-step forced lines leave a clue without room | - | 27 |
| 46 | `shadeForcesLines` | *(superseded in rating/Hint; generator/closure only)* a box forces lines to a 3-line or stranded cell | - | 70 |
| 47 | `shadeClosesLoop` | *(superseded in rating/Hint; generator/closure only)* a box forces lines that close the loop early | - | 75 |

"Medium+" and "Hard+" are what-ifs whose tier rises with their lines from that tier. Rows with "-" are not used by the rating or Hint. The three bookkeeping rules are applied before every step: a segment touching a box is off, a segment makes both its cells loop cells, and a loop cell with two segments has no others. They are not shown as hints but they cost something, like every rule.

**Special cases.** `uniqueRoute` assumes the puzzle has exactly one solution (it is never used by the generator or by anything that takes "solved by the rules" as proof of uniqueness). `tryCell` and `tryEdge` are trial and error.

A *contradiction* is two touching shaded cells, a group of cells that can still be joined holding an odd number of open ends, a clue with too many or too few possible shaded cells, a loop cell with fewer than two exits or more than two segments, a loop closed while other loop cells lie outside it, a chokepoint cut between loop cells, or broken chessboard colour balance.

## Calibration puzzles

A few dozen puzzles from other sources and from a printed Nikoli book were used **privately** while building the solver and the scorer: to check that the solver agrees with their published solutions (every one has exactly one solution under our reading of the rules) and to calibrate the tiers. They are not part of this repository and none is in the app: every puzzle you can play here was generated by this program.
