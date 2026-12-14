# practical-data, the library

This is [Practical Data](https://practicaldata.dev) for your own website. The
Chrome extension shades the comparable columns of whatever tables a reader
comes across. This package does the same thing for the tables you publish, so
your readers get the shading without installing anything.

You don't write a formatting rule for each column. A decision model looks at
the table and decides which columns are worth comparing and which direction is
the good one. A price is better when it's low and battery life is better when
it's high. A jersey number isn't better either way, so it gets left alone.

It's at version 0.1.0 and isn't on npm yet. I expect the API to change.

## Before you start

You'll need two things.

- An API key for a decision model. I use [TypeSafe's Jev](https://typesafe.ai),
  which costs about $0.04 per million input tokens. For a sense of scale,
  judging all 61 pages in the extension's test corpus comes to roughly 5
  cents. If you'd rather use another provider, write a `DecisionModel` for it.
  That's an object with one `evaluate` function.
- A place on your server to keep that key. The model call has to happen
  there, or in a build script, because anything you ship to the browser is
  readable by whoever opens the page.

The package has no dependencies.

## Setting it up

There are two halves. A route on your server asks the model about a table,
and a few lines in the page send it the table's text and apply the colors
that come back.

First the route. This one is SvelteKit, but a Next.js route handler looks
about the same, because the handler takes a standard `Request` and returns a
`Response`.

```ts
// src/routes/api/shade/+server.ts
import { TYPESAFE_API_KEY } from "$app/env/private";
import { jev } from "practical-data";
import { createHandler, memoryCache } from "practical-data/server";

const handle = createHandler({ model: jev(TYPESAFE_API_KEY, { cache: memoryCache() }) });
export const POST = ({ request }) => handle(request);
```

Only server code can import from `$app/env/private`, so the key can't end up
in the browser's bundle. SvelteKit asks you to declare each variable before
you import it, and you do that in `src/env.ts`.

```ts
// src/env.ts
import { defineEnvVars } from "@sveltejs/kit/env";

export const variables = defineEnvVars({
  TYPESAFE_API_KEY: {
    description: "The key for TypeSafe's decision model.",
    schema: (value) => value ?? "",
  },
});
```

[`examples/sveltekit`](examples/sveltekit) is a whole site built this way.

On Cloudflare Workers the key isn't available when the module loads, because
`env` only arrives with a request. Create the handler on the first request
and keep it, so that its cache lasts as long as the isolate does.

```ts
// worker.ts
import { jev } from "practical-data";
import { createHandler, memoryCache, type Handler } from "practical-data/server";

interface Env {
  readonly TYPESAFE_API_KEY: string;
}

let handle: Handler | undefined;

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    handle ??= createHandler({ model: jev(env.TYPESAFE_API_KEY, { cache: memoryCache() }) });
    return handle(request);
  },
};
```

[`examples/static`](examples/static) has a Worker like this one that also
serves a plain HTML site.

Then the page:

```ts
import { shade } from "practical-data/dom";

const { unshade } = await shade("table.stats", { endpoint: "/api/shade" });
```

Every shaded column gets a thin gradient bar on its header. Hovering the
header (or pressing and holding it on a touch screen) opens a legend that
says what the scale is and which end is better. The legend is rendered in a
shadow root, so your CSS won't restyle it and its CSS won't leak into your
page.

The legend also works without a pointer. A shaded header takes keyboard
focus, the legend opens while it has focus, and Escape closes it. If the
header already has a `tabindex`, or contains a control such as a sort button,
it's left as it is and the legend opens from focus on the control. A screen
reader gets the same words as the header's description ("Shaded: lower is
better, linear scale, from $549 to $899."), through `aria-describedby` to a
hidden element that `unshade` removes again.

In forced-colors mode (Windows High Contrast), the browser replaces the fills
and the gradient bar with the system colors, so the table looks unshaded. The
legend and the header descriptions still say which end is better.

The colors are blended over whatever background your page already has, so
dark themes work without extra configuration. If a fill would leave the text
hard to read, the text color is changed too, to keep the contrast at 5:1 or
better.

The text that is sent to your endpoint is the text you wrote. If your CSS
sets headers in capitals with `text-transform`, the model and the legend
still get "Weekday riders" and not "WEEKDAY RIDERS".

### Repainting when the theme or the palette changes

A fill is mixed with the background that was behind its cell at the moment
it was painted. If your site lets the reader switch between a light and a
dark theme, the fills are wrong for the new background until they're painted
again. The object that `shade` returns has a `repaint` function for this.

```ts
const shaded = await shade("table.stats", { endpoint: "/api/shade" });

themeToggle.addEventListener("click", () => {
  document.documentElement.dataset.theme = nextTheme();
  shaded.repaint();
});
```

`repaint` uses the judgment it already has, so it doesn't call your endpoint
and it returns straight away. Change the page's colors first, because it
reads them when you call it. To switch the palette at the same time, call
`shaded.repaint({ palette: "teal" })`. That palette stays for later repaints,
and a table's own `data-pd-palette` attribute still comes first.

The library doesn't watch for a theme change itself. If your theme follows
the system setting, listen for it with
`matchMedia("(prefers-color-scheme: dark)")` and call `repaint` from there.

`repaint` doesn't read the table again. It colors the same cells that `shade`
read, using the values in the judgment, so rows you've added since stay
unshaded. When the content of a table changes, call `shade` again instead.

`shaded.repaint()` and `shaded.unshade()` only act on what that call to
`shade` painted. If you've shaded the same table again since, the older
object does nothing to it, so a late cleanup can't remove newer shading. The
same holds when two calls overlap. The table belongs to the later call, and
the earlier one leaves it alone when its endpoint answers. To clear a table
whoever shaded it, use the `unshade` function from `practical-data/dom`.

### Choosing what gets shaded in your HTML

You can leave the selector out and mark the tables in your markup instead.
When `shade` gets no selector, it only shades tables that have a `data-pd`
attribute. It doesn't read any other table, so adding the script to a page
can't send a table to the model by accident.

```html
<table data-pd data-pd-palette="teal">
  <colgroup>
    <col span="4" />
    <col data-pd="off" />
  </colgroup>
  <thead>
    <tr>
      <th>Plan</th>
      <th>Price</th>
      <th data-pd="off">Our cost</th>
      <th data-pd-legend="off">Seats</th>
      <th>Notes</th>
    </tr>
  </thead>
  <tbody>
    <!-- more rows -->
    <tr data-pd="off">
      <td>Total</td>
      <!-- more cells -->
    </tr>
  </tbody>
</table>
```

```ts
await shade({ endpoint: "/api/shade" });
```

| Attribute              | Where you put it                                             | What it does                                                           |
| ---------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `data-pd`              | `<table>`                                                    | Opts the table in, so `shade` with no selector shades it               |
| `data-pd="off"`        | `<table>`, or any element around it                          | Leaves the table alone, even when your selector matches it             |
| `data-pd="off"`        | A `<th>` in the header, a `<col>`, or a `<colgroup>`         | Leaves that column out                                                 |
| `data-pd="off"`        | `<tr>`, `<thead>`, `<tbody>`                                 | Leaves those rows out                                                  |
| `data-pd="off"`        | A `<td>`, or a `<th>` in the body                            | Treats that one cell as empty                                          |
| `data-pd-palette`      | `<table>`                                                    | Picks the table's palette, ahead of the `palette` option               |
| `data-pd-legend="off"` | `<table>`, `<th>`                                            | Shades as usual but doesn't open the legend or put the header in the tab order  |

Anything you mark `data-pd="off"` is removed before the table's text leaves
the page. It isn't sent to your endpoint, so it can't reach the model, and it
isn't shaded. Use it for a column you'd rather not share, such as an internal
cost.

Mark a totals or averages row `data-pd="off"` when it shouldn't be compared
with the rows above it. An excluded row doesn't count toward a column's
range, so a large total can't flatten the colors of the other rows. The model
usually spots these rows without help, and the attribute makes it certain.

A selector or an element still works on a table that has no `data-pd`
attribute, so `shade("table.stats", options)` behaves as before. `snapshot()`
and `unshade()` follow the same rule as `shade` when you leave the selector
out. `unshade` removes only what `shade` added, so your `data-pd` attributes
are still there afterwards.

If you only want the tables in one part of the page, pass that element as
`root`. A component can pass its own element, so two of them on a page don't
shade each other's tables.

```js
shade({ endpoint: "/api/shade", root: document.querySelector("#report") });
```

If a selector finds no tables at all, `shade` logs a warning to the console.
The usual causes are a page with no `data-pd` attribute on anything, or a
call that ran before the tables were on the page.

A header under `data-pd-legend="off"` keeps its gradient bar and its
description for screen readers, because the description is how someone who
can't see the colors learns that the column is shaded. Only the card is
turned off, so the header isn't added to the tab order either.

The palettes are `brewer`, `calm` (the default), `earth`, `vivid`, `teal` and
`colorblind`. A `data-pd-palette` value that isn't one of these is ignored.

### Letting readers pick a palette

If you want a palette picker on your site, build it from what the library
exports, so that it can't fall out of step with the colors the tables get.
`PALETTES` has a label and a one-line note for each palette, and
`paletteStops` returns the CSS colors of a palette's ramp, from its worst
end to its best.

```ts
import { PALETTES, paletteStops, type PaletteId } from "practical-data/dom";

for (const [id, { label, note }] of Object.entries(PALETTES)) {
  const button = document.createElement("button");
  button.textContent = label;
  button.title = note;
  button.style.background = `linear-gradient(90deg, ${paletteStops(id as PaletteId).join(", ")})`;
  button.addEventListener("click", () => shaded.repaint({ palette: id as PaletteId }));
  picker.append(button);
}
```

Pass `"dark"` as the second argument to get the ramp that's used on dark
backgrounds. `isPaletteId` checks a value you've saved, such as one from
`localStorage`, and `DEFAULT_PALETTE` is the one to fall back to. The script-tag
build has all of these on the `PracticalData` global, and the root entry
exports them too, for a picker you render on the server.

The model never sees an excluded column, so the column numbers in a judgment
count only the columns that were sent. If you save judgments and reuse them
with `shade(target, { judgment })`, make a new judgment after you add or
remove `data-pd="off"` on a column or a row. Otherwise the saved judgment
describes a table with a different shape, and the colors land on the wrong
cells.

### If you don't use a bundler

There's a single-file build that defines a `PracticalData` global. It's 13.8 kB
gzipped. You still need the server route.

```html
<script src="https://your.cdn/practical-data.global.js"></script>
<script>
  PracticalData.shade({ endpoint: "/api/shade" });
</script>
```

That call shades the tables that have a `data-pd` attribute. Pass a selector
first, as in `PracticalData.shade("table", options)`, to shade tables you
haven't marked.

### If you'd rather not run any script on the page

You can do the whole thing on the server. `judge` takes a table as plain
data and `cellStyles` gives you back a color for each cell, which you write
into your HTML however you normally would.

```ts
import { cellStyles, jev, judge } from "practical-data";

const table = {
  title: "Laptops compared",
  headers: ["Model", "Price", "Battery life"],
  rows: [
    ["Aero 13", "$1,299", "18 h"],
    ["Brick 15", "$749", "7 h"],
    ["Cirrus 14", "$999", "12 h"],
  ],
};

const judgment = await judge(table, { model: jev(process.env.TYPESAFE_API_KEY) });
const styles = cellStyles(table, judgment.tables[0], { background: "#ffffff", text: "#1d1c1a" });
// styles[row][column] is { background, color? }, or null for a cell that isn't shaded.
```

A few things to know about doing it this way:

- Pass cells the way the page displays them, such as `"$1,299"` or `"18 h"`.
  Plain numbers work, but the unit in the text is a useful hint for the model.
- The judgment is plain JSON. If you save it alongside your data, you only
  pay for each table once.
- The server has no idea whether the reader is in dark mode. If your site has
  both themes, call `cellStyles` once with each theme's colors and combine the
  results with CSS `light-dark()`. [`examples/serve.ts`](examples/serve.ts)
  shows how.
- The `background` and `text` options have to be hex, `rgb()` or `hsl()`
  colors, in any syntax CSS gives those three. Named colors and other
  functions, such as `oklch()`, throw a `TypeError`.

## The three entry points

| Import                  | Where it runs                          | What's in it                                  |
| ----------------------- | -------------------------------------- | --------------------------------------------- |
| `practical-data`        | Node, Workers, build scripts           | `judge`, `cellStyles`, `jev`, the palettes    |
| `practical-data/server` | Anything with `Request` and `Response` | `createHandler`, `memoryCache`                |
| `practical-data/dom`    | The browser                            | `shade`, `unshade`, `snapshot`, the palettes  |

## Keeping the endpoint from being abused

The route you set up is reachable by anyone, and each call to the model
costs you a little money. So the handler turns away requests it can tell are
wrong before it calls the model.

| Request                                                                             | Response |
| ----------------------------------------------------------------------------------- | -------- |
| Comes from an origin that isn't in `allowOrigin`, if you set one                    | 403      |
| Isn't a POST or an OPTIONS                                                          | 405      |
| Has a body that isn't JSON, or isn't a list of tables                               | 400      |
| Is bigger than 2 MB, 20 tables, 1,000 rows, 60 columns, or 300 characters in a cell | 413      |
| Is fine, but the model call fails                                                   | 502      |

You can change those sizes with the `limits` option. A 400 says which field
was wrong. A 502 says what kind of failure it was but doesn't pass along the
provider's error message, since that message can quote the request.

Two things the handler doesn't do for you:

- It has no rate limiting. Use what your host provides.
- `memoryCache()` forgets everything when the process restarts, which on
  Workers is often. The same table always produces the same request, so a
  cache backed by a key-value store will answer repeat visits without calling
  the model. To write one, implement the two-method `AnswerCache` interface.

## What gets sent to the model

For each table, the model provider receives the title, the column headers, a
sample of values from each column, the distinct labels in label columns, and
the first and last two rows. It goes straight from your server to the
provider, using your key. None of it goes to practicaldata.dev.

A table, column, row or cell that you mark `data-pd="off"` is left out before
the browser sends anything, so your endpoint never receives it either.

## Known limitations

- A table needs at least 3 rows and 2 columns, or it's skipped.
- `shade` looks at the table once. If rows are added later, call it again.
- Nothing repaints on its own when your theme changes. Call `repaint` on
  what `shade` returned.
- The legend can cover the first few rows of its own column while it's open.
- If you judge a table from data but your HTML arranges it differently (merged
  cells, an extra header row), the colors won't line up with the right cells.
  In that case use the endpoint, which reads the table from the page itself.

## Finding your way around the code

A table passes through four steps, and each has a folder in `src`. A folder
only imports from the ones above it in this list.

| Folder       | What it does                                                              |
| ------------ | ------------------------------------------------------------------------- |
| `src/read/`  | Parses cell text into numbers and dates and summarizes each column        |
| `src/judge/` | Writes the questions, calls the model, and turns answers into a judgment  |
| `src/color/` | Turns a judgment into a color for each cell, plus the legend text         |
| `src/dom/`   | Reads tables out of the page and applies styles that can be removed again |

`src/index.ts`, `src/server.ts` and `src/dom.ts` are the three entry points.

If you want to read some of it, these are the files I'd start with:

- [`src/judge/questions.ts`](src/judge/questions.ts) has every question the
  model gets asked.
- [`src/judge/judge.ts`](src/judge/judge.ts) has the thresholds for acting on
  the model's answers, in `DEFAULT_POLICY`.
- [`src/color/color.ts`](src/color/color.ts) is the color math, in under 200
  lines.
- [`src/dom/extract.ts`](src/dom/extract.ts) deals with tables as they
  appear on real pages, with spanning cells, repeated header rows and
  footnote marks.

## How this relates to the extension

The code in `read`, `judge` and `color` began as a copy of the extension's
[`src/core`](../src/core) and [`src/decide`](../src/decide). The main
difference is that the extension uses D3 for its color scales and this
package does the same math itself, which is most of why the browser build is
13.8 kB gzipped rather than 28. The build fails if it goes over 14.

For now there are two copies, and `npm run parity` checks that they still
agree. It runs both over the 61 corpus pages in `fixtures/` and compares the
judgments, then compares about 30,000 cell colors across every palette. I'd
like the extension to use this code directly at some point.

Some extension features aren't here because a site owner doesn't need them.
Those are the range slider in the legend, the free hosted endpoint, and
support for Cloudflare's Clef model.

## Working on it

Install from the repository root, then run things from this folder.

```
npm install           # in the repository root
cd library
npm run check         # types, boundaries, tests, build, package contents, the example page in Chromium, parity
npm test              # the unit tests, which take under a second
npm run example       # http://localhost:4173 (needs TYPESAFE_API_KEY)
```

The tests don't need an API key. Model answers are recorded in
`test/recordings` and replayed. If you write a test that asks the model
something new, run it once with `TYPESAFE_API_KEY` set and it will record the
answer. Without a key, that test fails.

`npm run boundaries` fails when a file in `src` imports against the folder
order above, or when `index.ts` or `server.ts` can reach browser code.
`npm run pack:check` fails when the package npm would publish is missing a
file that `exports` names, or holds anything besides `dist` and the documents.

## Credits

- [ColorBrewer](https://colorbrewer2.org) by Cynthia Brewer, for four of the
  color schemes
- [D3](https://d3js.org) by Mike Bostock, whose color arithmetic this follows
  so that the library and the extension produce identical colors

Details are in [NOTICE.md](NOTICE.md). The license is MIT.
