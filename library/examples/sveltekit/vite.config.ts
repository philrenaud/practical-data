import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [sveltekit()],
  server: {
    port: 5391,
    strictPort: true,
    // The library is linked from ../.., outside this folder, and the browser imports its files from there.
    fs: { allow: ["../.."] },
  },
});
