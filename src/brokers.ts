/**
 * Broker routes and the `Broker` access object.
 *
 * The same calls work for three brokers. Quotex lives directly on the client
 * (`ata.candles(...)`); Pocket Option and Binolla are reached through
 * `ata.pocket` and `ata.binolla`. Every broker has its own product keys
 * (`pocket-quotes`, `binolla-saved`, ...).
 */

import type {
  AnalysisOptions,
  BrokerCandleOptions,
  ResultOptions,
  ScanOptions,
  ScreenshotOptions,
} from "./client.js";
import type { Analysis, TimeframeInfo } from "./models/analysis.js";
import type { Asset } from "./models/asset.js";
import type { Candle, SavedCandles } from "./models/candle.js";
import type { TradeResult } from "./models/tradeResult.js";
import type { ParamValue } from "./types.js";

/** Broker name (also the product-id prefix) -> route prefix. */
export const BROKERS = { quotex: "qx", pocket: "po", binolla: "bi" } as const;

export type BrokerName = keyof typeof BROKERS;

type Entry = readonly [route: string, product: string];

/** Calls every broker has. */
const SHARED: Record<string, Entry> = {
  assets: ["assets", "assets"],
  candles: ["candles", "quotes"],
  history: ["history", "realtime"],
  saved: ["saved", "saved"],
  timeframes: ["timeframes", "timeframes"],
  screenshot: ["ss_pro_v2", "screenshots"],
  result: ["result", "results"],
  analyzer_v4: ["analyzer_v4", "analyzer-v4"],
  market_trend: ["market_trend", "market-trend"],
};

const QUOTEX_ONLY: Record<string, Entry> = {
  signal: ["signal", "signals"],
  future: ["future", "future"],
  check: ["check", "check"],
  analyzer_v3: ["analyzer", "analyzer"],
  analyzer_v5: ["analyzer_v5", "analyzer-v5"],
  analyzer_v6: ["analyzer_v6", "analyzer-v6"],
};

function entry(broker: BrokerName, call: string): Entry | undefined {
  return SHARED[call] ?? (broker === "quotex" ? QUOTEX_ONLY[call] : undefined);
}

/** The public route of `call` (e.g. `/po_candles`), or undefined. */
export function route(broker: BrokerName, call: string): string | undefined {
  const found = entry(broker, call);
  return found && `/${BROKERS[broker]}_${found[0]}`;
}

/** Product ids whose key works for `call`, best match first. */
export function products(broker: BrokerName, call: string): string[] {
  const found = entry(broker, call);
  if (!found) return [];
  const main = `${broker}-${found[1]}`;
  // The timeframe list is included with the saved-candles key.
  return call === "timeframes" ? [main, `${broker}-saved`] : [main];
}

/** What a `Broker` needs from the client. @internal */
export interface BrokerBackend {
  assets(broker: BrokerName, options: BrokerAssetsOptions): Promise<Asset[]>;
  candles(
    broker: BrokerName,
    call: string,
    asset: string,
    options: BrokerCandleOptions,
  ): Promise<Candle[]>;
  saved(broker: BrokerName, asset: string, options: BrokerSavedOptions): Promise<SavedCandles>;
  timeframes(broker: BrokerName, apiKey?: string): Promise<TimeframeInfo[]>;
  screenshot(broker: BrokerName, asset: string, options: ScreenshotOptions): Promise<Buffer>;
  result(broker: BrokerName, asset: string, options: ResultOptions): Promise<TradeResult>;
  analysis(
    broker: BrokerName,
    call: string,
    params: Record<string, ParamValue>,
    apiKey?: string,
  ): Promise<Analysis>;
  scan(
    symbols: Iterable<string>,
    concurrency: number | undefined,
    fetch: (symbol: string) => Promise<Candle[]>,
  ): Promise<Record<string, Candle[] | Error>>;
}

export interface BrokerAssetsOptions {
  onlyOpen?: boolean;
  refresh?: boolean;
  apiKey?: string;
}

export interface BrokerSavedOptions {
  timeframe?: string | null;
  count?: number | null;
  timezone?: string | null;
  apiKey?: string;
}

/** Turn camelCase analysis options into the server's parameter names. */
export function analysisParams(
  asset: string,
  options: AnalysisOptions,
): Record<string, ParamValue> {
  const { apiKey: _key, marketType, backtestBars, allStrategies, checkOpen, ...rest } = options;
  const { timeframes, ...plain } = rest;
  return {
    asset,
    ...plain,
    timeframes: Array.isArray(timeframes) ? timeframes.join(",") : timeframes,
    market_type: marketType,
    backtest_bars: backtestBars,
    all_strategies: allStrategies,
    check_open: checkOpen,
  };
}

/** The API calls of one broker, sharing the client's keys and connections. */
export class Broker {
  readonly name: BrokerName;
  private readonly _backend: BrokerBackend;

  constructor(name: BrokerName, backend: BrokerBackend) {
    this.name = name;
    this._backend = backend;
  }

  /** List every asset of this broker with open state and payout. */
  assets(options: BrokerAssetsOptions = {}): Promise<Asset[]> {
    return this._backend.assets(this.name, options);
  }

  /** Fetch recent candles for `asset`. */
  candles(asset: string, options: BrokerCandleOptions = {}): Promise<Candle[]> {
    return this._backend.candles(this.name, "candles", asset, options);
  }

  /** Fetch candle history for `asset` (same parameters as candles). */
  history(asset: string, options: BrokerCandleOptions = {}): Promise<Candle[]> {
    return this._backend.candles(this.name, "history", asset, options);
  }

  /** Fetch saved candles from the archive. */
  saved(asset: string, options: BrokerSavedOptions = {}): Promise<SavedCandles> {
    return this._backend.saved(this.name, asset, options);
  }

  /** List the timeframes the saved-candles API can build. */
  timeframes(options: { apiKey?: string } = {}): Promise<TimeframeInfo[]> {
    return this._backend.timeframes(this.name, options.apiKey);
  }

  /** Download a chart image (PNG bytes). */
  screenshot(asset: string, options: ScreenshotOptions = {}): Promise<Buffer> {
    return this._backend.screenshot(this.name, asset, options);
  }

  /** Check a past trade entry; `date` looks up an older day. */
  result(asset: string, options: ResultOptions): Promise<TradeResult> {
    return this._backend.result(this.name, asset, options);
  }

  /** Multi-timeframe market read (v4). */
  async analyzer(asset: string, options: AnalysisOptions = {}): Promise<Analysis> {
    return this._backend.analysis(
      this.name,
      "analyzer_v4",
      analysisParams(asset, options),
      options.apiKey,
    );
  }

  /** Trend, support/resistance zones, movement and a safety read. */
  async marketTrend(asset: string, options: AnalysisOptions = {}): Promise<Analysis> {
    return this._backend.analysis(
      this.name,
      "market_trend",
      analysisParams(asset, options),
      options.apiKey,
    );
  }

  /** Candles for many assets at once; failures stay per asset. */
  scan(
    symbols: Iterable<string>,
    options: ScanOptions & BrokerCandleOptions = {},
  ): Promise<Record<string, Candle[] | Error>> {
    const { concurrency, ...candleOptions } = options;
    return this._backend.scan(symbols, concurrency, (s) => this.candles(s, candleOptions));
  }
}
