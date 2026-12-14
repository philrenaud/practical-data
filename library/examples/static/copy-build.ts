/**
 * Copies the script-tag build into public/, where the Worker's static assets
 * are served from. The copy is git-ignored.
 */
import { copyFile } from "node:fs/promises";

await copyFile(
  new URL("../../dist/practical-data.global.js", import.meta.url),
  new URL("./public/practical-data.global.js", import.meta.url),
);
