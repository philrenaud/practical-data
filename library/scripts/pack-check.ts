/**
 * Checks what `npm publish` would upload. Run it with `npm run pack:check`,
 * after a build. It asks npm for the list of packed files and fails when:
 *
 *  - a path in the `exports` of package.json is not in the package, or an
 *    export has no type declarations
 *  - the package holds a test, a script, an example, a recording, a source
 *    file or anything else that is not dist/ and the documents
 *  - LICENSE, NOTICE.md or README.md is missing
 *  - a relative import in a packed file names a file that is not packed
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { findImports } from "./boundaries.ts";

/** The files outside dist/ that belong in the package. npm adds package.json itself. */
const DOCUMENTS = ["LICENSE", "NOTICE.md", "README.md"];
/** Folders and names that never belong in the package, wherever they are. */
const UNPUBLISHED = /(^|\/)(tests?|scripts|examples|recordings|fixtures|src)\/|\.test\.|\.tgz$/;

/** A file in the package. The path is relative to the package root. */
export interface PackedFile {
  readonly path: string;
  readonly text: string;
}

/** One condition of one subpath of `exports`, such as the `types` of `./dom`. */
interface Target {
  readonly subpath: string;
  readonly condition: string | null;
  readonly path: string;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Lists the files one subpath of `exports` names. Nested conditions are joined with a dot. */
const targetsOf = (subpath: string, value: unknown, condition: string | null = null): Target[] => {
  if (typeof value === "string") return [{ subpath, condition, path: value }];
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    targetsOf(subpath, inner, condition === null ? key : `${condition}.${key}`),
  );
};

const checkExport = (subpath: string, value: unknown, packed: ReadonlySet<string>): string[] => {
  const name = `exports["${subpath}"]`;
  const targets = targetsOf(subpath, value);
  const missing = targets
    .filter((target) => !packed.has(posix.normalize(target.path)))
    .map((target) => {
      const where = target.condition === null ? name : `${name}.${target.condition}`;
      return `${where} names ${target.path}, which is not in the package`;
    });
  if (!isRecord(value) || !("types" in value)) return [...missing, `${name} has no "types" condition`];
  const types = value["types"];
  return [
    ...missing,
    ...(Object.keys(value)[0] === "types" ? [] : [`${name} has to list "types" first, or TypeScript ignores it`]),
    ...(typeof types === "string" && !types.endsWith(".d.ts")
      ? [`${name}.types names ${types}, which is not a .d.ts file`]
      : []),
  ];
};

/**
 * Returns the relative imports of a packed file that name nothing packed.
 *
 * A declaration file may import "./x.ts" or "./x.js". TypeScript reads
 * "./x.d.ts" for both.
 */
const checkImports = (file: PackedFile, packed: ReadonlySet<string>): string[] => {
  const declaration = file.path.endsWith(".d.ts");
  if (!declaration && !file.path.endsWith(".js")) return [];
  return findImports(file.text)
    .filter((specifier) => specifier.startsWith("."))
    .flatMap((specifier) => {
      const target = posix.normalize(posix.join(posix.dirname(file.path), specifier));
      const wanted = declaration ? target.replace(/\.(d\.ts|ts|js)$/, ".d.ts") : target;
      if (packed.has(wanted)) return [];
      const what = declaration ? "has no .d.ts in the package" : "is not in the package";
      return [`${file.path} imports "${specifier}", which ${what}`];
    });
};

/**
 * Returns what is wrong with a package, given the `exports` of its
 * package.json and the files npm would pack. An empty list means it is sound.
 */
export const checkPack = (exports: unknown, files: readonly PackedFile[]): string[] => {
  const packed = new Set(files.map((file) => file.path));
  const subpaths = isRecord(exports) ? Object.entries(exports) : [];
  const expected = (path: string) => path.startsWith("dist/") || path === "package.json" || DOCUMENTS.includes(path);
  return [
    ...(subpaths.length === 0 ? ["package.json has no exports"] : []),
    ...subpaths.flatMap(([subpath, value]) => checkExport(subpath, value, packed)),
    ...files
      .filter((file) => UNPUBLISHED.test(file.path) || !expected(file.path))
      .map((file) => `${file.path} should not be published`),
    ...DOCUMENTS.filter((path) => !packed.has(path)).map((path) => `${path} is not in the package`),
    ...files.flatMap((file) => checkImports(file, packed)),
  ];
};

/** What `npm pack --dry-run --json` reports for a package. */
interface PackReport {
  readonly files: readonly { readonly path: string }[];
  readonly size: number;
  readonly unpackedSize: number;
}

const isPackReport = (value: unknown): value is PackReport =>
  isRecord(value) &&
  typeof value["size"] === "number" &&
  typeof value["unpackedSize"] === "number" &&
  Array.isArray(value["files"]) &&
  value["files"].every((file: unknown) => isRecord(file) && typeof file["path"] === "string");

if (import.meta.main) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  if (!existsSync(`${root}dist/index.js`)) {
    console.error("There is no dist/ to check. Run `npm run build` first.");
    process.exit(1);
  }
  const reports: unknown = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: root, encoding: "utf8" }),
  );
  const report: unknown = Array.isArray(reports) ? reports[0] : undefined;
  if (!isPackReport(report)) throw new Error("npm pack --json did not report a list of files.");

  const manifest: unknown = JSON.parse(readFileSync(`${root}package.json`, "utf8"));
  const exports = isRecord(manifest) ? manifest["exports"] : undefined;
  const files = report.files.map(({ path }) => ({ path, text: readFileSync(`${root}${path}`, "utf8") }));
  const problems = checkPack(exports, files);
  for (const problem of problems) console.error(`✗ ${problem}`);
  if (problems.length > 0) process.exit(1);

  const kB = (bytes: number) => `${(bytes / 1000).toFixed(1)} kB`;
  const entries = isRecord(exports) ? Object.keys(exports).length : 0;
  console.log(
    `✓ pack: ${files.length} files, ${kB(report.size)} packed and ${kB(report.unpackedSize)} unpacked, ` +
      `with types for all ${entries} entry points`,
  );
}
