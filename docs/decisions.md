# Design decisions

Why Practical Data asks its questions the way it does, why Jev is the default
model, and how the colors are chosen. For the steps from a page snapshot to a
judgment, the questions per column kind, and the thresholds, see
[src/decide/README.md](../src/decide/README.md).

## Code computes, the model judges

Jev's documented weak spots are arithmetic, counting, numeric
representations, and large state with distracting detail. So code owns every
number, and the model only ever reads words:

- `parseNumber` reads currency, percentages, multipliers, K, M, and B
  suffixes, accounting negatives, footnote markers, fractions (`7 ⁄ 8`, `2½`),
  heights (`6' 6"`), and bounds such as `≤ 272K`. Clock durations parse as
  base-60 numbers, so `3:00` is one more than `2:59` and a season-long
  `1544:10` still reads; `7:05` next to dates stays a point in time. A range
  (`20–25`) parses to its midpoint and keeps its ends; a magnitude written
  once distributes to both ends, so `$50–60K` means $50,000 to $60,000,
  while `500–1K` keeps its bare low end because distributing would invert
  the range.
- The page's `lang` picks the number convention. On a comma-decimal page
  (German, Italian, Turkish, and most of Europe), `65.890` is 65,890 and
  `891,12` is 891.12; a dot counts as a thousands separator only when every
  group has three digits, so `1.5` stays text instead of misreading. A bare
  `es` keeps the dot-decimal reading, because Spain writes `1.234,56` while
  Mexico writes `1,234.56`. Currency symbols also read after the number
  (`1.299,00 €`), the usual order in most of Europe.
- A cell with more than one number parses only when the leftover text says
  what the rest means, and each form has its own rule: a value with its
  change (`740 (-16)`), a value with a condition (`$0.20 / MU for requests up
  to 128K`), a measurement with its conversion (`317.7 km/h (197 mph)`), a
  count with its share of the whole (`22 (13.1%)`). Anything ambiguous stays
  text and never enters a scale; the parser would rather leave a column
  plain than shade a guess.
- `profileTable` decides whether a column is numeric, a short set of labels,
  or text, and computes the extents, the spread, and hints such as
  `isSequence`, `looksLikeYears`, and `boundShare`. Two column shapes are
  rewritten before profiling: streaks (`W3` is 3, `L2` is -2, only when the
  whole column has the form) and values carrying their own rank
  (`47% (9)`, only when the ranks run 1..n and never contradict the values).
- The model gets those facts as words. It reads "values span about 2 orders
  of magnitude", not `max/min = 100`.

The model answers only questions of meaning: is this an amount, which
direction is better, do ratios matter, and what order do these labels
follow.

## What the probes showed

The scripts in `scripts/probes/` compare question wordings on real columns.
They first ran in October 2026 on Jev 1.13, against about a dozen
hand-picked columns. `npm run probes` runs them again and writes a dated
file to [docs/probes/](probes/). The last run was on 14 December 2026, on
Jev 1.14, against the October columns and against the labelled corpus: all
19 of its ordinal label columns and 20 of the 122 others
([results](probes/2026-12-14.md)). The numbers below are from that run,
with the October number beside it where one was cited. These results set
the current design:

- A relation Choice works better than an "is it ordinal?" Noul. The Noul
  gave Category (Lightweight, Versatile, Powerful) 0.58 and Status
  (Investigating, Open, Resolved) 0.74, where October had 0.45 and 0.72. On
  the corpus sample it told ordinal columns from the rest with an AUC of
  only 0.86. The Choice names the alternatives, such as statuses and
  options, and the extension's version told them apart perfectly (AUC
  1.00). No other column went above 0.35, and true ordinals scored 0.67 to
  1.00, except a table that lists Powerful before Lightweight and Versatile,
  which scored 0.34. The cutoffs below cover that table. October's
  four-option wording still gives its own ordinals 0.65 to 1.00, where
  October had 0.6 to 1.0, but it put a column of home records such as 3-0
  and 2-1 at 0.93. The extension's version, which names scores
  and records as an option, put it at 0.07.
