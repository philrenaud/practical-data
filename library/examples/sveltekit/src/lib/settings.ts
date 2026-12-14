/**
 * The reader's three settings, and the cookies that hold them. Cookies,
 * because the server needs the settings too: it writes the theme into the
 * first response, and it renders the table on /plain.
 */
import { DEFAULT_PALETTE, isPaletteId, type PaletteId } from "practical-data";

export type Theme = "auto" | "light" | "dark";

export interface Settings {
  readonly shading: boolean;
  readonly palette: PaletteId;
  readonly theme: Theme;
}

export type SettingName = keyof Settings;

export const COOKIES = {
  shading: "tally-shading",
  palette: "tally-palette",
  theme: "tally-theme",
} as const satisfies Record<SettingName, string>;

const isTheme = (v: unknown): v is Theme => v === "auto" || v === "light" || v === "dark";

/** Reads settings from cookie values. A missing or unknown value becomes the default. */
export const readSettings = (cookie: (name: string) => string | undefined): Settings => {
  const [palette, theme] = [cookie(COOKIES.palette), cookie(COOKIES.theme)];
  return {
    shading: cookie(COOKIES.shading) !== "off",
    palette: isPaletteId(palette) ? palette : DEFAULT_PALETTE,
    theme: isTheme(theme) ? theme : "auto",
  };
};

/** Returns `settings` with one value replaced, or unchanged when `value` is not valid for `name`. */
export const withSetting = (settings: Settings, name: string, value: string): Settings => {
  if (name === "shading" && (value === "on" || value === "off")) return { ...settings, shading: value === "on" };
  if (name === "palette" && isPaletteId(value)) return { ...settings, palette: value };
  if (name === "theme" && isTheme(value)) return { ...settings, theme: value };
  return settings;
};

/** The cookie value of each setting. */
export const toCookies = (settings: Settings): Record<SettingName, string> => ({
  shading: settings.shading ? "on" : "off",
  palette: settings.palette,
  theme: settings.theme,
});

/**
 * The page's colors in each scheme, as app.css sets them. The browser reads
 * these from the page. The server cannot, so /plain passes them to
 * `cellStyles`. Change them together with `--paper` and `--ink`.
 */
export const PAGE_COLORS = {
  light: { background: "#f6f1e7", text: "#1d1a16" },
  dark: { background: "#16130f", text: "#ebe5d8" },
} as const;

/** Three colors of each palette, for the picker. The library names its palettes but does not export their colors. */
export const SWATCHES: Readonly<Record<PaletteId, readonly [string, string, string]>> = {
  calm: ["#d1495b", "var(--paper)", "#2a9d6f"],
  brewer: ["#d73027", "#fee08b", "#1a9850"],
  earth: ["#c0583a", "#efe2c2", "#5b8a4e"],
  vivid: ["#ef4444", "#fcd34d", "#22c55e"],
  teal: ["#d6603b", "var(--paper)", "#1a8f9c"],
  colorblind: ["#d73027", "#ffffbf", "#4575b4"],
};
