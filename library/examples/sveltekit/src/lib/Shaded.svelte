<!--
  Shades every `table[data-shade]` inside it with the reader's settings, and
  reports what happened to the line under the controls.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { getReader } from "./reader.svelte.ts";
  import { shading } from "./shading.svelte.ts";

  const { children }: { children: Snippet } = $props();
  const reader = getReader();

  const options = () => ({
    on: reader.settings.shading,
    palette: reader.settings.palette,
    scheme: reader.scheme,
    onpaint: (judgment: import("practical-data/dom").Judgment, from: "endpoint" | "memory") => {
      const columns = judgment.tables.reduce((n, table) => n + table.encodings.length, 0);
      const count = `${columns} columns in ${judgment.tables.length} ${judgment.tables.length === 1 ? "table" : "tables"}`;
      reader.report =
        from === "endpoint"
          ? `Shaded ${count}. The model read ${judgment.usage.inputTokens.toLocaleString("en")} tokens.`
          : `Repainted ${count} from the judgment this page already had, without a request.`;
    },
    onerror: (error: unknown) => {
      reader.report = `${error instanceof Error ? error.message : String(error)}. The server log says why. Usually PD_API_KEY, or another PD_ value, was missing when the server started.`;
    },
  });
</script>

<div class="shaded" {@attach shading(options)}>
  {@render children()}
</div>

<style>
  .shaded {
    display: contents;
  }
</style>
