/**
 * Checks that the code in src keeps to the layout the README describes. Run
 * it with `npm run boundaries`. It reads the imports of every file in src and
 * fails when one of them breaks a rule:
 *
 *  - later-step: a table passes through read/, judge/, color/ and dom/ in
 *    that order, and a folder imports only from itself and the folders before
 *    it. types.ts is shared, so it imports from none of them.
 *  - entry-point: index.ts, server.ts and dom.ts sit on top. Nothing in a
 *    folder imports them.
 *  - dom-only: read/, judge/, color/ and types.ts run without a browser, so
 *    they import nothing from dom/ and not dom.ts.
 *  - reaches-dom: index.ts and server.ts run without a browser, so no chain
 *    of imports leads from them to dom/ or dom.ts.
 *  - outside-src, missing, unplaced: an import stays inside src and names a
 *    file that exists, and every file is in a folder or is a known file.
 *
 * A type-only import counts the same as any other. Packages and `node:`
 * modules are not checked.
 */
import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";

/** The steps a table passes through, in order. Each is a folder in src. */
const STEPS = ["read", "judge", "color", "dom"] as const;
/** The file every step shares. */
const SHARED = "types.ts";
/** The entry points and whether each needs a browser. */
const ENTRIES: Readonly<Record<string, { readonly browser: boolean }>> = {
  "index.ts": { browser: false },
  "server.ts": { browser: false },
  "dom.ts": { browser: true },
};
/** The step and the entry point that need a browser. */
const DOM_STEP = "dom";
const DOM_ENTRY = "dom.ts";

/**
 * Imports that break a rule and are allowed anyway. Each one needs a reason.
 * An entry that no longer matches an import fails the check, so the list
 * cannot outlive the code it excuses. It is empty and should stay that way.
 */
const EXCEPTIONS: readonly Exception[] = [];

/** A file in src. The path is relative to src and uses forward slashes. */
export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

/** An import that is allowed to break the rules. Both paths are relative to src. */
export interface Exception {
  readonly file: string;
  readonly imports: string;
  readonly why: string;
}

export type Rule =
  | "later-step"
  | "entry-point"
  | "dom-only"
  | "reaches-dom"
  | "outside-src"
  | "missing"
  | "unplaced"
  | "stale-exception";

export interface Violation {
  readonly file: string;
  /** The import as written, or null when the rule is about the file itself. */
  readonly specifier: string | null;
  readonly rule: Rule;
  readonly message: string;
}

/** Where a file sits. A higher rank is nearer the top. */
type Place =
  | { readonly kind: "shared"; readonly rank: 0; readonly name: string }
  | { readonly kind: "step"; readonly rank: number; readonly name: string }
  | { readonly kind: "entry"; readonly rank: number; readonly name: string };

const placeOf = (path: string): Place | undefined => {
  if (path === SHARED) return { kind: "shared", rank: 0, name: path };
  if (path in ENTRIES) return { kind: "entry", rank: STEPS.length + 1, name: path };
  const step = STEPS.findIndex((name) => path.startsWith(`${name}/`));
  return step < 0 ? undefined : { kind: "step", rank: step + 1, name: `${STEPS[step]}/` };
};

const needsBrowser = (path: string): boolean => path === DOM_ENTRY || path.startsWith(`${DOM_STEP}/`);

const COMMENT_OR_STRING = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`/g;
const IMPORT = /\b(?:import|export)\b(?:(?:[^"'`;()]*?\bfrom\b)?\s*|\s*\(\s*)["']([^"']+)["']/g;

/**
 * Returns the module specifiers a source file imports, in order: `import`,
 * `import type`, `export ... from` and `import()` of a literal.
 *
 * It matches text and does not parse. Comments and template literals are
 * dropped first. A regular expression literal with a quote in it can hide an
 * import on the same line.
 */
export const findImports = (text: string): string[] => {
  const code = text.replace(COMMENT_OR_STRING, (match) =>
    match.startsWith("/") ? " " : match.startsWith("`") ? "``" : match,
  );
  return [...code.matchAll(IMPORT)].flatMap((match) => match[1] ?? []);
};

/** A relative import, with the path it names. The path is null when it leaves src. */
interface Edge {
  readonly specifier: string;
  readonly target: string | null;
}

const edgesOf = (file: SourceFile): Edge[] =>
  findImports(file.text)
    .filter((specifier) => specifier.startsWith("."))
    .map((specifier) => {
      const target = posix.normalize(posix.join(posix.dirname(file.path), specifier));
      return { specifier, target: target.startsWith("..") ? null : target };
    });

