/**
 * Declarative endpoint parameter validation.
 *
 * The live server rejects ANY undocumented query parameter with HTTP 400
 * ("That parameter is not available on this API."). To save a round trip and
 * give better errors, this module declares, per endpoint, exactly which params
 * are allowed, their types, ranges, enums and defaults — and validates/serialises
 * them *before* the request is made.
 *
 * Rules enforced here:
 *
 * - unknown param          -> ValidationError listing allowed names
 * - out-of-range value     -> ValidationError with the accepted range
 * - invalid enum           -> ValidationError listing valid values
 * - booleans serialise as  -> "true" when true; omitted when false
 *                            (the server rejects `param=false` with a 400)
 * - switches               -> "true"/"false", both sent (some are on by default)
 * - `null`/`undefined`     -> omitted entirely from the query string
 * - asset format           -> validated against the broker's symbol pattern
 *                            (input is trimmed but never otherwise changed)
 * - broker differences     -> Pocket Option and Binolla take fewer candle
 *                            parameters than Quotex
 */

import type { BrokerName } from "./brokers.js";
import { ASSET_PATTERNS, TIMEFRAME_LABELS } from "./config.js";
import { ValidationError } from "./errors.js";
import type { ParamValue, QueryParam } from "./types.js";
import { coerceBoolStr, isValidAsset, isValidDate, isValidTime } from "./utils.js";

export type { QueryParam };

// ---------------------------------------------------------------------------
// Spec language
// ---------------------------------------------------------------------------
/** `switch` may be on by default at the server, so false is sent too. */
type ParamKind = "str" | "int" | "float" | "bool" | "switch" | "onoff";

type Transform = (value: string, broker: BrokerName) => string;

interface Rule {
  kind: ParamKind;
  required: boolean;
  choices: readonly string[] | null;
  minValue: number | null;
  maxValue: number | null;
  transform: Transform | null;
  doc: string;
}

function rule(opts: Partial<Rule> & { kind: ParamKind }): Rule {
  return {
    kind: opts.kind,
    required: opts.required ?? false,
    choices: opts.choices ?? null,
    minValue: opts.minValue ?? null,
    maxValue: opts.maxValue ?? null,
    transform: opts.transform ?? null,
    doc: opts.doc ?? "",
  };
}

const str = (opts: Partial<Rule> = {}): Rule => rule({ kind: "str", ...opts });
const int = (opts: Partial<Rule> = {}): Rule => rule({ kind: "int", ...opts });
const float = (opts: Partial<Rule> = {}): Rule => rule({ kind: "float", ...opts });
const toggle = (opts: Partial<Rule> = {}): Rule => rule({ kind: "switch", ...opts });
const onOff = (opts: Partial<Rule> = {}): Rule => rule({ kind: "onoff", ...opts });
const bool = (opts: Partial<Rule> = {}): Rule => rule({ kind: "bool", ...opts });

// ---------------------------------------------------------------------------
// Transformers
// ---------------------------------------------------------------------------
function tfTimeframe(value: string): string {
  const lowered = value.trim().toLowerCase();
  if (!(TIMEFRAME_LABELS as readonly string[]).includes(lowered)) {
    throw new ValidationError(
      `Invalid timeframe '${value}'. Valid timeframes: ${TIMEFRAME_LABELS.join(", ")}.`,
    );
  }
  return lowered;
}

function timeStr(value: string): string {
  if (!isValidTime(value)) {
    throw new ValidationError(`Invalid time '${value}'. Expected 'HH:MM' or 'HH:MM:SS'.`);
  }
  return value.trim();
}

function dateStr(value: string): string {
  if (!isValidDate(value)) {
    throw new ValidationError(`Invalid date '${value}'. Expected 'YYYY-MM-DD'.`);
  }
  return value.trim();
}