- Pairwise questions work better than "what position is X?" for columns
  with more than three levels, though not by much on Jev 1.14. On the eight
  corpus columns with more than three levels and a known order, pairwise
  got 7 right and a question per label asking its position got 6. The
  position wording is rebuilt from this description, because the October
  one was never committed.
- The direction must be anchored. With the wording "which comes earlier",
  GPU tiers and card rarities came out reversed, because catalogs list the
  flagship first. A rebuilt "comes earlier" wording still does that: it put
  the GPU tiers flagship first and got 2 of 15 corpus orders right. With
  "which is the lower grade: smaller, weaker, cheaper, less severe, more
  common" in the criteria, 14 of 15 came out in the correct order. October
  had every case right, but on fewer columns. The miss is Scryfall's
  one-letter rarities, which are listed under known limits.
- Each pair is asked in both orders, and the answers are averaged. The
  average cancels a mild preference for slot `a`. P(a) ran 0.01 above even
  on average and 0.06 at most. Asked one way only, 13 of the 15 orders were
  right; averaged, 14 were.
- A categorical column gets its own request. In October, with the full
  table in the state, pairwise orders got worse, such as C < M < U < R. That
  didn't reproduce in December. With the headers and up to 40 rows added to
  the state, 14 of 15 orders were still right, as they were without them.
  The October state was never committed and I rebuilt it from this line, so
  this may not be the same test. I've kept the separate request, which also
  keeps the pairwise questions out of the table request.
- Sibling headers help the ordinal call, though by less than they did. With
  the table's other headers in the state, Lightweight, Versatile, Powerful
  went from 0.63 to 0.72, where October had 0.67 to 0.85, and the table that lists
  Powerful first went from 0.33 to 0.50. Across the corpus, 18 of 19 ordinal
  columns reached 0.7 with the headers and 17 without them. True
  non-ordinals, such as Status, Region, and Team, stayed at 0.00, and none
  of the 20 sampled others went above 0.43. Adding the first four row names
  as well didn't help, with 17 of 19.
- Strong pairwise agreement counts. A column is ordinal at P(ordered
  levels) ≥ 0.7. It is also ordinal at ≥ 0.4 when the pairwise answers agree
  at ≥ 0.85. The cutoff was 0.5 until P(ordered levels) for Lightweight,
  Versatile, Powerful fell to 0.41 to 0.53 on a table that listed them in the
  order Powerful, Lightweight, Versatile. In December that table scored 0.50
  with its headers. The first answer depends on the order in which the
  labels appear: without the headers, the same labels scored 0.34 as the
  page lists them and 0.94 listed in reverse. Across the corpus, reversing
  the labels moved P(ordered levels) by 0.08 on average and 0.60 at most.
  The pairwise answers barely move. They agreed at 0.97 on that table,
  against 0.98 in October, and 17 of 19 orders came out the same both ways.
  At 0.4, the eval corpus sent one more pairwise request and no other result
  changed. At 0.35, a column of plan names got an order and was shaded.
- Weekday names never reach the model. Asked about a Day column of Monday
  to Friday, Jev gave ordered levels 0.94 to 0.96 and a neutral direction
  0.98 to 1.00, so a forecast's Day column was shaded as if it were a scale.
  The pairwise questions ask which label is the lower grade, and a week has
  none: a forecast that started on Thursday came out as Thursday, Friday,
  Monday, Saturday, Sunday, Tuesday, Wednesday at 0.74, and Thu to Wed
  beside a table of full names came out as mon, monday, tue, sun. Code now
  profiles a column of weekday names as text. A weekday with a clock time
  ("Sun 1:00 PM") is still a date, and month names still go to the model,
  which kept them in calendar order even from October to March.
