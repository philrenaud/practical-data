<script lang="ts">
  import DataTable from "#lib/DataTable.svelte";
  import { jackets } from "#lib/data/tables.ts";

  const { data } = $props();
</script>

<svelte:head><title>The plain page | The Tally</title></svelte:head>

<article class="article">
  <p class="kicker">The plain page</p>
  <h1>Six rain jackets, and no JavaScript</h1>
  <p class="standfirst">
    This page ships no script at all. The server judged the table and wrote each cell’s color into the HTML before
    sending it.
  </p>

  <p class="opening">
    You’d choose this for a page that has to work everywhere, such as an email, a feed reader or a print stylesheet. The
    server calls <code>judge()</code> once, then <code>cellStyles()</code> for the light theme and again for the dark
    one, and puts the two answers in a CSS <code>light-dark()</code> value on each cell.
  </p>

  <DataTable
    table={jackets}
    label="Table 1"
    styles={data.styles}
    note="Waterproofing is the height of a column of water the fabric holds back. Weights are for a size medium."
  />

  {#if data.failed}
    <div class="aside">
      <p>
        The table is unshaded because the model call failed. The server log says why. Usually <code>PD_API_KEY</code>,
        or another <code>PD_</code> value, was missing when the server started.
      </p>
    </div>
  {/if}

  <div class="aside">
    <p>
      The controls above still work here, because they are a form. Each button posts to the server, which saves your
      choice in a cookie and renders the page again. What you give up is the legend on the column headers, because that
      needs the script.
    </p>
  </div>

  <p>
    The Pellam Stormline keeps the most water out and lets the most sweat escape, and it costs four times what the Orrin
    Drizzle does. For a short ride the Kelder Packable is the one we keep in a bag, because it weighs less than a phone
    and packs to the size of an apple.
  </p>
</article>
