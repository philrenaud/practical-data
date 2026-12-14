<script lang="ts">
  import { shade } from "#lib/shade.ts";
  import { KINDS } from "#lib/tests/kinds.ts";
  import { DEFAULT_PALETTE } from "../../../../../src/core/palettes.ts";
  import { KIND_COLUMNS, type JudgedTable, type ModelRow } from "../../../../../scripts/lib/compare.ts";

  const { data } = $props();
  const c = $derived(data.comparison);
  const table = (id: string): JudgedTable => c.tables.find((t) => t.id === id)!;
  const misses = $derived(table("misses"));
  const directions = $derived(table("directions"));

  /** The number of columns in each shared-scale group, which the painter needs. */
  const groupSizes = $derived.by(() => {
    const sizes = new Map<string, number>();
    for (const t of c.tables)
      for (const e of t.judgment.encodings) if (e.group !== null) sizes.set(e.group, (sizes.get(e.group) ?? 0) + 1);
    return sizes;
  });

  const VIA: Readonly<Record<ModelRow["via"], string>> = {
    typesafe: "TypeSafe",
    "workers-ai": "Workers AI",
    openrouter: "OpenRouter",
  };
  /** The check page behind a header of the misses table, or undefined for the other columns. */
  const kindOf = (header: string) => {
    const kind = KIND_COLUMNS.find((k) => k.header === header)?.kind;
    return KINDS.find((k) => k.kind === kind);
  };
  const HINTS: Readonly<Record<string, string>> = {
    Missed: "Checks missed, over every kind",
    Price: "US dollars per million input tokens",
    "This run": "The input tokens of this run at that price",
  };
  /** The passed and faced counts behind a miss count, for the cell's tooltip. */
  const tally = (m: ModelRow | undefined, col: number): string | undefined => {
    const k = KIND_COLUMNS[col - 1];
    return m === undefined || k === undefined ? undefined : `Passed ${m.kinds[k.kind].ok} of ${m.kinds[k.kind].total}`;
  };

  const date = $derived(
    new Date(`${c.generated}T12:00:00Z`).toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }),
  );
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
  Each cell is the number of checks a model missed across all {c.corpus.pages} pages of the eval, synthetic pages included.
  Hover a cell to see how many it passed out of how many it faced. The models are sorted by how many checks they missed. The
  shading on both tables is Practical Data's own, from a recorded judgment of this page.
</p>

<!--
  The cells hold only the text in fixtures/model-comparison.json, which is the
  text that was judged. The "default" tag, the model id and "not listed" are
  CSS generated content, so the extractor does not read them.
-->
<div class="scroll-x">
  <table
    class="list models"
    aria-label={misses.title}
    use:shade={{ id: misses.id, judgment: misses.judgment, palette: DEFAULT_PALETTE, groupSizes }}
  >
    <thead>
      <tr>
        {#each misses.headers as h, i (i)}
          {@const k = kindOf(h)}
          <th scope="col" class:num={i > 0} title={HINTS[h]}
            >{#if k}<a href="/tests/checks/{k.slug}" title={k.title}>{h}</a>{:else}{h}{/if}</th
          >
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each misses.rows as r, ri (ri)}
        {@const m = c.models[ri]}
        <tr>
          {#each r as cell, ci (ci)}
            {#if ci === 0}
              <th scope="row" data-id={m && `${m.id}${m.via === "openrouter" ? "" : ` · ${VIA[m.via]}`}`}
                ><span class="name" data-tag={m?.isDefault ? "default" : undefined}>{cell}</span></th
              >
            {:else}
              <td
                class="num"
                class:total={misses.headers[ci] === "Missed"}
                class:none={cell === "" && misses.headers[ci] === "Price"}
                title={tally(m, ci)}>{cell}</td
              >
            {/if}
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
</div>

<h2>When a model gets the direction wrong</h2>
<p>
  Not every miss here costs the same. When a model says neutral where I labelled a direction, the column gets one hue
  and you lose a little. When it picks the opposite direction, the worst values get the good color.
</p>
<div class="scroll-x">
  <table
    class="list models split"
    aria-label={directions.title}
    use:shade={{ id: directions.id, judgment: directions.judgment, palette: DEFAULT_PALETTE, groupSizes }}
  >
    <thead>
      <tr>
        {#each directions.headers as h, i (i)}<th scope="col" class:num={i > 0}>{h}</th>{/each}
      </tr>
    </thead>
    <tbody>
      {#each directions.rows as r, ri (ri)}
        <tr>
          {#each r as cell, ci (ci)}
            {#if ci === 0}<th scope="row"><span class="name">{cell}</span></th>{:else}<td class="num">{cell}</td>{/if}
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
</div>
{#if directions.rows.length < c.models.length}
  <p class="muted small">
    The other {c.models.length - directions.rows.length} models passed every direction check they faced.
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
  <li>I ran the Clef models through Cloudflare's CLI. The others went through OpenRouter, apart from Jev itself.</li>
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
  /* Shaded cells need room on both sides of the number. */
  .models .num {
    padding-right: 10px;
    padding-left: 10px;
  }
  .models thead th {
    padding-bottom: 10px;
  }
  .models :is(th, td):first-child {
    padding-right: 12px;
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
  .name[data-tag]::after {
    content: attr(data-tag);
    margin-left: 8px;
    padding: 1px 6px;
    border: 1px solid var(--line);
    border-radius: 999px;
    font: 500 11px var(--mono);
    color: var(--muted);
    vertical-align: 1px;
  }
  th[data-id]::after {
    content: attr(data-id);
    display: block;
    margin-top: 1px;
    font: 400 12px var(--mono);
    color: var(--faint);
  }
  .models td.num {
    vertical-align: middle;
  }
  .models td.total {
    font-weight: 600;
  }
  .models td.none::after {
    content: "not listed";
    font: 13px var(--font-text);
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
    th[data-id]::after {
      overflow-wrap: anywhere;
    }
    .split :is(thead, tbody) th:first-child {
      min-width: 96px;
    }
  }
</style>
