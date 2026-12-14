# The SvelteKit example

This is a made-up review magazine built with SvelteKit and Svelte 5. It shows
the library the way you'd use it in an app: a server route that holds the
key, an attachment that shades tables in the browser, and one page that is
shaded entirely on the server.

## Running it

You need `TYPESAFE_API_KEY` set in your shell. From this folder:

```
npm install && npm run dev
```

Then open http://localhost:5391. `npm run dev` builds the library first,
because this example depends on it as `"practical-data": "file:../.."` and
imports the built files from `dist`, the same ones a published package would
ship. If you change the library, run `npm run build` in `library/` and reload.

## How it fits together

- [`src/routes/api/shade/+server.ts`](src/routes/api/shade/+server.ts) mounts
  `createHandler`. The key comes from `$app/env/private`, which only server
  code can import, so it never reaches the browser. SvelteKit 3 asks you to
  declare each variable first, and [`src/env.ts`](src/env.ts) does that.
- [`src/lib/shading.svelte.ts`](src/lib/shading.svelte.ts) is the
  attachment. It calls `shade()` for every table inside an element and keeps
  what that returns. When the palette or the theme changes, it calls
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
