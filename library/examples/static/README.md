# The static example

This is a made-up transit agency's website, written as plain HTML, CSS and
one script. It has no framework and no bundler, so it shows the least you
need to shade tables on a site you already have.

## Running it

You need `TYPESAFE_API_KEY` set in your shell. From this folder:

```
npm run dev
```

Then open http://localhost:8791. The command builds the library, copies the
script-tag build into `public/`, and starts `wrangler dev`.

If you would rather not export the key in your shell, put it in a `.dev.vars`
file in this folder as `TYPESAFE_API_KEY=...`. That file is git-ignored, and
`wrangler dev` reads it in preference to your shell.

## How it fits together

- [`worker.ts`](worker.ts) is the server. It mounts `createHandler` at
  `/api/shade` and hands every other request to the static files.
- [`public/site.js`](public/site.js) calls `PracticalData.shade()` once with
  the endpoint, then keeps the judgment it gets back. Changing the palette or
  the theme repaints from that judgment, so the server is only asked once for
  each page view.
- [`wrangler.jsonc`](wrangler.jsonc) has an `alias` block that points
  `practical-data` at `../../dist`, because the package isn't on npm yet. On
  your own site you would install the package and delete the alias.

The script-tag build doesn't export the list of palettes, so `site.js` keeps
its own copy for the picker.
