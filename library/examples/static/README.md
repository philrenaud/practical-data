# The static example

This is a made-up transit agency's website, written as plain HTML, CSS and
one script. It has no framework and no bundler, so it shows the least you
need to shade tables on a site you already have.

## Running it

You need a key for the decision model in your shell, as `PD_API_KEY`. From
this folder:

```
npm run dev
```

Then open http://localhost:8791. The command builds the library, copies the
script-tag build into `public/`, and starts `wrangler dev`.

With only the key set, you get TypeSafe's Jev. If you already have
`TYPESAFE_API_KEY` in your shell from before, `npm run dev` passes it along
as `PD_API_KEY`, as long as you haven't set `PD_PROVIDER`.

If you would rather not export the key in your shell, put it in a `.dev.vars`
file in this folder as `PD_API_KEY=...`. That file is git-ignored, and
`wrangler dev` reads it in preference to your shell. The older name doesn't
work there, so rename it if you have a `.dev.vars` from before.

## Choosing the model

The Worker reads five values and hands them to `modelFromConfig`.

| Value              | What it is                                                                          |
| ------------------ | ----------------------------------------------------------------------------------- |
| `PD_PROVIDER`      | `jev`, `clef` or `openrouter`. Leave it empty for Jev.                              |
| `PD_MODEL`         | The model name, such as `jev-1.14.0`. Jev and Clef have a default. OpenRouter needs one. |
| `PD_API_KEY`       | Your TypeSafe key for Jev, a Cloudflare API token for Clef, or your OpenRouter key. |
| `PD_ACCOUNT_ID`    | Your Cloudflare account ID. Only Clef needs it.                                     |
| `PD_MAX_QUESTIONS` | The most questions in one request, for a model that takes fewer than the default.   |

`PD_API_KEY` is a secret. The other four are ordinary `vars` in
[`wrangler.jsonc`](wrangler.jsonc), where they're empty. You can fill them in
there, or override them for one run from your shell or `.dev.vars`. To try
Clef, run `PD_PROVIDER=clef PD_API_KEY=... PD_ACCOUNT_ID=... npm run dev`.

To try a model on OpenRouter, run
`PD_PROVIDER=openrouter PD_MODEL=perplexity/pplx-decider-v1.2 PD_API_KEY=... npm run dev`
with your OpenRouter key. Some models take fewer questions in a request than
the library sends. `nace-ai/drex-max` stops at 16, so it also needs
`PD_MAX_QUESTIONS=16`. The library's README has
[more on OpenRouter](../../README.md#using-a-model-on-openrouter).

If the key is missing, the site still loads. The request to `/api/shade`
then gets a 502, the status line on the page says the key is missing or was
refused, and the terminal says which value was missing.

## Choosing which tables get shaded

The pages don't pass `shade` a selector. A table is shaded because its markup
has a `data-pd` attribute, and `site.js` calls
`PracticalData.shade({ endpoint })`, which reads the tables that have one and
no others. I did it this way so you can tell what gets sent to the model by
reading the HTML, without having to check it against a selector in a script.

The other attributes are each used once, with a note beside the table that
says what it's doing.

- On the service report, the routes table ends with a row for the whole
  network. Its `<tr>` has `data-pd="off"`, because a total sits far outside
  the range of the rows above it and would flatten their colors.
- The fleet table has `data-pd-palette="colorblind"`. The library reads that
  ahead of the `palette` option, so the palette picker doesn't change this
  table. The status line says so when you pick a palette.
- On the fares page, the stop code column has `data-pd="off"` on its `<th>`.
  A stop code is a number, and I didn't want the model to rank stations by
  it. The column isn't in what's posted to the Worker either.
- The single fares table has no `data-pd` attribute at all, so it's never
  read. You'd only need `data-pd="off"` on a table if you shade by selector
  and the selector matches a table you want left alone.

A saved judgment counts only the columns and rows that were sent. If you add
or remove a `data-pd="off"` on a page whose judgments you keep, make new
ones.

## Finding your way around the files

- [`worker.ts`](worker.ts) is the server. It mounts `createHandler` at
  `/api/shade` and hands every other request to the static files.
- [`public/index.html`](public/index.html) and
  [`public/fares.html`](public/fares.html) are the two pages. The `data-pd`
  attributes are in their table markup.
- [`public/site.js`](public/site.js) calls `PracticalData.shade()` once with
  the endpoint and keeps what it returns. When you change the palette or the
  theme, it calls `repaint()` on that, which paints from the judgment the
  page already has, so the server is only asked once for each page view. The
  palette picker is built from `PracticalData.PALETTES` and `paletteStops()`,
  so its swatches show the colors the tables get.
- [`wrangler.jsonc`](wrangler.jsonc) has an `alias` block that points
  `practical-data` at `../../dist`, because the package isn't on npm yet. On
  your own site you would install the package and delete the alias.