/** Returns the rules one import breaks. */
const judgeEdge = (file: string, from: Place, edge: Edge, paths: ReadonlySet<string>): Violation[] => {
  const broke = (rule: Rule, message: string): Violation => ({ file, specifier: edge.specifier, rule, message });
  if (edge.target === null) return [broke("outside-src", "an import cannot leave src")];
  if (!paths.has(edge.target)) return [broke("missing", `there is no src/${edge.target}`)];
  const to = placeOf(edge.target);
  // The target is reported as unplaced on its own.
  if (to === undefined) return [];
  const found: Violation[] = [];
  if (from.kind !== "entry" && !needsBrowser(file) && needsBrowser(edge.target)) {
    found.push(broke("dom-only", `${from.name} has to run without a browser, so it cannot import DOM code`));
  }
  if (from.kind !== "entry" && to.kind === "entry") {
    found.push(broke("entry-point", `${to.name} is an entry point, and nothing under it imports it`));
  } else if (to.rank > from.rank) {
    const reason = from.kind === "shared" ? "is shared by every step" : `comes before ${to.name}`;
    found.push(broke("later-step", `${from.name} ${reason}, so it cannot import from it`));
  }
  return found;
};

/** Returns the shortest chain of imports from a file to DOM code, or undefined. */
const chainToDom = (start: string, graph: ReadonlyMap<string, readonly string[]>): string[] | undefined => {
  const cameFrom = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
    if (needsBrowser(path)) {
      const chain: string[] = [];
      for (let at: string | null = path; at !== null; at = cameFrom.get(at) ?? null) chain.unshift(at);
      return chain;
    }
    for (const next of graph.get(path) ?? []) {
      if (cameFrom.has(next)) continue;
      cameFrom.set(next, path);
      queue.push(next);
    }
  }
  return undefined;
};

/**
 * Returns every broken rule in a set of source files, in a stable order.
 *
 * An exception silences the rules about one import. It does not silence
 * reaches-dom, which is about a whole chain.
 */
export const check = (files: readonly SourceFile[], exceptions: readonly Exception[] = []): Violation[] => {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const paths = new Set(sorted.map((file) => file.path));
  const edges = new Map(sorted.map((file) => [file.path, edgesOf(file)]));
  const used = new Set<Exception>();

  const direct = sorted.flatMap((file): Violation[] => {
    const from = placeOf(file.path);
    if (from === undefined) {
      const message = `src/${file.path} is in none of ${STEPS.map((step) => `${step}/`).join(", ")} and is not a known file`;
      return [{ file: file.path, specifier: null, rule: "unplaced", message }];
    }
    return (edges.get(file.path) ?? []).flatMap((edge) => {
      const found = judgeEdge(file.path, from, edge, paths);
      const excused = exceptions.find((allowed) => allowed.file === file.path && allowed.imports === edge.target);
      if (found.length === 0 || excused === undefined) return found;
      used.add(excused);
      return [];
    });
  });

  const graph = new Map(
    [...edges].map(([path, list]) => [path, list.flatMap((edge) => (edge.target === null ? [] : edge.target))]),
  );
  const chains = Object.entries(ENTRIES)
    .filter(([entry, { browser }]) => !browser && paths.has(entry))
    .flatMap(([entry]): Violation[] => {
      const chain = chainToDom(entry, graph);
      if (chain === undefined) return [];
      const message = `${entry} runs without a browser but reaches DOM code: ${chain.join(" → ")}`;
      return [{ file: entry, specifier: null, rule: "reaches-dom", message }];
    });

  const stale = exceptions
    .filter((allowed) => !used.has(allowed))
    .map((allowed): Violation => ({
      file: allowed.file,
      specifier: null,
      rule: "stale-exception",
      message: `the exception for importing ${allowed.imports} excuses nothing, so remove it`,
    }));

  return [...direct, ...chains, ...stale];
};

/** Reads every TypeScript file under a folder. */
const readSources = (root: string): SourceFile[] =>
  readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts"))
    .map((path) => ({ path: path.split("\\").join("/"), text: readFileSync(`${root}/${path}`, "utf8") }));

if (import.meta.main) {
  const files = readSources(fileURLToPath(new URL("../src", import.meta.url)));
  const violations = check(files, EXCEPTIONS);
  for (const { file, specifier, rule, message } of violations) {
    const what = specifier === null ? "" : ` imports "${specifier}"`;
    console.error(`✗ src/${file}${what}\n  ${message} (${rule})`);
  }
  if (violations.length > 0) {
    console.error(`\n${violations.length} broken, of the rules at the top of scripts/boundaries.ts.`);
    process.exit(1);
  }
  const imports = files.reduce((count, file) => count + findImports(file.text).length, 0);
  const allowed = EXCEPTIONS.length === 0 ? "" : `, with ${EXCEPTIONS.length} allowed by exception`;
  console.log(`✓ boundaries: ${files.length} files and ${imports} imports keep to the layout${allowed}`);
}
