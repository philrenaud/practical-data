// Shades the tables that have a `data-pd` attribute and wires up the three
// controls. This is plain script, with no build step. `PracticalData` is the
// global that practical-data.global.js defines.

/* global PracticalData */

const ENDPOINT = "/api/shade";

const { DEFAULT_PALETTE, PALETTES, isPaletteId, paletteStops } = PracticalData;

// The colors of a palette's swatch, from the library's own ramps. Each stop
// is a light and dark pair, so the swatch follows the page's `color-scheme`.
const swatch = (id) => {
  const dark = paletteStops(id, "dark");
  return paletteStops(id)
    .map((light, i) => `light-dark(${light}, ${dark[i]})`)
    .join(", ");
};

const root = document.documentElement;
const form = document.querySelector("#controls");
const status = document.querySelector("#status");

const saved = localStorage.getItem("mbt-palette");
const settings = {
  shading: localStorage.getItem("mbt-shading") !== "off",
  palette: isPaletteId(saved) ? saved : DEFAULT_PALETTE,
  theme: localStorage.getItem("mbt-theme") ?? "auto",
};

document.querySelector("#swatches").innerHTML = Object.entries(PALETTES)
  .map(
    ([id, { label, note }]) =>
      `<label title="${note}"><input type="radio" name="palette" value="${id}" />` +
      `<span class="chip" style="background: linear-gradient(90deg, ${swatch(id)})"></span>` +
      `<span class="name">${label}</span></label>`,
  )
  .join("");

form.elements.shading.checked = settings.shading;
form.elements.palette.value = settings.palette;
form.elements.theme.value = settings.theme;

const say = (text, state = "ok") => {
  status.textContent = text;
  status.dataset.state = state;
};

// What the last `shade` call returned: the judgment, and `repaint` and
// `unshade` for the tables it shaded. A judgment does not depend on the
// palette or the theme, so the server is asked once for each page view.
let shaded = null;
// True while the tables carry that call's shading.
let showing = false;
// The palette the tables were last painted with.
let painted = settings.palette;

const columns = () => shaded.judgment.tables.reduce((n, t) => n + t.encodings.length, 0);

// A sentence for the status line after the picker changed, when a table on
// the page names its own palette. The library reads `data-pd-palette` ahead
// of the `palette` option, so the picker does not change that table.
const pinned = () => {
  const count = shaded.tables.filter((table) => isPaletteId(table.dataset.pdPalette)).length;
  if (count === 0) return "";
  return count === 1
    ? " One table names its own palette in its markup, so it kept that one."
    : ` ${count} tables name their own palette in their markup, so they kept those.`;
};

const update = async () => {
  form.querySelector(".switch span").textContent = settings.shading ? "On" : "Off";
  if (!settings.shading) {
    shaded?.unshade();
    showing = false;
    say("Shading is off. The tables are as you wrote them.");
    return;
  }
  if (showing) {
    // The palette or the theme changed. `repaint` reads the page's colors again and makes no request.
    shaded.repaint({ palette: settings.palette });
    const picked = settings.palette !== painted;
    painted = settings.palette;
    say(
      `Repainted ${columns()} columns from the judgment this page already had. No request was made.` +
        (picked ? pinned() : ""),
    );
    return;
  }
  try {
    // Shading that was turned off and on again comes back from the judgment of the first call.
    const first = shaded === null;
    const source = first ? { endpoint: ENDPOINT } : { judgment: shaded.judgment };
    // No selector: `shade` reads the tables that have a `data-pd` attribute and no others.
    shaded = await PracticalData.shade({ ...source, palette: settings.palette });
    showing = true;
    painted = settings.palette;
    say(
      first
        ? `Shaded ${columns()} columns in ${shaded.tables.length} tables. ` +
            `The model read ${shaded.judgment.usage.inputTokens.toLocaleString("en")} tokens.`
        : `Shaded ${columns()} columns again from the judgment this page already had. No request was made.`,
    );
  } catch (error) {
    // The endpoint answers 502 when the model call fails, which is what a missing key looks like.
    say(
      `${error.message}. The Worker's log says why. Usually PD_API_KEY, or another PD_ value, is missing where it runs.`,
      "error",
    );
  }
};

// One update at a time, in the order the controls were used.
let queue = Promise.resolve();
const refresh = () => (queue = queue.then(update));

form.addEventListener("change", () => {
  settings.shading = form.elements.shading.checked;
  settings.palette = form.elements.palette.value;
  settings.theme = form.elements.theme.value;
  localStorage.setItem("mbt-shading", settings.shading ? "on" : "off");
  localStorage.setItem("mbt-palette", settings.palette);
  localStorage.setItem("mbt-theme", settings.theme);
  // The fills are blended over the page's background when they are painted,
  // so the theme has to be on the page before the repaint reads it.
  root.dataset.theme = settings.theme;
  refresh();
});
form.addEventListener("submit", (event) => event.preventDefault());

// With the theme on Auto, the page follows the system, and the fills have to
// follow the page. The library does not listen for this itself.
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (settings.theme === "auto") refresh();
});

refresh();
