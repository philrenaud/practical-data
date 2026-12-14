<!--
  The reader's settings: shading on or off, the palette, and the theme. It is
  a form, so it still works on /plain, which ships no JavaScript. There the
  buttons post to /settings. Everywhere else the submit is handled here.
-->
<script lang="ts">
  import { PALETTES, paletteStops, type PaletteId } from "practical-data";
  import { getReader } from "./reader.svelte.ts";

  const reader = getReader();
  const settings = $derived(reader.settings);
  const palettes = Object.entries(PALETTES) as [PaletteId, (typeof PALETTES)[PaletteId]][];
  /**
   * A swatch's gradient, from the library's own ramps. The server renders
   * this and cannot know the reader's scheme, so each stop is a light and
   * dark pair and the browser picks a side.
   */
  const swatch = (id: PaletteId): string => {
    const dark = paletteStops(id, "dark");
    const stops = paletteStops(id).map((light, i) => `light-dark(${light}, ${dark[i]})`);
    return `linear-gradient(90deg, ${stops.join(", ")})`;
  };
  const themes = [
    ["auto", "Auto"],
    ["light", "Light"],
    ["dark", "Dark"],
  ] as const;

  const onsubmit = (event: SubmitEvent) => {
    if (!(event.submitter instanceof HTMLButtonElement)) return;
    event.preventDefault();
    reader.set(event.submitter.name, event.submitter.value);
  };
</script>

<form class="controls" method="POST" action="/settings" {onsubmit}>
  <div class="group">
    <span class="legend" id="c-shading">Shading</span>
    <button
      class="switch"
      name="shading"
      value={settings.shading ? "off" : "on"}
      role="switch"
      aria-checked={settings.shading}
      aria-labelledby="c-shading"
    >
      <span class="track"><span class="thumb"></span></span>
      <span class="state">{settings.shading ? "On" : "Off"}</span>
    </button>
  </div>

  <div class="group palette" role="group" aria-labelledby="c-palette">
    <span class="legend" id="c-palette">Palette</span>
    <div class="swatches">
      {#each palettes as [id, { label, note }] (id)}
        <button name="palette" value={id} aria-pressed={settings.palette === id} title={note}>
          <span class="chip" style:background={swatch(id)}></span>
          <span class="name">{label}</span>
        </button>
      {/each}
    </div>
  </div>

  <div class="group" role="group" aria-labelledby="c-theme">
    <span class="legend" id="c-theme">Theme</span>
    <div class="segments">
      {#each themes as [id, label] (id)}
        <button name="theme" value={id} aria-pressed={settings.theme === id}>{label}</button>
      {/each}
    </div>
  </div>
</form>
<p class="report" role="status">
  {settings.shading ? reader.report : "Shading is off. The tables are as they were written."}
</p>

<style>
  .controls {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 1rem 2.25rem;
    align-items: start;
    padding: 0.9rem 0 1rem;
    border-block: 1px solid var(--ink);
  }
  .legend {
    display: block;
    margin-bottom: 0.5rem;
    font: 600 0.68rem/1 var(--sans);
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--muted);
  }
  button {
    font: inherit;
    color: inherit;
    background: none;
    border: 0;
    padding: 0;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  .switch {
    display: inline-flex;
    align-items: center;
    gap: 0.6rem;
    min-height: 2.75rem;
    font: italic 1.05rem/1 var(--body);
  }
  .track {
    display: block;
    width: 3rem;
    height: 1.7rem;
    padding: 0.2rem;
    border: 1px solid var(--ink);
    border-radius: 1rem;
  }
  .thumb {
    display: block;
    width: 1.2rem;
    aspect-ratio: 1;
    border-radius: 50%;
    background: var(--muted);
    transition: translate 140ms ease-out;
  }
  .switch[aria-checked="true"] .track {
    background: var(--ink);
  }
  .switch[aria-checked="true"] .thumb {
    translate: 1.3rem 0;
    background: var(--paper);
  }
  .state {
    min-width: 1.8rem;
    text-align: left;
  }

  .swatches {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 0.5rem;
  }
  .swatches button {
    display: block;
    min-height: 2.75rem;
    text-align: left;
  }
  .chip {
    display: block;
    height: 0.9rem;
    border-radius: 0.45rem;
    box-shadow: 0 0 0 1px var(--rule);
  }
  .name {
    display: block;
    margin-top: 0.4rem;
    font: 0.78rem/1.15 var(--sans);
    letter-spacing: 0.02em;
    color: var(--muted);
  }
  .swatches [aria-pressed="true"] .chip {
    box-shadow:
      0 0 0 2px var(--paper),
      0 0 0 3.5px var(--ink);
  }
  .swatches [aria-pressed="true"] .name {
    color: var(--ink);
    font-weight: 600;
  }

  .segments {
    display: inline-flex;
    gap: 1.1rem;
  }
  .segments button {
    min-height: 2.75rem;
    padding: 0 0.1rem;
    font: italic 1.05rem/1 var(--body);
    color: var(--muted);
    border-bottom: 2px solid transparent;
  }
  .segments [aria-pressed="true"] {
    color: var(--ink);
    border-bottom-color: var(--accent);
  }

  .report {
    min-height: 1.4em;
    margin: 0.55rem 0 0;
    font: 0.8rem/1.4 var(--sans);
    letter-spacing: 0.01em;
    color: var(--muted);
  }

  @media (max-width: 46rem) {
    .controls {
      grid-template-columns: auto 1fr;
      gap: 0.9rem 2rem;
    }
    .palette {
      grid-column: 1 / -1;
      grid-row: 2;
    }
    .swatches {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 0.4rem 0.75rem;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .thumb {
      transition: none;
    }
  }
</style>
