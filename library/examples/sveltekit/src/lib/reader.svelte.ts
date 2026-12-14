/**
 * The reader's settings as reactive state, shared through context so that
 * the controls and every shaded page see the same values.
 */
import { getContext, setContext } from "svelte";
import { MediaQuery } from "svelte/reactivity";
import { COOKIES, toCookies, withSetting, type Settings } from "./settings.ts";

const KEY = Symbol("reader");
const YEAR_S = 60 * 60 * 24 * 365;

export interface Reader {
  readonly settings: Settings;
  /** The color scheme on screen: the chosen theme, or the system's when the theme is "auto". */
  readonly scheme: "light" | "dark";
  /** What the last shading did, for the line under the controls. */
  report: string;
  /** Changes one setting, saves it in its cookie, and applies a theme to the document. */
  set(name: string, value: string): void;
}

/** Creates the state from the settings the server read, and puts it in context. Call it in the root layout. */
export const createReader = (initial: Settings): Reader => {
  let settings = $state.raw(initial);
  let report = $state("");
  const systemDark = new MediaQuery("(prefers-color-scheme: dark)");
  const reader: Reader = {
    get settings() {
      return settings;
    },
    get scheme() {
      return settings.theme === "auto" ? (systemDark.current ? "dark" : "light") : settings.theme;
    },
    get report() {
      return report;
    },
    set report(value) {
      report = value;
    },
    set(name, value) {
      settings = withSetting(settings, name, value);
      for (const [key, cookie] of Object.entries(toCookies(settings)))
        document.cookie = `${COOKIES[key as keyof Settings]}=${cookie}; Path=/; Max-Age=${YEAR_S}; SameSite=Lax`;
      // Set here and not in an effect: the shading repaints in an effect, and
      // it reads the page's colors, so the theme must already be on the page.
      document.documentElement.dataset["theme"] = settings.theme;
    },
  };
  setContext(KEY, reader);
  return reader;
};

export const getReader = (): Reader => getContext<Reader>(KEY);
