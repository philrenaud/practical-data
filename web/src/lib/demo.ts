/**
 * The home page examples. Each one is a real table and the judgment that the
 * extension made for it. scripts/demo-data.ts writes them to demo/data.json.
 * The site never calls a model.
 */
import type { PageJudgment, PageSnapshot } from "../../../src/core/types.ts";
import data from "../../../demo/data.json";

export interface DemoSection {
  readonly section: {
    readonly id: string;
    readonly heading: string;
    readonly source: string;
    readonly caption: string;
    /** The tests-site page that checks this capability. */
    readonly checks: string;
  };
  readonly page: PageSnapshot;
  readonly judgment: PageJudgment;
}

export const sections = data as unknown as readonly DemoSection[];

/** Returns the number of columns in each shared-scale group of a page. */
export const groupSizes = (judgment: PageJudgment): ReadonlyMap<string, number> => {
  const sizes = new Map<string, number>();
  for (const t of judgment.tables)
    for (const e of t.encodings) if (e.group !== null) sizes.set(e.group, (sizes.get(e.group) ?? 0) + 1);
  return sizes;
};
