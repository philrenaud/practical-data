<script lang="ts">
  import { shade } from "#lib/shade.ts";
  import { KINDS } from "#lib/tests/kinds.ts";
  import { DEFAULT_PALETTE } from "../../../../../src/core/palettes.ts";
  import {
    checkCount,
    KIND_COLUMNS,
    PRICE_HEADER,
    missCount,
    type JudgedTable,
    type ModelRow,
  } from "../../../../../scripts/lib/compare.ts";

  const { data } = $props();
  const c = $derived(data.comparison);
  const table = (id: string): JudgedTable => c.tables.find((t) => t.id === id)!;
  const checks = $derived(table("checks"));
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
  /** The check page behind a header of the checks table, or undefined for the other columns. */
  const kindOf = (header: string) => {
    const kind = KIND_COLUMNS.find((k) => k.header === header)?.kind;
    return KINDS.find((k) => k.kind === kind);
  };
  const HINTS: Readonly<Record<string, string>> = {
    "All checks": "Checks passed, over every kind",
    [PRICE_HEADER]: "US dollars per million input tokens",
  };
  /** The counts behind a share in the checks table, as "579 of 581", or undefined for the other columns. */
  const counts = (m: ModelRow | undefined, col: number): string | undefined => {
    if (m === undefined) return undefined;
    if (checks.headers[col] === "All checks") return `${checkCount(m) - missCount(m)} of ${checkCount(m)}`;
    const k = KIND_COLUMNS[col - 1];
    return k === undefined ? undefined : `${m.kinds[k.kind].ok} of ${m.kinds[k.kind].total}`;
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
  Jev is the default. The extension can also use Cloudflare's Clef, and both the extension and the library can use any
  of these models that's on OpenRouter with your own key. I ran the eval behind these pages with {c.models.length} of them,
  most recently on {date}.
</p>
<p>
  Each cell is the share of checks a model got right, with the count under it. The checks come from {c.corpus.pages}
  pages, including synthetic ones this site doesn't show. The models are sorted by how many checks they got wrong.
</p>
<p>
  This is a small eval about one job, which is shading tables. For a much broader benchmark of these models and many
  more, see <a href="https://decisionbench.ai/">DecisionBench</a>.
</p>

<!--
  The cells hold only the text in fixtures/model-comparison.json, which is the
  text that was judged. The "default" tag, the model id, "not listed" and the
  counts under each share are CSS generated content, so the extractor does
  not read them. "579 of 581" in a cell's text would be read as a label.
-->
<div class="scroll-x">
  <table
    class="list models"
    aria-label={checks.title}
    use:shade={{ id: checks.id, judgment: checks.judgment, palette: DEFAULT_PALETTE, groupSizes }}
  >
    <thead>
      <tr>
        {#each checks.headers as h, i (i)}
          {@const k = kindOf(h)}
          <th scope="col" class:num={i > 0} title={HINTS[h]}
            >{#if k}<a href="/tests/checks/{k.slug}" title={k.title}>{h}</a>{:else}{h}{/if}</th
          >
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each checks.rows as r, ri (ri)}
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
                class:total={checks.headers[ci] === "All checks"}
                class:none={cell === "" && checks.headers[ci] === PRICE_HEADER}
                data-counts={counts(m, ci)}>{cell}</td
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
  Not every miss here costs the same. When a model says neutral for a column that has a better end, the column gets one
  hue and you lose a little. When it gets the direction backwards, the worst values get the good color. The last column
  is the reverse of the first, where a model picked a better end for a column that doesn't have one. Each count is out
  of the direction checks that model faced.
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
            {#if ci === 0}<th scope="row"><span class="name">{cell}</span></th>{:else}<td
                class="num"
                data-of={c.models[ri]?.kinds.polarity.total}>{cell}</td
              >{/if}
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
</div>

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
  {#each undecoded as m (m.id)}
    <li>
      {m.name} sent back answers for {m.failedTables}
      {m.failedTables === 1 ? "table" : "tables"} that the extension couldn't read. The columns in those tables count as misses.
    </li>
  {/each}
  <li>
    The prices are per million input tokens. The models don't all count tokens the same way, so two models with the same
    price can cost different amounts for the same table.
  </li>
</ul>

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
    padding-right: 8px;
    padding-left: 8px;
  }
  .models thead th {
    padding-bottom: 10px;
  }
  /* Headers wrap to two lines, so the columns are only as wide as their numbers and the table fits a laptop screen. */
  .models thead th.num {
    white-space: normal;
    min-width: 8ch;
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
  .models td[data-of]::after {
    content: " of " attr(data-of);
    font-size: 0.86em;
    letter-spacing: -0.02em;
    color: color-mix(in srgb, currentColor 55%, transparent);
  }
  .models td[data-counts]::after {
    content: attr(data-counts);
    display: block;
    font-size: 0.78em;
    letter-spacing: -0.02em;
    color: color-mix(in srgb, currentColor 55%, transparent);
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
