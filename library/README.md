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
  cents. Cloudflare's Clef and the decision models on OpenRouter work too,
  and [choosing a model from config](#choosing-a-model-from-config) covers
  how to pick one.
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
import { PD_ACCOUNT_ID, PD_API_KEY, PD_MAX_QUESTIONS, PD_MODEL, PD_PROVIDER } from "$app/env/private";
import { modelFromConfig } from "practical-data";
import { createHandler, memoryCache } from "practical-data/server";

const handle = createHandler({
  model: () =>
    modelFromConfig(
      {
        provider: PD_PROVIDER,
        model: PD_MODEL,
        apiKey: PD_API_KEY,
        accountId: PD_ACCOUNT_ID,
        maxQuestions: PD_MAX_QUESTIONS,
      },
      { cache: memoryCache() },
    ),
});

export const POST = ({ request }) => handle(request);
```

`modelFromConfig` reads which provider and model to use from those values, so
you can change either one without editing this file. With only `PD_API_KEY`
set, you get Jev. It throws when a value it needs is missing, which is why
`model` is a function here. The handler calls it on the first request and
keeps the model it returns. SvelteKit imports your routes during
`vite build`, and the key usually isn't there at that point. If the key is
still missing when a request arrives, that request gets a 502, and your
server's log says which value was missing.

Only server code can import from `$app/env/private`, so the key can't end up
in the browser's bundle. SvelteKit asks you to declare each variable before
you import it, and you do that in `src/env.ts`. The `schema` function is what
lets a variable be left unset.

```ts
// src/env.ts
import { defineEnvVars } from "@sveltejs/kit/env";

const optional = (value: string | undefined) => value ?? "";

export const variables = defineEnvVars({
  PD_PROVIDER: { description: 'The provider: "jev", "clef" or "openrouter".', schema: optional },
  PD_MODEL: { description: "The provider's model name.", schema: optional },
  PD_API_KEY: { description: "The provider's key or token.", schema: optional },
  PD_ACCOUNT_ID: { description: "The Cloudflare account ID, for clef.", schema: optional },
  PD_MAX_QUESTIONS: { description: "The most questions in one request.", schema: optional },
});
```

[`examples/sveltekit`](examples/sveltekit) is a whole site built this way.

On Cloudflare Workers the key isn't available when the module loads, because
`env` only arrives with a request. Create the handler on the first request
and keep it, so that its cache lasts as long as the isolate does.

```ts
// worker.ts
import { modelFromConfig } from "practical-data";
import { createHandler, memoryCache, type Handler } from "practical-data/server";

interface Env {
  readonly PD_PROVIDER?: string;
  readonly PD_MODEL?: string;
  readonly PD_API_KEY?: string;
  readonly PD_ACCOUNT_ID?: string;
  readonly PD_MAX_QUESTIONS?: string;
}

let handle: Handler | undefined;

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    handle ??= createHandler({
      model: () =>
        modelFromConfig(
          {
            provider: env.PD_PROVIDER,
            model: env.PD_MODEL,
            apiKey: env.PD_API_KEY,
            accountId: env.PD_ACCOUNT_ID,
            maxQuestions: env.PD_MAX_QUESTIONS,
          },
          { cache: memoryCache() },
        ),
    });
    return handle(request);
  },
};
```

[`examples/static`](examples/static) has a Worker like this one that also
serves a plain HTML site.

Then the page. Put a `data-pd` attribute on each table you want shaded, and
call `shade` with the address of your route.

```html
<table data-pd>
  <!-- your rows -->
</table>
```

```ts
import { shade } from "practical-data/dom";

