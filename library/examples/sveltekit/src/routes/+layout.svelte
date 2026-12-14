<script lang="ts">
  import "../app.css";
  import { page } from "$app/state";
  import Controls from "#lib/Controls.svelte";
  import { createReader } from "#lib/reader.svelte.ts";

  const { data, children } = $props();
  // The server read these from cookies, so the first render already has the
  // reader's choices. After that the browser owns them.
  // svelte-ignore state_referenced_locally
  createReader(data.settings);

  const sections = [
    ["/", "The group test"],
    ["/desk", "The numbers desk"],
    ["/plain", "The plain page"],
  ] as const;
</script>

<div class="page">
  <header class="masthead">
    <p class="dateline"><span>Issue 48</span><span>Winter</span><span>Paid for by readers</span></p>
    <a class="nameplate" href="/">The <em>Tally</em></a>
    <p class="motto">Reviews that show their working</p>
    <nav aria-label="Sections">
      <ul class="sections">
        {#each sections as [href, label] (href)}
          <li><a {href} aria-current={page.url.pathname === href ? "page" : undefined}>{label}</a></li>
        {/each}
      </ul>
    </nav>
  </header>

  <Controls />

  <main>
    {@render children()}
  </main>

  <footer class="colophon">
    <p>
      The Tally does not exist, and neither do the bikes, clubs, towns or internet providers on these pages. Every
      figure is invented. The site is an example for the <a href="https://practicaldata.dev">practical-data</a> library.
    </p>
  </footer>
</div>
