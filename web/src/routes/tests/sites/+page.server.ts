import { publicChecks, readIndex } from "#lib/server/tests.ts";
import { KINDS } from "#lib/tests/kinds.ts";
import { LINKED_SITES } from "#lib/tests/sites.ts";

export const load = async () => {
  const index = await readIndex();
  const checks = publicChecks(index).checks;
  const sites = index.pages
    .filter((p) => p.source !== null)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      title: p.source!.title,
      url: p.source!.url,
      rights: p.source!.rights,
      feature: p.source!.feature,
      host: new URL(p.source!.url).hostname.replace(/^www\./, ""),
      kinds: KINDS.filter((k) => checks.some((c) => c.page === p.slug && c.kind === k.kind)).map((k) => ({
        slug: k.slug,
        title: k.title,
      })),
    }));
  const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");
  const linked = LINKED_SITES.map((s) => ({ ...s, host: hostOf(s.url) }));
  return { linked, sites, featured: sites.filter((s) => s.feature !== null) };
};
