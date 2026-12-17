/**
 * Profiles the columns of a table. The code decides what a column can be
 * (numbers, a short set of labels, or free text) and computes every
 * statistic. The decision model judges only meaning. docs/decisions.md
 * explains the split.
 */
import { isWeekdayName, parseDate } from "./dates.ts";
import { isDateLike, isMissing, normalizeLabel, parseNumber, stripNoise } from "./parse.ts";
import type { NumberConvention } from "./parse.ts";
import type { TableSnapshot } from "../types.ts";

export const MAX_ORDINAL_LEVELS = 12;
const MIN_FILLED = 3;
const NUMERIC_SHARE = 0.8;

export type ColumnProfile = NumericProfile | CategoricalProfile | TextProfile;

export interface NumericProfile {
  readonly kind: "numeric";
  readonly col: number;
  readonly header: string;
  readonly values: readonly (number | null)[];
  /** Most common unit among parsed cells. */
  readonly unit: string | null;
  readonly min: number;
  readonly max: number;
  readonly distinct: number;
  /** log10(max / min) when every value is positive, else null. */
  readonly decades: number | null;
  /** True when the values are exactly 1 to n in row order, which almost always means a rank column. */
  readonly isSequence: boolean;
  /** True when every value is an integer from 1800 to 2100. */
  readonly looksLikeYears: boolean;
  /** Share of parsed values written as bounds ("≤ 272K", "65+"). */
  readonly boundShare: number;
  /** Share of parsed values written as ranges ("20–25"). A range is compared by its midpoint. */
  readonly rangeShare: number;
  /** Share of parsed values written as clock durations ("2:59"). */
  readonly durationShare: number;
  /** Original cell text at min, quartiles, and max. */
  readonly samples: readonly string[];
}

export interface CategoricalProfile {
  readonly kind: "categorical";
  readonly col: number;
  readonly header: string;
  /** The normalized label of each row. Null when the cell is missing. */
  readonly values: readonly (string | null)[];
  /** Distinct normalized labels in first-seen order. */
  readonly levels: readonly string[];
  /** Display text for each level (first occurrence). */
  readonly display: Readonly<Record<string, string>>;
}

export interface TextProfile {
  readonly kind: "text";
  readonly col: number;
  readonly header: string;
  readonly reason: string;
  /** The first five cells. Questions about other columns use them as row labels. */
  readonly samples: readonly string[];
}

const mode = <A>(xs: readonly A[]): A | undefined => {
  const counts = new Map<A, number>();
  let best: A | undefined;
  let bestCount = 0;
  for (const x of xs) {
    const c = (counts.get(x) ?? 0) + 1;
    counts.set(x, c);
    if (c > bestCount) {
      best = x;
      bestCount = c;
    }
  }
  return best;
};

/** A word that stands in for a value: "Bye", "Out", "DNP". Letters only, so "3rd" or "4 (tie)" never count. */
const STAND_IN_RE = /^\p{L}[\p{L}.']{0,11}$/u;
const MIN_STAND_IN = 2;
const STAND_IN_NUMERIC_SHARE = 0.5;

/**
 * Finds a word that a numeric column may write in place of a value. It
 * qualifies only when every filled cell that does not parse is the same short
 * word, the word repeats, and at least half the filled cells parse. Two
 * different words ("Gold", "Silver") keep the column a set of labels.
 * `confirmStandIns` then checks the rows. Returns the normalized word, or null.
 */
const standInCandidate = (cells: readonly string[], convention: NumberConvention): string | null => {
  const parsed = cells.map((c) => (isMissing(c) ? null : parseNumber(c, convention)));
  let word: string | null = null;
  let count = 0;
  let numbers = 0;
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i] ?? "";
    if (isMissing(cell)) continue;
    if (parsed[i] !== null) {
      numbers++;
      continue;
    }
    const label = normalizeLabel(cell);
    if (!STAND_IN_RE.test(label) || (word !== null && label !== word)) return null;
    word = label;
    count++;
  }
  if (word === null || count < MIN_STAND_IN || numbers < MIN_FILLED) return null;
  return numbers / (numbers + count) >= STAND_IN_NUMERIC_SHARE ? word : null;
};

