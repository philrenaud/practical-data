<!-- The tests site shell, with the top bar and the navigation. -->
<script lang="ts">
  import "../../app.css";
  import "#lib/tests/docs.css";
  import { page } from "$app/state";
  import { KINDS } from "#lib/tests/kinds.ts";

  const { data, children } = $props();
  const here = (href: string) => (page.url.pathname === href ? "page" : undefined);
</script>

<div class="docs">
  <header class="docs-bar">
    <div class="docs-bar-inner">
      <a class="docs-brand" href="/"
        ><img src="/icon128.png" alt="" width="20" height="20" /> Practical Data <span class="crumb">/ tests</span></a
      >
      <p class="docs-run">Recorded answers from <b>{data.run.model}</b></p>
    </div>
  </header>
  <div class="docs-body">
    <nav class="docs-nav" aria-label="Tests">
      <ul>
        <li><a href="/tests" aria-current={here("/tests")}>Testing data decisions about tables</a></li>
      </ul>
      <ul>
        {#each KINDS as k (k.kind)}
          {@const t = data.totals[k.kind]}
          <li>
            <a href="/tests/checks/{k.slug}" aria-current={here(`/tests/checks/${k.slug}`)}>
              <span>{k.title}</span><span class="count" class:bad={t.ok < t.total}>{t.ok}/{t.total}</span>
            </a>
          </li>
        {/each}
      </ul>
      <ul>
        <li><a href="/tests/limitations" aria-current={here("/tests/limitations")}>Known limitations</a></li>
        <li><a href="/tests/models" aria-current={here("/tests/models")}>Comparing models</a></li>
        <li><a href="/tests/glossary" aria-current={here("/tests/glossary")}>Glossary</a></li>
        <li><a href="/tests/sites" aria-current={here("/tests/sites")}>Sites to test against</a></li>
        <li>
          <a href="/tests/units" aria-current={here("/tests/units")}
            ><span>Unit tests & parsing</span><span class="count" class:bad={!data.unitsOk}>{data.unitCount}</span></a
          >
        </li>
      </ul>
    </nav>
    <main class="docs-main">
      {@render children()}
    </main>
  </div>
</div>
