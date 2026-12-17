# Unit tests

`npm test` runs every `test/*.test.ts` file with the Node test runner. The
tests run offline and need no key.

Most tests call one module in `src/` with literal inputs and compare the
result with a literal expected value. `judge.test.ts` replaces the decision
model with a scripted one that answers by question id. Those tests check how
the judge combines answers, not what the model answers. The eval in
`scripts/eval.ts` tests the model's answers. See `scripts/README.md`.

| File | Module under test | What it covers |
| --- | --- | --- |
| `allow.test.ts` | `src/api/allow.ts` | The free endpoint's question allowlist and body reader. One test replays every recorded request for the fixture snapshots and checks that the allowlist accepts each one, so a changed question fails here before it fails in production. |
| `allowance.test.ts` | `src/ext/allowance.ts` | The free allowance shown in the popup: merging reported counts, the reset time, and the messages. |
| `compare.test.ts` | `scripts/lib/compare.ts` | The model comparison's tally by check kind, its three kinds of polarity miss, its sort order, and the text of its two tables. |
| `concurrency.test.ts` | `src/decide/concurrency.ts` | Result order, the concurrency limit, and the abort on the first failure. |
| `flag.test.ts` | `src/api/flag.ts` | The /flag report shape, its refusals and body limit, and the issue that a report files. |
| `flag-report.test.ts` | `src/ext/flag-report.ts` | The report that the "looks wrong" dialog previews: header and row caps, cell truncation, and the unticked URL. |
| `judge.test.ts` | `src/decide/judge.ts` | Shared scales, declined columns, failed requests, ranks, brackets, and date columns, with a scripted model. |
| `explain.test.ts` | `src/core/explain.ts` | The plain words for each column's judgment, a skip reason for every reason the judge gives, and the totals note. |
| `legend.test.ts` | `src/core/legend.ts` | The legend's status line, extents, and facts. |
| `stats.test.ts` | `src/core/stats.ts` | The card's stat line: written values, the median of an even count, totals left out, blanks, and ordered labels. |
| `model.test.ts` | `src/decide/model.ts` | Answer validation, and the quota errors and allowance headers of the hosted transport. |
| `order.test.ts` | `src/core/order.ts` | Building an order from pairwise answers. |
| `scale.test.ts` | `src/core/scale.ts`, `src/core/palettes.ts` | Scale positions and palette ends. |
| `tint.test.ts` | `src/core/tint.ts` | Text contrast on every palette step against several page colors. |

Cell parsing, dates, column profiles and orientation live in `library/src/read`, so their tests are in `library/test/read-*.test.ts`. `npm run check` runs them through `npm run library:check`.

## Conventions

- Name each test with a sentence that states the behavior. The `/tests` page
  on the site lists the names, through `scripts/tests-data.ts`.
- Keep tests at the top level. `tests-data.ts` reads the TAP output and
  expects no `describe` blocks.
- Restore `globalThis.fetch` in a `finally` block if a test replaces it.
- Run one file with `node --test test/dates.test.ts`.