/**
 * Keeps a candidate word only when another column writes the same word in
 * every row where this one does, as a fantasy roster writes "Bye" across a
 * player's points, projection and start share when the team does not play.
 * The word then marks the row's values as absent, and reads as missing, so
 * the numbers are compared as numbers instead of as labels ranked next to it.
 * A word in one column alone, such as "R" for a rookie's years of experience,
 * is a value and stays one.
 */
const confirmStandIns = (table: TableSnapshot, convention: NumberConvention): readonly (string | null)[] => {
  const label = (row: number, col: number) => normalizeLabel(table.rows[row]?.[col] ?? "");
  const candidates = table.headers.map((_, col) =>
    standInCandidate(
      table.rows.map((r) => r[col] ?? ""),
      convention,
    ),
  );
  return candidates.map((word, col) => {
    if (word === null) return null;
    const rows = table.rows.flatMap((_, i) => (label(i, col) === word ? [i] : []));
    const shared = table.headers.some((_, other) => other !== col && rows.every((i) => label(i, other) === word));
    return shared ? word : null;
  });
};

/** `display` is the cell text for samples when `cells` were rewritten, as for streaks or ranked values. */
const profileNumeric = (
  col: number,
  header: string,
  cells: readonly string[],
  convention: NumberConvention,
  display: readonly string[] = cells,
  stand: string | null = null,
): NumericProfile | null => {
  const parsed = cells.map((c) => (isMissing(c) ? null : parseNumber(c, convention)));
  const filled = cells.filter((c) => !isMissing(c) && (stand === null || normalizeLabel(c) !== stand));
  const numeric = parsed.filter((p) => p !== null);
  if (filled.length < MIN_FILLED || numeric.length / filled.length < NUMERIC_SHARE) return null;

  const values = parsed.map((p) => p?.value ?? null);
  const nums = numeric.map((p) => p.value);
  // A loop, not Math.min(...nums): spreading ~120k+ arguments throws RangeError.
  let min = Infinity;
  let max = -Infinity;
  for (const v of nums) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const sortedIdx = parsed
    .map((p, i) => [p?.value, i] as const)
    .filter((e): e is readonly [number, number] => e[0] !== undefined)
    .sort((a, b) => a[0] - b[0]);
  const at = (q: number) => sortedIdx[Math.round(q * (sortedIdx.length - 1))]?.[1] ?? 0;
  const samples = [...new Set([0, 0.25, 0.5, 0.75, 1].map(at))].map((i) => stripNoise(display[i] ?? ""));

  return {
    kind: "numeric",
    col,
    header,
    values,
    unit: mode(numeric.map((p) => p.unit)) ?? null,
    min,
    max,
    distinct: new Set(nums).size,
    decades: min > 0 ? Math.log10(max / min) : null,
    isSequence: nums.length === cells.length && nums.every((v, i) => v === i + 1),
    looksLikeYears: nums.every((v) => Number.isInteger(v) && v >= 1800 && v <= 2100),
    boundShare: numeric.filter((p) => p.bound).length / numeric.length,
    rangeShare: numeric.filter((p) => p.range !== null).length / numeric.length,
    durationShare: numeric.filter((p) => p.unit === ":").length / numeric.length,
    samples,
  };
};

const profileCategorical = (col: number, header: string, cells: readonly string[]): CategoricalProfile | string => {
  const values = cells.map((c) => (isMissing(c) ? null : normalizeLabel(c)));
  const filled = values.filter((v) => v !== null);
  // A Map treats labels such as "constructor" and "__proto__" as ordinary keys. An object does not.
  const first = new Map<string, string>();
  cells.forEach((c, i) => {
    const v = values[i];
    if (v != null && !first.has(v)) first.set(v, stripNoise(c));
  });
  const levels = [...first.keys()];
  const display: Record<string, string> = Object.fromEntries(first);
  if (filled.length < MIN_FILLED) return "too few filled cells";
  if (levels.length < 2) return "single value";
  if (levels.length > MAX_ORDINAL_LEVELS) return "too many distinct values";
  if (levels.some((l) => l.length > 32)) return "values are long text";
  // All-unique labels are names, unless the list is short enough to be a full
  // ranking (Tropical storm, Category 1 … Category 5). The model decides those.
  if (levels.length === filled.length && filled.length > 8) return "every value is unique";
  return { kind: "categorical", col, header, values, levels, display };
};