- Two-level ordinals are dropped after cross-table sharing. Every unstable
  ordinal call in the corpus had two levels, such as GA and Preview, or
  Default and Long context. Jev's answer on them moved between 0.55 and 0.61
  across runs. In the December probes, a two-level Versatile, Powerful
  scored 0.89 as listed and 0.48 in reverse. Two levels carry one bit that
  the text already shows.
- The orientation criteria are structural. They compare what the headers
  name with what the first column names. An earlier wording used "models" as
  its example of column items. A pricing table whose rows were models then
  scored 0.69 for rows.

## Jev or Clef

Jev and Clef take the same System One request and return the same answers,
so each one is a transport in `src/decide/model.ts`. This comparison was
measured in October 2026, on the 13 pages the corpus had then:

|                          | Jev 1.13          | Clef                                          |
| ------------------------ | ----------------- | --------------------------------------------- |
| Show or hide accuracy    | 100%              | 98%                                           |
| Polarity                 | 100%              | 88%. It falls back to neutral on price, SO, and GIDP. |
| Corpus wall time, cold   | about 3.6 s       | about 40 s                                    |
| Price per M input tokens | $0.042            | $0.24                                         |
| Questions per request    | no documented cap | 64, so requests are split                     |

Jev is the default. The prices are the ones this repository uses throughout,
including README.md and docs/hosted-api.md.

For current numbers on the whole corpus, and for other decision models, see
`fixtures/model-comparison.json` or the
[Comparing models](https://practicaldata.dev/tests/models) page.

The corpus now has 54 pages. `npm run eval -- --offline --strict` reports 455
requests and 1,022,149 input tokens. Those are the recorded token counts, so a
cold run costs the same. At $0.042 per million input tokens, a full cold run
with Jev costs about $0.04.

## Color

- Diverging scales use RdYlGn, or RdYlBu in the color-blind palette. They
  are oriented so that 1 always means better.
- A diverging scale whose values run from below zero to above it turns at
  zero, not halfway between its ends. Each side of zero spreads over its own
  half of the palette, so a column of changes from -18% to +75% shows every
  decline as bad and every rise as good. A straight scale put the turning
  point near +28% there, and painted modest growth red. Neutral columns that
  cross zero, such as elevations, keep their straight sequential scale.
- Neutral amounts use YlGnBu. Ordinals use Purples. On dark pages,
  single-hue scales ramp from the page background toward the hue. Otherwise
  the scheme's near-white low end would be the brightest cell.
- Neutral temperatures use RdYlBu reversed: blue for the coldest value, red
  for the warmest. `°C` and `°F` always count; a bare `°` counts only when
  the header names no angle, direction or coordinate and the values stay
  within -90 to 140. On dark pages the ends carry the color and middling
  values fade, as the diverging dark ramps do.
- The polarity question for a temperature column says it is a temperature,
  and that air and weather temperatures are neutral. Asked plainly, the
  model read a forecast's feels-like as better when warmer (0.8 to 0.96), so
  a forecast was painted as a judgment of the weather. A temperature with a
  better end whatever the weather, such as a processor's load temperature,
  still gets one.
- Tints blend over the row's background, not the cell's. The tint replaces
  the cell's own color, such as Wikipedia's hurricane-category colors.
- Contrast is checked per cell in `src/core/tint.ts`. The code tries the
  page's text color, then near-black or white. If neither reaches 4.5:1, it
  pulls the tint back until the text does.

## Known limits

- Single-letter category codes need domain knowledge that the model lacks.
  Jev ranks `M` below `U` and `R` in Scryfall's C, U, R, M rarities. The
  page lists them C, M, U, R. In the December probes, the same questions
  with the labels listed in reverse got C, U, R, M right, so part of the
  problem is the order the page lists them in.
- Heights written `6-1` read as ordered grades, not feet and inches. The
  eval carries that miss on a roster page; `6' 1"` parses fine.
- The extension judges tables that a site renders after a user action when
  they appear, through a MutationObserver. It does not read canvas or
  virtualized grids.
- Live MTGGoldfish rendered no price tables in headless Chromium. The saved
  copy of the page is still covered by the fixture runs.
