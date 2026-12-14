// Shades every table on the page and wires up the three controls. This is
// plain script, with no build step. `PracticalData` is the global that
// practical-data.global.js defines.

/* global PracticalData */

const ENDPOINT = "/api/shade";
const TABLES = "table.data";

// The script-tag build does not list its palettes, so the ids are repeated
// here, with three colors of each for the picker.
const PALETTES = [
  { id: "calm", label: "Calm", stops: ["#d1495b", "var(--panel)", "#2a9d6f"] },
  { id: "brewer", label: "Brewer", stops: ["#d73027", "#fee08b", "#1a9850"] },
  { id: "earth", label: "Earth", stops: ["#c0583a", "#efe2c2", "#5b8a4e"] },
  { id: "vivid", label: "Vivid", stops: ["#ef4444", "#fcd34d", "#22c55e"] },
  { id: "teal", label: "Vermilion and teal", stops: ["#d6603b", "var(--panel)", "#1a8f9c"] },
  { id: "colorblind", label: "Red and blue", stops: ["#d73027", "#ffffbf", "#4575b4"] },
];

const root = document.documentElement;
const form = document.querySelector("#controls");
const status = document.querySelector("#status");

const settings = {
  shading: localStorage.getItem("mbt-shading") !== "off",
  palette: localStorage.getItem("mbt-palette") ?? "calm",
  theme: localStorage.getItem("mbt-theme") ?? "auto",
};

document.querySelector("#swatches").innerHTML = PALETTES.map(
  ({ id, label, stops }) =>
    `<label><input type="radio" name="palette" value="${id}" />` +
    `<span class="chip" style="background: linear-gradient(90deg, ${stops.join(", ")})"></span>` +
    `<span class="name">${label}</span></label>`,
).join("");

form.elements.shading.checked = settings.shading;
form.elements.palette.value = settings.palette;
form.elements.theme.value = settings.theme;

const say = (text, state = "ok") => {
  status.textContent = text;
  status.dataset.state = state;
};

// The judgment from the first request. A table's judgment does not depend on
// the palette or the theme, so every later repaint reuses it and the server
// is asked once for each page view.
let judgment = null;

const paint = async () => {
  form.querySelector(".switch span").textContent = settings.shading ? "On" : "Off";
  if (!settings.shading) {
    PracticalData.unshade(TABLES);
    say("Shading is off. The tables are as you wrote them.");
    return;
  }
  try {
    const source = judgment === null ? { endpoint: ENDPOINT } : { judgment };
    const shaded = await PracticalData.shade(TABLES, { ...source, palette: settings.palette });
    const columns = shaded.judgment.tables.reduce((n, t) => n + t.encodings.length, 0);
    say(
      judgment === null
        ? `Shaded ${columns} columns in ${shaded.tables.length} tables. ` +
            `The model read ${shaded.judgment.usage.inputTokens.toLocaleString("en")} tokens.`
        : `Repainted ${columns} columns from the judgment this page already had. No request was made.`,
    );
    judgment = shaded.judgment;
  } catch (error) {
    // The endpoint answers 502 when the model call fails, which is what a missing key looks like.
    say(`${error.message}. Check that TYPESAFE_API_KEY is set where the Worker runs.`, "error");
  }
};

// One repaint at a time, in the order the controls were used.
let queue = Promise.resolve();
const repaint = () => (queue = queue.then(paint));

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
  repaint();
});
form.addEventListener("submit", (event) => event.preventDefault());

// With the theme on Auto, the page follows the system, and the fills have to follow the page.
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (settings.theme === "auto") repaint();
});

repaint();