const { unshade } = await shade({ endpoint: "/api/shade" });
```

`shade` only reads the tables that have the attribute. [Choosing what gets
shaded in your HTML](#choosing-what-gets-shaded-in-your-html) covers leaving
out a column or a row, and shading by selector when you can't change the
markup.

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
const shaded = await shade({ endpoint: "/api/shade" });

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

Your markup says which tables get shaded and what's left out of them. When
`shade` gets no selector, it only shades tables that have a `data-pd`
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
attribute, so `shade("table.stats", options)` shades whatever the selector
matches. `snapshot()` and `unshade()` follow the same rule as `shade` when you
leave the selector out. `unshade` removes only what `shade` added, so your
`data-pd` attributes are still there afterwards.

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

### If your visitors have the extension

Some of your visitors will have the Practical Data extension installed, and
it'll try to shade the same tables your page does. Add this tag to the
page's `<head>` and the extension leaves the whole page alone.

```html
<meta name="practical-data" content="off" />
```

It's all or nothing for now. The extension skips every table on the page,
including ones you didn't shade yourself, so only add it if your page shades
everything you want shaded. Without the tag, a table can end up painted
twice, with two legends.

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

There's a single-file build that defines a `PracticalData` global. It's 15 kB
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
import { cellStyles, judge, modelFromConfig } from "practical-data";

const table = {
  title: "Laptops compared",
  headers: ["Model", "Price", "Battery life"],
  rows: [
    ["Aero 13", "$1,299", "18 h"],
    ["Brick 15", "$749", "7 h"],
    ["Cirrus 14", "$999", "12 h"],
  ],
};

const model = modelFromConfig({ apiKey: process.env.PD_API_KEY });
const judgment = await judge(table, { model });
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

## Choosing a model from config

`modelFromConfig` takes five plain values and gives you back a model. I'd
fill them from environment variables or secrets, so that the provider is
something you set where you deploy and your code never names one.

| Value          | What it is                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------- |
| `provider`     | `"jev"`, `"clef"` or `"openrouter"`. If you leave it out, you get Jev.                             |
| `model`        | The provider's model name. Jev defaults to `jev-latest` and Clef to `clef`. OpenRouter needs one.  |
| `apiKey`       | Your TypeSafe key for Jev, a Cloudflare API token for Clef, or your OpenRouter key.                |
| `accountId`    | Your Cloudflare account ID. Only Clef needs it.                                                    |
| `maxQuestions` | The most questions to send in one request. You only need it for a model that takes fewer than the default. |

The `PD_` names in the setup above are only the ones I picked for the
examples. The library doesn't read the environment itself, so you can call
your variables anything.

Every value is a string that might be missing, because that's what an
environment variable is. Spaces around a value are trimmed, an empty string
counts as not set, and `Clef` works as well as `clef`. If the provider isn't
one it knows, or the provider you chose needs a value you didn't give it,
`modelFromConfig` throws a `DecisionError` as soon as you call it, before
any request goes to the provider. The message says which value is missing.
It throws the same way for a `maxQuestions` that isn't a whole number.

The second argument takes a `cache`, as in the setup above. `PROVIDERS` is
the list of provider names, in case you want to check a setting yourself.

### Using Clef

Clef is Cloudflare's decision model, and it runs on
[Workers AI](https://developers.cloudflare.com/workers-ai/). To use it, set the provider to
`clef`, the key to an API token that's allowed to run Workers AI, and the
account ID to the account the token belongs to. The model name can be `clef`,
`clef-flash` or `clef-2`.

I'd start with Jev unless you have a reason not to. The thresholds that
decide whether to act on an answer were tuned on Jev's probabilities, and I
haven't tuned them again for Clef. The place it shows is direction, which is
the question of whether the high end or the low end of a column is the
better one. On this project's eval, Clef gets that right for 87% of columns.
When it misses, it almost always says "neither", so the column is shaded
without a good and a bad end.

Clef 2 gets direction right for 94%, but its misses are worse. On a table of
rankings, where 1 is best, it called every column higher-is-better, which
colors the table backwards. I'd stay on `clef` until that's sorted out.

Clef also takes at most 64 questions in a request, where Jev gets 200, so a
wide table means more requests.

### Using a model on OpenRouter

[OpenRouter](https://openrouter.ai) has a Decisions API that reaches decision
models from several companies with one key, so you can try a few of them
without opening an account with each. Set the provider to `openrouter`, the
key to your OpenRouter key, and the model to the model's id on OpenRouter.
There's no default model for this provider, so `modelFromConfig` throws if
you leave it out. With the variable names from the examples, the settings
look like this.

```
PD_PROVIDER=openrouter
PD_MODEL=perplexity/pplx-decider-v1.2
PD_API_KEY=sk-or-...
```

The models don't all accept the same number of questions in one request, and
OpenRouter doesn't publish their limits. The library sends 64 at a time
unless you tell it otherwise. `nace-ai/drex-max` takes 16 at most and answers
a bigger request with a 422, so for that model you'd also set
`PD_MAX_QUESTIONS=16`, which the examples pass to `modelFromConfig` as
`maxQuestions`. A smaller number means more requests for a wide table.

The library doesn't find the limit for you, and it doesn't retry with a
smaller request. When a provider turns a request down, the `DecisionError`
that `judge` rejects with has the provider's own words in its message, which
for Drex Max are "questions must be an object of 1..16 questions". The
handler in `practical-data/server` logs that message on your server. It
doesn't send it to the browser, which only gets a 502 with the reason
`bad_request`. A 402 means your OpenRouter account is out of credit, and the
message says that too.

Two things are worse than going to a provider directly. Each request passes
through OpenRouter on its way to the model, which adds time, so if the model
you want is Jev, use the `jev` provider. And the thresholds were tuned on
Jev, as the Clef section says, so every other model here is running on
settings that weren't made for it. The
[model comparison](https://practicaldata.dev/tests/models) has each model's
scores on this project's eval.

OpenRouter calls this API alpha, so it may change.

### Naming the provider in code

`jev(apiKey, options)`, `clef(accountId, apiToken, options)` and
`openrouter(apiKey, model, options)` are exported as well, and
`modelFromConfig` calls them. Use one directly when you know which provider
you want and would rather your code said so. Their options take
`maxQuestions` as a number.

```ts
import { jev } from "practical-data";
import { memoryCache } from "practical-data/server";

