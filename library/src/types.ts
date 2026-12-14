/**
 * Shared data shapes, and the words for a failure. Every type is plain JSON,
 * so a judgment can be sent from a server to a browser, cached, or written
 * to disk at build time.
 */

/** A table read from the DOM, reduced to text. */
export interface TableSnapshot {
  /** Names the table in the judgment. */
  readonly id: string;
  /** The caption, or the heading above the table. */
  readonly title: string | null;
  readonly headers: readonly string[];
  /** Data rows only. Every row has exactly `headers.length` cells. */
  readonly rows: readonly (readonly string[])[];
}

/** The tables judged together, and what the model is told about where they are. */
export interface PageSnapshot {
  readonly title: string;
  /** The document's language ("de", "pt-BR"). It decides how "1.234,5" is read. */
  readonly lang?: string | undefined;
  readonly tables: readonly TableSnapshot[];
}

/** Direction of preference for a column's values. */
export type Polarity = "higher_is_better" | "lower_is_better" | "neutral";

export type Transform = "linear" | "log";

/** A column of numbers to shade. `col` indexes `TableSnapshot.headers`. */
export interface QuantitativeEncoding {
  readonly kind: "quantitative";
  readonly col: number;
  readonly header: string;
  readonly polarity: Polarity;
  readonly transform: Transform;
  /** The most common unit in the column ("$", "%", "GB"), for legends. */
  readonly unit: string | null;
  /** Extent of the color scale. Shared across tables when `group` is set. */
  readonly domain: readonly [number, number];
  /** The parsed value of each data row. Null for missing or unparseable cells. */
  readonly values: readonly (number | null)[];
  /** Names the scale this column shares with columns of other tables, or null. */
  readonly group: string | null;
  readonly evidence: Evidence;
}

/** A column of ranked labels to shade, such as Low, Medium and High. */
export interface OrdinalEncoding {
  readonly kind: "ordinal";
  readonly col: number;
  readonly header: string;
  readonly polarity: Polarity;
  /** Distinct values, least to most. Shared across tables when `group` is set. */
  readonly order: readonly string[];
  /** `order` as written on the page ("Lightweight", not "lightweight"). */
  readonly labels: readonly string[];
  /** The normalized category of each data row. Null for missing cells. */
  readonly values: readonly (string | null)[];
  readonly group: string | null;
  readonly evidence: Evidence;
}

/** How to shade one column. */
export type ColumnEncoding = QuantitativeEncoding | OrdinalEncoding;

/** The model probabilities behind an encoding, kept for display and evals. */
export interface Evidence {
  /** P(column is comparable). For numbers it is `role=measure`, for categories `ordinal`. */
  readonly comparable: number;
  readonly polarity: Readonly<Record<Polarity, number>>;
  /** P(log scale fits). Null when the question was not asked. */
  readonly log: number | null;
  /** The mean probability of the chosen ordinal positions. Null for numbers. */
  readonly orderConfidence: number | null;
}

/** A column the judge did not shade, and the reason. */
export interface SkippedColumn {
  readonly col: number;
  readonly header: string;
  readonly reason: string;
  readonly comparable: number | null;
}

export interface TableJudgment {
  readonly id: string;
  /**
   * "rows" when values compare across each row (benchmarks × models). Then
   * every `col` below indexes the transposed table, where column j + 1 is row j.
   */
  readonly orientation: "columns" | "rows";
  /** P(rows) from the model. Null when the question was not asked. */
  readonly rowsScore: number | null;
  readonly encodings: readonly ColumnEncoding[];
  readonly skipped: readonly SkippedColumn[];
  /** Indexes of rows judged to be totals or averages. Domains leave them out. */
  readonly aggregateRows: readonly number[];
}

/** Why a table's judgment failed. `rate_limited`, `overloaded` and `network` failures were retried first. */
export type FailureReason = "auth" | "rate_limited" | "overloaded" | "bad_request" | "network" | "decode";

/** What each `FailureReason` means, as a sentence to show a developer. */
export const FAILURES: Readonly<Record<FailureReason, string>> = {
  auth: "The model's key is missing, or the provider refused it.",
  rate_limited: "The provider is rate limiting the key.",
  overloaded: "The provider is overloaded or down.",
  bad_request: "The provider turned the request down. The model name may be wrong, or the account out of credit.",
  network: "The server couldn't reach the provider.",
  decode: "The provider's answer wasn't one the library could read.",
};

/** The judgment of every table in one call to `judge`. */
export interface Judgment {
  /** The model's name, as the provider reports it. */
  readonly model: string;
  /** One entry for each table that was judged. A table with fewer than 3 rows or 2 columns has none. */
  readonly tables: readonly TableJudgment[];
  /** Tables whose requests failed after retries. The other tables keep their results. */
  readonly failed: readonly { readonly id: string; readonly reason: FailureReason }[];
  readonly usage: { readonly inputTokens: number; readonly requests: number };
}