/** A win, loss, or tie streak: "W3", "L2", "3W", "5L", "T1". */
const STREAK_RE = /^(?:([WLT])\s?(\d{1,2})|(\d{1,2})\s?([WLT]))$/;
const STREAK_HEADER = /\b(?:strk|streak)\b/i;

/**
 * Reads a streak column as wins minus losses: W3 is 3, L2 is -2, and a tie
 * streak is 0. A letter after a number is also a unit ("5L" is five liters),
 * so a column is a streak column only when every filled cell has the form
 * and the column has both W and L or its header names a streak. Returns the
 * cells rewritten as signed numbers, or null.
 */
const readStreaks = (header: string, cells: readonly string[]): readonly string[] | null => {
  const letters = new Set<string>();
  let filled = 0;
  const out: string[] = [];
  for (const cell of cells) {
    if (isMissing(cell)) {
      out.push(cell);
      continue;
    }
    const m = STREAK_RE.exec(stripNoise(cell));
    if (m === null) return null;
    const letter = m[1] ?? m[4] ?? "";
    const n = Number(m[2] ?? m[3]);
    letters.add(letter);
    filled++;
    out.push(String(letter === "W" ? n : letter === "L" ? -n : 0));
  }
  if (filled < MIN_FILLED) return null;
  return (letters.has("W") && letters.has("L")) || STREAK_HEADER.test(header) ? out : null;
};

