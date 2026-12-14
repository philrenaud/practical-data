<script lang="ts">
  import { KINDS } from "#lib/tests/kinds.ts";
  import type { CheckKind } from "#lib/tests/types.ts";
  import type { ModelRow } from "../../../../../scripts/lib/compare.ts";

  const { data } = $props();
  const c = $derived(data.comparison);

  /** Column headers. The full titles in KINDS are too long for a table of nine columns. */
  const SHORT: Readonly<Record<CheckKind, string>> = {
    detect: "Shade",
    polarity: "Direction",
    transform: "Log",
    order: "Labels",
    aggregates: "Totals",
    shared: "Shared",
    orientation: "Rows",
  };
  const VIA: Readonly<Record<ModelRow["via"], string>> = {
    typesafe: "TypeSafe",
    "workers-ai": "Workers AI",
    openrouter: "OpenRouter",
  };

  const misses = (m: ModelRow) => Object.values(m.kinds).reduce((n, k) => n + k.total - k.ok, 0);
  const price = (m: ModelRow) =>
    m.pricePerMTok === null
      ? "not listed"
      : m.pricePerMTok === 0
        ? "free"
        : `$${m.pricePerMTok.toFixed(m.pricePerMTok >= 0.1 ? 2 : 3)}`;
  /** The cost of the run's input tokens at the listed price, or an empty string with no price. */
  const cost = (m: ModelRow) =>
    m.pricePerMTok === null || m.pricePerMTok === 0 ? "" : `$${((m.inputTokens * m.pricePerMTok) / 1e6).toFixed(2)}`;
  const date = $derived(
    new Date(`${c.generated}T12:00:00Z`).toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }),
  );

  const wrong = (m: ModelRow) => m.polarityMisses.neutral + m.polarityMisses.opposite + m.polarityMisses.unexpected;
  const withWrong = $derived(c.models.filter((m) => wrong(m) > 0));
  const undecoded = $derived(c.models.filter((m) => m.failedTables > 0));
</script>

<svelte:head>
  <title>Comparing models · Tests · Practical Data</title>
  <meta
    name="description"
    content="How {c.models
      .length} decision models score on Practical Data's own eval, by kind of check, with their prices."
  />
</svelte:head>

<h1>Comparing decision models</h1>
<p class="lede-docs">
  Jev is the default, but the extension can put the same questions to other decision models. On {date} I ran the eval behind
  these pages with {c.models.length} of them.
</p>
<p>
  Each cell is the checks a model passed out of the checks it faced, across all {c.corpus.pages} pages of the eval. That includes
  the synthetic pages this site doesn't show, so Jev's numbers here are a little bigger than the ones in the navigation. The
  models are sorted by how many checks they missed.
</p>