/** Comma-separated timeframe list, e.g. `1m,5m,15m`. */
function csvTimeframes(value: string): string {
  const parts = value.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) {
    throw new ValidationError("timeframes must be a non-empty comma-separated list.");
  }
  return parts.map(tfTimeframe).join(",");
}

function theme(value: string): string {
  const name = value.trim().toLowerCase();
  if (!/^[a-z0-9_]{1,20}$/.test(name)) {
    throw new ValidationError(`Invalid theme '${value}'. Themes look like '1' or '6'.`);
  }
  return name;
}

/** One asset or a comma-separated list of up to 20. */
function assetList(value: string, broker: BrokerName): string {
  const parts = value.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 1 || parts.length > 20) {
    throw new ValidationError(`Parameter 'asset' takes 1 to 20 assets; got ${parts.length}.`);
  }
  return parts.map((p) => asset(p, broker)).join(",");
}

function asset(value: string, broker: BrokerName): string {
  const trimmed = value.trim();
  if (!isValidAsset(trimmed, broker)) {
    throw new ValidationError(
      `Invalid asset '${value}'. Asset symbols look like 'EURUSD_otc' or 'AUDCAD' ` +
        `and must match ${ASSET_PATTERNS[broker]}.`,
    );
  }
  return trimmed;
}

// ---------------------------------------------------------------------------
// Per-endpoint parameter tables (exactly the documented sets — nothing more)
// ---------------------------------------------------------------------------
const CANDLE_PARAMS: Record<string, Rule> = {
  asset: str({ required: true, transform: asset, doc: "Asset symbol, e.g. EURUSD_otc." }),
  account: int({ minValue: 0, maxValue: 99 }),
  hours: int({ minValue: 1, maxValue: 24, doc: "Hours of history, 1..24 (default 2)." }),
  timeframe: str({ choices: TIMEFRAME_LABELS }),
  timezone: str({ doc: "e.g. '-3', 'UTC', 'Asia/Dhaka'." }),
  offset: int({ minValue: 0, maxValue: 604800 }),
  timestamp: int({ minValue: 1, maxValue: 4102444800 }),
  timeout: int({ minValue: 1, maxValue: 30 }),
  verbose_logging: bool(),
  period: int({ minValue: 1, maxValue: 86400 }),
};

/** Next-candle signal and analyzer v3: the three basic parameters. */
const BASIC_PARAMS: Record<string, Rule> = {
  asset: str({ required: true, transform: asset }),
  timeframe: str({ choices: TIMEFRAME_LABELS }),
  timezone: str(),
};

/** Parameters shared by analyzer v4/v5/v6 and market trend. */
const deepParams = (lowCount: number, highCount: number): Record<string, Rule> => ({
  ...BASIC_PARAMS,
  timeframes: str({ transform: csvTimeframes, doc: "e.g. 1m,5m,15m" }),
  market_type: str({ choices: ["auto", "otc", "real"] }),
  hours: int({ minValue: 1, maxValue: 24 }),
  count: int({ minValue: lowCount, maxValue: highCount }),
  backtest: toggle(),
  backtest_bars: int({ minValue: 20, maxValue: 500 }),
  all_strategies: toggle(),
  check_open: toggle(),
});