/** A value followed by an unsigned whole number in parentheses, as in "47% (9)" or "3.1 (#7)". */
const RANKED_RE = /^(.*\S)\s*\(\s*#?(\d{1,4})\s*\)$/;
const MIN_RANKED = 5;

/**
 * Reads a column whose cells give a value with its rank in parentheses, as in
 * "47% (9)". An unsigned parenthesis is often a count of something else
 * ("42 (6)" animals, of which 6 puppies), so the column counts as ranked only
 * when every filled cell has the form, every value parses, every rank is
 * from 1 to the number of rows, and the ranks follow the values: a larger
 * value never has a worse rank in one direction and a better one in the
 * other. Returns the cells with the ranks removed, or null.
 */
const readRanked = (cells: readonly string[], convention: NumberConvention): readonly string[] | null => {
  const out: string[] = [];
  const pairs: [number, number][] = [];
  for (const cell of cells) {
    if (isMissing(cell)) {
      out.push(cell);
      continue;
    }
    const m = RANKED_RE.exec(stripNoise(cell));
    const n = m?.[1] === undefined ? null : parseNumber(m[1], convention);
    const rank = Number(m?.[2]);
    if (m?.[1] === undefined || n === null || rank < 1 || rank > cells.length) return null;
    out.push(m[1]);
    pairs.push([n.value, rank]);
  }
  if (pairs.length < MIN_RANKED || new Set(pairs.map((p) => p[1])).size < 2) return null;
  let up = true;
  let down = true;
  for (const [va, ra] of pairs) {
    for (const [vb, rb] of pairs) {
      if (va > vb && ra > rb) down = false;
      if (va > vb && ra < rb) up = false;
    }
  }
  return up || down ? out : null;
};

/** A date, a clock time, or a relative time ("3 days ago", which would otherwise parse as 3 days). */
const looksLikeDate = (cell: string): boolean => isDateLike(cell) || parseDate(cell, { now: 0 }) !== null;

const LATITUDE_HEADER = /^(?:lat|latitude)$/;
const LONGITUDE_HEADER = /^(?:lon|lng|long|longitude)$/;
const COORDINATE_FRACTION_SHARE = 0.8;

/** True when a word of the header, split on anything but letters, matches `re`: "Latitude", "LAT", "y_lat (deg)". */
const headerNames = (header: string, re: RegExp): boolean =>
  header
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((w) => re.test(w));

/** True when every value is within ±`limit` and most carry a fractional part, as decimal degrees do. */
const looksLikeDegrees = (p: NumericProfile, limit: number): boolean => {
  const nums = p.values.filter((v) => v !== null);
  return (
    p.min >= -limit &&
    p.max <= limit &&
    (p.unit === null || p.unit === "°") &&
    nums.filter((v) => !Number.isInteger(v)).length / nums.length >= COORDINATE_FRACTION_SHARE
  );
};

/**
 * Finds a latitude column and a longitude column that give each row's place
 * on a map, as an open data portal's table of incidents does. They are
 * numbers, but a larger one is only further north or east, so they are not
 * shaded. Every signal must hold: a header that names latitude and one that
 * names longitude in the same table, values within ±90 and ±180, and mostly
 * decimal values. A "Long" column alone, such as a longest gain of 45 yards,
 * stays a number. Returns the two column indexes, or an empty list.
 */
const coordinateColumns = (profiles: readonly ColumnProfile[]): readonly number[] => {
  const numeric = profiles.filter((p): p is NumericProfile => p.kind === "numeric");
  const lat = numeric.filter((p) => headerNames(p.header, LATITUDE_HEADER) && looksLikeDegrees(p, 90));
  const lon = numeric.filter((p) => headerNames(p.header, LONGITUDE_HEADER) && looksLikeDegrees(p, 180));
  return lat.length === 1 && lon.length === 1 ? [lat[0]!.col, lon[0]!.col] : [];
};

/** Profiles every column of a table. `convention` is the page's number format, from its `lang`. */
export const profileTable = (
  table: TableSnapshot,
  convention: NumberConvention = "dot-decimal",
): readonly ColumnProfile[] => {
  const profiles = profileColumns(table, convention);
  const coordinates = coordinateColumns(profiles);
  if (coordinates.length === 0) return profiles;
  return profiles.map((p) =>
    coordinates.includes(p.col)
      ? {
          kind: "text",
          col: p.col,
          header: p.header,
          reason: "map coordinates",
          samples: table.rows.slice(0, 5).map((r) => stripNoise(r[p.col] ?? "")),
        }
      : p,
  );
};

const profileColumns = (table: TableSnapshot, convention: NumberConvention): readonly ColumnProfile[] => {
  const standIns = confirmStandIns(table, convention);
  return table.headers.map((rawHeader, col): ColumnProfile => {
    const header = stripNoise(rawHeader);
    const cells = table.rows.map((r) => r[col] ?? "");
    const filled = cells.filter((c) => !isMissing(c));
    // Dates stay out of the model's requests. judge.ts shades the ones that dates.ts parses.
    if (filled.length > 0 && filled.filter(looksLikeDate).length / filled.length >= NUMERIC_SHARE) {
      return { kind: "text", col, header, reason: "dates or times", samples: cells.slice(0, 5).map(stripNoise) };
    }
    const streaks = readStreaks(header, cells);
    const rewritten = streaks ?? readRanked(cells, convention);
    const parsed =
      rewritten === null
        ? profileNumeric(col, header, cells, convention, cells, standIns[col] ?? null)
        : profileNumeric(col, header, rewritten, convention, cells);
    const numeric = parsed !== null && streaks !== null ? { ...parsed, unit: "streak" } : parsed;
    if (numeric !== null) {
      if (numeric.distinct < 2) {
        return { kind: "text", col, header, reason: "constant", samples: cells.slice(0, 5) };
      }
      return numeric;
    }
    // Weekday names stay out of the model's requests, as dates do. A week is a
    // cycle with no lowest day, so the names are not grades of one property.
    if (filled.length > 0 && filled.every((c) => isWeekdayName(stripNoise(c)))) {
      return { kind: "text", col, header, reason: "days of the week", samples: cells.slice(0, 5).map(stripNoise) };
    }
    const cat = profileCategorical(col, header, cells);
    if (typeof cat !== "string") return cat;
    return {
      kind: "text",
      col,
      header,
      reason: cat,
      samples: cells.slice(0, 5).map(stripNoise),
    };
  });
};

/** Describes the spread of a numeric column in words, because Jev reads words better than ratios. */
export const describeSpread = (p: NumericProfile): string => {
  if (p.decades === null) return "includes zero or negative values";
  if (p.decades < 0.3) return "values are within a factor of 2 of each other";
  if (p.decades < 1) return "largest value is under 10 times the smallest";
  const n = Math.round(p.decades);
  return `values span about ${n} order${n === 1 ? "" : "s"} of magnitude (largest is ~${Math.round(
    p.max / p.min,
  ).toLocaleString("en-US")} times the smallest)`;
};