<div class="scroll-x">
  <table class="list models">
    <thead>
      <tr>
        <th scope="col">Model</th>
        {#each KINDS as k (k.kind)}
          <th scope="col" class="num"><a href="/tests/checks/{k.slug}" title={k.title}>{SHORT[k.kind]}</a></th>
        {/each}
        <th scope="col" class="num">Missed</th>
        <th scope="col" class="num" title="US dollars per million input tokens">Price</th>
        <th scope="col" class="num" title="The input tokens of this run at that price">This run</th>
      </tr>
    </thead>
    <tbody>
      {#each c.models as m (m.id)}
        <tr>
          <th scope="row">
            <span class="name">{m.name}</span>{#if m.isDefault}<span class="tag">default</span>{/if}
            <span class="id">{m.id}{m.via === "openrouter" ? "" : ` · ${VIA[m.via]}`}</span>
          </th>
          {#each KINDS as k (k.kind)}
            {@const t = m.kinds[k.kind]}
            <td class="num" class:bad={t.ok < t.total}>{t.ok}/{t.total}</td>
          {/each}
          <td class="num total">{misses(m)}</td>
          <td class="num" class:quiet={m.pricePerMTok === null}>{price(m)}</td>
          <td class="num">{cost(m)}</td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>

<h2>How the direction misses went wrong</h2>
<p>
  A wrong direction isn't always equally bad. When a model says neutral where I labelled a direction, the column gets
  one hue and you lose a little. When it picks the opposite direction, the worst values get the good color.
</p>
<div class="scroll-x">
  <table class="list models split">
    <thead>
      <tr>
        <th scope="col">Model</th>
        <th scope="col" class="num">Said neutral</th>
        <th scope="col" class="num">Opposite direction</th>
        <th scope="col" class="num">Direction where I labelled neutral</th>
      </tr>
    </thead>
    <tbody>
      {#each withWrong as m (m.id)}
        <tr>
          <th scope="row"><span class="name">{m.name}</span></th>
          <td class="num" class:zero={m.polarityMisses.neutral === 0}>{m.polarityMisses.neutral}</td>
          <td class="num" class:zero={m.polarityMisses.opposite === 0} class:worse={m.polarityMisses.opposite > 0}
            >{m.polarityMisses.opposite}</td
          >
          <td class="num" class:zero={m.polarityMisses.unexpected === 0}>{m.polarityMisses.unexpected}</td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>
{#if withWrong.length < c.models.length}
  <p class="muted small">
    The other {c.models.length - withWrong.length} models passed every direction check they faced.
  </p>
{/if}

<h2>Caveats</h2>
<ul class="caveats">
  <li>
    I tuned the thresholds on Jev's answers, so every other model is being scored on Jev's settings. Some of them would
    likely do better with thresholds of their own.
  </li>
  <li>
    The totals differ between models because some checks only exist once a column is shaded. A model that shades fewer
    of the labelled columns faces fewer direction checks.
  </li>
  <li>
    I ran the Clef models through Cloudflare's CLI on a free account. The others went through OpenRouter, apart from Jev
    itself.
  </li>
  {#each undecoded as m (m.id)}
    <li>
      {m.name} sent back answers for {m.failedTables}
      {m.failedTables === 1 ? "table" : "tables"} that the extension couldn't read. The columns in those tables count as misses.
    </li>
  {/each}
  <li>
    The prices are per million input tokens. The models don't count tokens the same way, so the last column is what this
    run's input adds up to at each price.
  </li>
</ul>

{#if c.failed.length > 0}
  <p class="muted small">
    I couldn't run {c.failed.length === 1 ? "one model" : `${c.failed.length} models`}.
    {#each c.failed as f (f.id)}
      <b>{f.name}</b>: {f.reason}{" "}
    {/each}
  </p>
{/if}
<p class="muted small">
  To add a model, run <code>npm run eval -- --provider openrouter --model &lt;id&gt;</code> and then
  <code>npm run models:compare</code>.
</p>

<style>
  .models {
    min-width: 800px;
    margin-top: 28px;
  }
  .models thead th {
    vertical-align: bottom;
  }
  .models thead a {
    color: inherit;
    text-decoration: none;
  }
  .models thead a:hover {
    color: var(--ink);
    text-decoration: underline;
  }
  .models .num {
    padding-right: 0;
    padding-left: 14px;
  }
  .models :is(th, td):first-child {
    padding-right: 4px;
  }
  /* The model column stays in view while the scores scroll sideways. */
  .models :is(thead, tbody) th:first-child {
    position: sticky;
    left: 0;
    z-index: 1;
    background: var(--bg);
    white-space: nowrap;
  }
  .name {
    font-weight: 600;
  }
  .tag {
    margin-left: 8px;
    padding: 1px 6px;
    border: 1px solid var(--line);
    border-radius: 999px;
    font: 500 11px var(--mono);
    color: var(--muted);
    vertical-align: 1px;
  }
  .id {
    display: block;
    margin-top: 1px;
    font: 400 12px var(--mono);
    color: var(--faint);
  }
  .models td.num {
    color: var(--muted);
  }
  .models td.bad {
    color: var(--known);
  }
  .models td.total {
    color: var(--ink);
    font-weight: 600;
  }
  .models td.quiet {
    font-family: inherit;
    color: var(--faint);
  }
  .split {
    min-width: 0;
    max-width: 720px;
    margin-top: 16px;
  }
  .split thead th {
    white-space: normal;
  }
  .split td.zero {
    color: var(--faint);
  }
  .split td.worse {
    color: var(--fail);
    font-weight: 600;
  }
  .caveats {
    margin: 0;
    padding-left: 1.2em;
    display: grid;
    gap: 8px;
    max-width: 70ch;
  }
  .small {
    font-size: 14px;
    margin-top: 24px;
  }
  .small + .small {
    margin-top: 8px;
  }
  .small b {
    color: var(--ink);
    font-weight: 600;
  }
  @media (max-width: 600px) {
    .models :is(thead, tbody) th:first-child {
      white-space: normal;
      min-width: 132px;
      max-width: 150px;
      box-shadow: 1px 0 0 var(--line);
    }
    .id {
      overflow-wrap: anywhere;
    }
    .split :is(thead, tbody) th:first-child {
      min-width: 96px;
    }
    .split .num {
      padding-left: 10px;
    }
  }
</style>