export const ENDPOINT_PARAMS: Record<string, Record<string, Rule>> = {
  assets: {
    account: int({ minValue: 0, maxValue: 99, doc: "Account selector (server-defined values)." }),
  },
  candles: CANDLE_PARAMS,
  history: CANDLE_PARAMS, // same parameter set as candles
  saved: {
    asset: str({ required: true, transform: asset }),
    timeframe: str({ choices: TIMEFRAME_LABELS }),
    timezone: str(),
    count: int({ minValue: 1, maxValue: 1000 }),
    raw: bool(),
    nocache: bool(),
  },
  screenshot: {
    asset: str({ required: true, transform: asset }),
    timeframe: str({ choices: TIMEFRAME_LABELS }),
    timezone: str(),
    time: str({ transform: timeStr }),
    result: str({ doc: "Trade-result badge shown on the chart, e.g. win or lose." }),
    names: str({ doc: "Pattern names overlay." }),
    theme: str({ transform: theme }),
    ema: toggle(),
    ema_period: int({ minValue: 2, maxValue: 200 }),
    channel: toggle({ choices: ["mid"] }),
    snr: str({ choices: ["old", "all"] }),
    patterns: toggle({ choices: ["all"] }),
    pattern: str({ doc: "Only this pattern, e.g. DOUBLE_TOP." }),
    ptarget: toggle(),
    zigzag: toggle(),
    zz_depth: int({ minValue: 1, maxValue: 100 }),
    zz_deviation: float({ minValue: 0, maxValue: 100 }),
    zz_backstep: int({ minValue: 0, maxValue: 50 }),
    zzf: float({ minValue: 0.01, maxValue: 0.2 }),
  },
  timeframes: {},
  check: {},
  signal: BASIC_PARAMS,
  analyzer_v3: BASIC_PARAMS,
  analyzer_v4: deepParams(50, 2000),
  analyzer_v5: deepParams(50, 2000),
  analyzer_v6: deepParams(50, 2000),
  market_trend: deepParams(60, 1500),
  future: {
    start_time: str({ required: true, transform: timeStr }),
    end_time: str({ required: true, transform: timeStr }),
    asset: str({ transform: assetList, doc: "One asset or a comma-separated list." }),
    timezone: str(),
    timeframe: str({ choices: TIMEFRAME_LABELS }),
    days: int({ minValue: 1, maxValue: 30 }),
    mode: str({ choices: ["blackout", "flow", "normal"] }),
    min_percentage: float({ minValue: 0, maxValue: 100 }),
    filter: int({ minValue: 1, maxValue: 2 }),
    separate: int({ minValue: 0, maxValue: 1 }),
    data_type: str({ choices: ["today", "preday", "preday2"] }),
    start_date: str({ transform: dateStr }),
    end_date: str({ transform: dateStr }),
    adb_percentage: float({ minValue: 0, maxValue: 100 }),
    advancebacktest: onOff(),
    removeduplicate: onOff(),
  },
  result: {
    asset: str({ required: true, transform: asset }),
    date: str({ transform: dateStr }),
    time: str({ required: true, transform: timeStr }),
    timeframe: str({ choices: TIMEFRAME_LABELS }),
    timezone: str(),
    direction: str({ required: true, choices: ["call", "put"] }),
    mtg: int({ minValue: 0, maxValue: 2 }),
  },
};

/** Calls that exist for Quotex only. */
const QUOTEX_CALLS = ["signal", "future", "check", "analyzer_v3", "analyzer_v5", "analyzer_v6"];

/** Where Pocket Option and Binolla take fewer parameters than Quotex. */
const FEWER_NAMES: Record<string, readonly string[]> = {
  assets: [],
  candles: ["asset", "hours", "timeframe", "timezone"],
  history: ["asset", "hours", "timeframe", "timezone"],
};

function tableFor(endpoint: string, broker: BrokerName): Record<string, Rule> | undefined {
  const table = Object.hasOwn(ENDPOINT_PARAMS, endpoint) ? ENDPOINT_PARAMS[endpoint] : undefined;
  if (!table || broker === "quotex") return table;
  if (QUOTEX_CALLS.includes(endpoint)) return undefined;
  const names = FEWER_NAMES[endpoint];
  if (!names) return table;
  return Object.fromEntries(Object.entries(table).filter(([name]) => names.includes(name)));
}

/** Return the documented parameter names for `endpoint`. */
export function allowedParams(endpoint: string, broker: BrokerName = "quotex"): string[] {
  return Object.keys(tableFor(endpoint, broker) ?? {});
}

/**
 * Validate and serialise `params` for `endpoint`.
 *
 * Returns an ordered `[[name, value], ...]` list ready for urlencoding.
 * Raises {@link ValidationError} before any network I/O when a parameter is
 * unknown, out of range, an invalid enum, or of the wrong type.
 */