const model = jev(process.env.TYPESAFE_API_KEY, { model: "jev-1.14.0", cache: memoryCache() });
```

That example also pins a version of Jev. `jev-latest` moves when TypeSafe
releases a new model, and a pinned version keeps giving the same judgments.

### Using a provider the library doesn't have

Anything that fits the `DecisionModel` interface works as the `model`
option. It's an object with a `name` and one function, `evaluate`, which
takes a state and a set of questions and resolves to a probability for each
answer. The request and response types are `DecisionRequest` and
`DecisionResponse`, and [`src/judge/model.ts`](src/judge/model.ts) has the
built-in providers to copy from.

```ts
import type { DecisionModel } from "practical-data";

const mine: DecisionModel = {
  name: "my-model",
  evaluate: async (request, signal) => {
    const response = await fetch("https://models.example.com/decide", {
      method: "POST",
      body: JSON.stringify(request),
      signal,
    });
    return response.json();
  },
};
```

You'd be doing some things yourself that the built-in providers do for you.
They split large requests, retry rate limits and overloads, check each
answer against its question, and use the cache. The thresholds caveat from
the Clef section applies here too. I've only run this with decision models,
so I can't tell you how well a general chat model would do behind this
interface.

## The three entry points

| Import                  | Where it runs                          | What's in it                                  |
| ----------------------- | -------------------------------------- | --------------------------------------------- |
| `practical-data`        | Node, Workers, build scripts           | `judge`, `cellStyles`, `modelFromConfig`, `jev`, `clef`, `openrouter`, the palettes |
| `practical-data/server` | Anything with `Request` and `Response` | `createHandler`, `memoryCache`                                                      |
| `practical-data/dom`    | The browser                            | `shade`, `unshade`, `snapshot`, the palettes                                        |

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
was wrong. A 502 says what kind of failure it was, and the provider's own
message goes to your server's log. [Finding out why shading
failed](#finding-out-why-shading-failed) covers both.

Two things the handler doesn't do for you:

- It has no rate limiting. Use what your host provides.
- `memoryCache()` forgets everything when the process restarts, which on
  Workers is often. The same table always produces the same request, so a
  cache backed by a key-value store will answer repeat visits without calling
  the model. To write one, implement the two-method `AnswerCache` interface.

## Finding out why shading failed

When the model call fails, the page gets the kind of failure and your server
gets the provider's message. I split it that way because the endpoint is
public, and a provider's error can name your account or quote the table it
was sent.

On the page, `shade` rejects with a `ShadeError`. It has the HTTP `status`,
a `reason` when the model was the problem, and a `message` that says what
the reason means and tells you to look in the server's log.

```ts
import { shade, ShadeError } from "practical-data/dom";

