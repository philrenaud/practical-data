<script lang="ts">
  import DataTable from "#lib/DataTable.svelte";
  import Shaded from "#lib/Shaded.svelte";
  import { broadband, coast, league, uplands } from "#lib/data/tables.ts";
</script>

<svelte:head><title>The numbers desk | The Tally</title></svelte:head>

<Shaded>
  <article class="article">
    <p class="kicker">The numbers desk</p>
    <h1>The week in tables</h1>
    <p class="standfirst">
      Three kinds of table that have nothing in common, so that you can see what the model makes of each of them.
    </p>

    <h2>Football</h2>
    <p>
      Saltby Rovers stay top after a fourth win in a row. In a league table, most columns have an obvious good end, but
      not all of them. Every club has played fourteen games, so that column has nothing to compare and is left alone.
    </p>
    <DataTable table={league} label="Standings" shade note="Three points for a win and one for a draw." />

    <h2>The weather ahead</h2>
    <p>
      These are two separate tables that hold the same measurements. Because they are shaded together, they share one
      scale, and you can compare a cold night in the uplands with a mild one on the coast. Temperature has no better
      end, so it runs from blue to red instead of from bad to good.
    </p>
    <div class="pair wide">
      <DataTable table={coast} label="Forecast" shade off={["Day"]} />
      <DataTable table={uplands} label="Forecast" shade off={["Day"]} />
    </div>

    <div class="aside">
      <p>
        A note from the example. The Day column is left out of both tables with <code>data-pd="off"</code> on its header.
        Weekday names look like a ranked scale, and the model has shaded them as one. A column marked this way isn’t sent
        to the endpoint at all, so there is nothing for the model to get wrong.
      </p>
    </div>

    <h2>Broadband</h2>
    <p>
      Price lists are where shading earns its place, because the cheapest plan is rarely the best in any other column.
      Here you can see at a glance which provider asks for a long contract and which one had the outages.
    </p>
    <DataTable
      table={broadband}
      label="Price list"
      shade
      palette="teal"
      note="Prices after any introductory offer has ended. Outages are those lasting over an hour."
    />

    <div class="aside">
      <p>
        This table has <code>data-pd-palette="teal"</code> in its markup, which is Vermilion–teal in the picker. The library
        reads a table’s own palette ahead of the one you pick, so the picker changes the other tables on this page and leaves
        this one alone.
      </p>
    </div>
  </article>
</Shaded>