export function validateParams(
  endpoint: string,
  params: Record<string, ParamValue> = {},
  broker: BrokerName = "quotex",
): QueryParam[] {
  const table = tableFor(endpoint, broker);
  if (!table) throw new ValidationError(`Unknown endpoint '${endpoint}'.`);

  const unknown = Object.keys(params).filter(
    (k) => !(k in table) && params[k] !== null && params[k] !== undefined,
  );
  if (unknown.length > 0) {
    throw new ValidationError(
      `Unknown parameter(s) ${unknown.sort().map((u) => `'${u}'`).join(", ")} for '${endpoint}'. ` +
        "This API validates the exact set of documented parameters; allowed names: " +
        `${Object.keys(table).join(", ") || "(none)"}.`,
    );
  }

  const out: QueryParam[] = [];
  for (const [name, ruleEntry] of Object.entries(table)) {
    const value = params[name];
    if (value === null || value === undefined) {
      if (ruleEntry.required) {
        throw new ValidationError(`Missing required parameter '${name}' for '${endpoint}'.`);
      }
      continue;
    }
    if (ruleEntry.kind === "bool" && value === false) {
      // The server rejects `param=false` with a 400 ("not available on
      // this API"); false is the server default, so simply omit it.
      continue;
    }
    out.push([name, serialize(name, ruleEntry, value, broker)]);
  }
  return out;
}

function serialize(name: string, ruleEntry: Rule, value: ParamValue, broker: BrokerName): string {
  if (ruleEntry.kind === "switch" || ruleEntry.kind === "onoff") {
    if (typeof value === "boolean") {
      if (ruleEntry.kind === "onoff") return value ? "on" : "off";
      return coerceBoolStr(value);
    }
    if (typeof value === "string" && ruleEntry.choices?.includes(value)) return value;
    const words = ["true", "false", ...(ruleEntry.choices ?? []).map((c) => `'${c}'`)];
    throw new ValidationError(
      `Parameter '${name}' expects ${words.join(" or ")}; got ${JSON.stringify(value)}.`,
    );
  }

  if (ruleEntry.kind === "bool") {
    if (typeof value !== "boolean") {
      throw new ValidationError(
        `Parameter '${name}' expects a boolean (true/false); got ${JSON.stringify(value)}.`,
      );
    }
    return coerceBoolStr(value);
  }

  if (ruleEntry.kind === "int") {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      throw new ValidationError(
        `Parameter '${name}' expects an integer; got ${JSON.stringify(value)}.`,
      );
    }
    checkRange(name, ruleEntry, value);
    return String(value);
  }

  if (ruleEntry.kind === "float") {
    if (typeof value !== "number" || Number.isNaN(value)) {
      throw new ValidationError(
        `Parameter '${name}' expects a number; got ${JSON.stringify(value)}.`,
      );
    }
    checkRange(name, ruleEntry, value);
    return String(value);
  }

  // str
  if (typeof value !== "string") {
    throw new ValidationError(`Parameter '${name}' expects a string; got ${JSON.stringify(value)}.`);
  }
  let text = value;
  if (ruleEntry.transform) text = ruleEntry.transform(text, broker);
  if (ruleEntry.choices && !ruleEntry.choices.includes(text)) {
    throw new ValidationError(
      `Invalid ${name} '${text}'. Valid values: ${ruleEntry.choices.join(", ")}.`,
    );
  }
  return text;
}

function checkRange(name: string, ruleEntry: Rule, num: number): void {
  const { minValue, maxValue } = ruleEntry;
  if (minValue !== null && num < minValue) {
    throw new ValidationError(`Parameter '${name}' must be >= ${minValue}; got ${num}.`);
  }
  if (maxValue !== null && num > maxValue) {
    throw new ValidationError(`Parameter '${name}' must be <= ${maxValue}; got ${num}.`);
  }
}
