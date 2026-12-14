import { readSettings } from "#lib/settings.ts";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = ({ cookies }) => ({ settings: readSettings((name) => cookies.get(name)) });
