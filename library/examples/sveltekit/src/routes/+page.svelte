<script lang="ts">
  import DataTable from "#lib/DataTable.svelte";
  import Shaded from "#lib/Shaded.svelte";
  import { bikes, ownership, ownershipAverage } from "#lib/data/tables.ts";
</script>

<svelte:head><title>Eight commuter e-bikes, one wet month | The Tally</title></svelte:head>

<Shaded>
  <article class="article">
    <p class="kicker">Group test</p>
    <h1>Eight commuter <span class="nowrap">e-bikes,</span> one wet month</h1>
    <p class="standfirst">
      We rode each of them to work and back for four weeks of rain. Two were a pleasure, one was a bargain, and one
      spent a fortnight in the workshop.
    </p>
    <p class="byline">By the Tally test desk</p>

    <p class="opening">
      A commuter bike has a dull job, and the good ones do it without asking anything of you. You want to arrive dry
      enough, charge it about twice a week, and carry it up a flight of stairs without regretting the purchase. Those
      three wishes pull against each other, because range comes from a bigger battery and a bigger battery is weight.
    </p>
    <p>
      So you can’t pick the winner from one column. The table below has every figure we measured, and the shading is
      there to help you read across a row. Green is the end you’d want, whichever way that column runs.
    </p>

    <DataTable
      table={bikes}
      label="Table 1"
      shade
      note="Range is our own measurement over a 14 km mixed route, not the maker’s claim. Prices are list prices."
    />

    <div class="aside">
      <p>
        A note from the example. Nothing in this page says that a low price is good or that a long range is good. The
        table is plain markup with a <code>data-pd</code> attribute, which is what opts it in. <code>shade()</code> sent
        its text to <code>/api/shade</code>, where the model decided the direction of each column. Hover a column header
        to see what it decided, or press and hold it on a touch screen.
      </p>
    </div>

    <h2>The two we’d buy</h2>
    <p>
      The Pellam City Plus is the best bike here and it is priced like it. It was the lightest of the long-range bikes,
      it charged over a lunch break, and nothing on it needed adjusting in a month. If your budget stops well short of
      that, the Halden Commute 3 gives you most of the ride for $750 less.
    </p>
    <p>
      The Quillon Duo went furthest on a charge by a wide margin, but you pay for that range every time you lift it. At
      nearly 30 kg it is a bike for people with a garage.
    </p>

    <p class="pull">You pay for range twice: once at the till, and again on the stairs.</p>

    <h2>What it cost to keep them running</h2>
    <p>
      The purchase price is only the start. We logged every workshop visit and every part we replaced, and the cheapest
      bike to buy turned out to be the dearest to keep. The Brindlewick One spent fourteen days off the road waiting for
      a controller that had to be ordered from abroad.
    </p>

    <DataTable
      table={ownership}
      label="Table 2"
      shade
      summary={ownershipAverage}
      note="Costs over the first 3,000 km. Electricity is priced at $0.28 per kWh."
    />

    <div class="aside">
      <p>
        The last column holds words, and the model puts them in order, so Poor and Excellent sit at opposite ends. Both
        tables on this page went to the endpoint in one request. Change the palette or the theme and you’ll see them
        repaint without another one, because the page keeps the judgment.
      </p>
    </div>

    <div class="aside">
      <p>
        The last row is an average, and it shouldn’t be colored as though it were a ninth bike. Its
        <code>&lt;tr&gt;</code> has <code>data-pd="off"</code>, so the row isn’t sent to the model and doesn’t count
        toward any column’s range.
      </p>
    </div>
  </article>
</Shaded>
