# The SvelteKit example

This is a made-up review magazine built with SvelteKit and Svelte 5. It shows
the library the way you'd use it in an app: a server route that holds the
key, an attachment that shades tables in the browser, and one page that is
shaded entirely on the server.

## Running it

You need a key for the decision model in your shell, as `PD_API_KEY`. From
this folder:

```
npm install && npm run dev
```

With only the key set, you get TypeSafe's Jev. If you already have
`TYPESAFE_API_KEY` set from before, that still works, as long as you haven't
set `PD_PROVIDER`.

Then open http://localhost:5391. `npm run dev` builds the library first,
because this example depends on it as `"practical-data": "file:../.."` and
imports the built files from `dist`, the same ones a published package would
ship. If you change the library, run `npm run build` in `library/` and reload.

## Choosing the model

The model comes from five environment variables, which
[`src/lib/server/model.ts`](src/lib/server/model.ts) hands to
`modelFromConfig`.

| Variable           | What it is                                                                          |
| ------------------ | ----------------------------------------------------------------------------------- |
| `PD_PROVIDER`      | `jev`, `clef` or `openrouter`. Leave it unset for Jev.                              |
| `PD_MODEL`         | The model name, such as `jev-1.14.0`. Jev and Clef have a default. OpenRouter needs one. |
| `PD_API_KEY`       | Your TypeSafe key for Jev, a Cloudflare API token for Clef, or your OpenRouter key. |
| `PD_ACCOUNT_ID`    | Your Cloudflare account ID. Only Clef needs it.                                     |
| `PD_MAX_QUESTIONS` | The most questions in one request, for a model that takes fewer than the default.   |

To try Clef, start the server with
`PD_PROVIDER=clef PD_API_KEY=... PD_ACCOUNT_ID=... npm run dev`.

To try a model on OpenRouter, start it with
`PD_PROVIDER=openrouter PD_MODEL=perplexity/pplx-decider-v1.2 PD_API_KEY=... npm run dev`
and your OpenRouter key. Some models take fewer questions in a request than
the library sends. `nace-ai/drex-max` stops at 16, so it also needs
`PD_MAX_QUESTIONS=16`. The library's README has
[more on OpenRouter](../../README.md#using-a-model-on-openrouter).

`TYPESAFE_API_KEY` is only used when `PD_PROVIDER` is unset. I did that on
purpose, so that a TypeSafe key can't be sent to Cloudflare or OpenRouter
because you switched the provider and forgot the new key.

If a value is missing, the site still starts. The model is made on the first
request that needs it, so the shaded pages tell you the key is missing or
was refused, and the server's log says which value it was.

## Choosing which tables get shaded

You choose in the table's markup. `DataTable` writes a `data-pd` attribute on
a table when you give it the `shade` prop, and the attachment shades the
tables that have one. The table on `/plain` doesn't get the prop,
so the browser never reads it. That one is colored on the server instead.

`DataTable` has three more props, one for each of the library's other
attributes.

- `off={["Day"]}` puts `data-pd="off"` on that column's header. Both forecast
  tables on the numbers desk use it, because a weekday isn't a measure and the
  model has shaded that column before. The column isn't posted to the endpoint
  either.
- `summary={ownershipAverage}` adds a last row with `data-pd="off"` on its
  `<tr>`. The running costs table on the front page uses it for an average,
  which shouldn't be compared as though it were another bike.
- `palette="teal"` writes `data-pd-palette`. The broadband table has it, and
  it keeps that palette whatever you choose in the picker, because the
  library reads the attribute ahead of the `palette` option.

The library's `shade` finds `table[data-pd]` by itself when you call it with
no selector, and it looks through the whole document. An attachment is given
one element, and I wanted it to shade only the tables inside that element, so
that two `<Shaded>` blocks on a page can't take each other's tables. So the
attachment passes its element as `root`. If one call for the whole page
suits you, a plain `shade({ endpoint })` is all you need.

## Finding your way around the files

- [`src/routes/api/shade/+server.ts`](src/routes/api/shade/+server.ts) mounts
  `createHandler`. The key comes from `$app/env/private`, which only server
  code can import, so it never reaches the browser. SvelteKit 3 asks you to
  declare each variable first, and [`src/env.ts`](src/env.ts) does that. Each
  one has a `schema` that allows it to be missing, so `vite build` passes on
  a machine that has none of them.
- [`src/lib/shading.svelte.ts`](src/lib/shading.svelte.ts) is the
  attachment. It calls `shade()` for every `table[data-pd]` inside an element
  and keeps what that returns. When the palette or the theme changes, it calls
  `repaint()`, which paints from the judgment the page already has, so there
  is no second request. When the element goes away, it calls `unshade()`.
- [`src/lib/Controls.svelte`](src/lib/Controls.svelte) builds the palette
  picker from the library's `PALETTES` and `paletteStops()`, so the swatches
  show the colors the tables get.
- [`src/routes/plain/+page.server.ts`](src/routes/plain/+page.server.ts)
  calls `judge` and `cellStyles` and sends the colors as HTML. That page has
  `csr = false`, so it ships no JavaScript.
- [`src/lib/settings.ts`](src/lib/settings.ts) holds the three reader
  settings. They live in cookies so that the server can render the right
  theme and palette on the first response.

The page colors appear twice, once in `src/app.css` and once as `PAGE_COLORS`
in `settings.ts`, because the server can't read CSS and `cellStyles` needs to
know what it is blending over.