try {
  await shade({ endpoint: "/api/shade" });
} catch (error) {
  if (error instanceof ShadeError) console.warn(error.status, error.reason, error.message);
  else throw error;
}
```

| `reason`       | What happened                                                                        |
| -------------- | ------------------------------------------------------------------------------------ |
| `auth`         | The key is missing, or the provider answered 401 or 403                              |
| `rate_limited` | The provider answered 429                                                            |
| `overloaded`   | The provider answered with a 500 or higher                                           |
| `bad_request`  | Any other refusal, such as a model name it doesn't have or an account out of credit  |
| `network`      | Your server couldn't reach the provider, or waited 20 seconds for it                 |
| `decode`       | The provider's answer wasn't one the library could read                              |

The library tries a rate limit, an overload or a network failure five times
before it gives up. `FAILURES` has a sentence for each reason, if you'd
rather write the message yourself. When `fetch` can't reach your endpoint at
all, `shade` rejects with the browser's own error and not a `ShadeError`.

On the server, the handler writes one line to `console.error` for each
failure. This is the line for a missing key.

```
practical-data: /api/shade 502 auth: The jev provider needs apiKey, the TypeSafe API key.
```

The line has the path, the status the page got, the reason and the
provider's message. The message is cut to 300 characters, and any title,
header or cell from the request is replaced with `[table text]`, because
some providers quote the request in their errors. It matches whole words
and ignores text shorter than three characters. So if one of your headers is
a word the provider also uses, such as Model, that word gets replaced too,
and a one-character cell can get through.

To send failures somewhere other than the log, pass `onError`. The handler
then calls it and doesn't log.

```ts
const handle = createHandler({
  model,
  onError: ({ status, reason, message, error }) => {
    alerts.send(`shade ${status} ${reason}: ${message}`);
  },
});
```

`message` is the same cleaned-up text as the log line has. `error` is what
was thrown, with the provider's whole message, so think about where you send
that one. You also get the `request`, and the `table` id when only one table
failed.

If one table fails and the others are judged, the response is still a 200. `judgment.failed` lists the table with
its reason, `shade` leaves it unshaded, and the server logs a line with the
status 200 and the table's id.

An error that isn't a model failure, such as a bug in a `DecisionModel` you
wrote, gets a 500 and the same kind of log line. The requests the handler
turns away with a 400, 403, 405 or 413 aren't logged, because anyone can
send those. The response says what was wrong, and `ShadeError.message`
repeats it.

If you call `judge` yourself, there's no handler in between. It rejects with
a `DecisionError` that has the `reason` and the provider's `message`. For a
table that's left out of a judgment, pass `onFailure` to get the error,
because the judgment only keeps the reason.

## What gets sent to the model

For each table, the model provider receives the title, the column headers, a
sample of values from each column, the distinct labels in label columns, and
the first and last two rows. It goes straight from your server to the
provider, using your key. None of it goes to practicaldata.dev. If the
provider is OpenRouter, it goes to OpenRouter and from there to the company
whose model you chose.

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
15 kB gzipped rather than 28. The build fails if it goes over 15, and it's
about 20 bytes under that now, so the next feature will have to make room.

For now there are two copies, and `npm run parity` checks that they still
agree. It loads the 65 corpus pages in `fixtures/` in Chromium and checks
that both read the same headers and rows from every table. Then it compares
the judgments, about 30,000 cell colors across every palette, and where every
judged value lands on its scale and its legend. I'd like the extension to use
this code directly at some point.

Some extension features aren't here because a site owner doesn't need them.
Those are the range slider in the legend and the free hosted endpoint.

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
