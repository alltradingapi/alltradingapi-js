/**
 * The `Client` — typed access to every API of the service.
 *
 * Quotex calls live on the client itself:
 *
 * - `assets()`      -> `/qx_assets`     (asset data)
 * - `candles()`     -> `/qx_candles`    (current candles)
 * - `history()`     -> `/qx_history`    (candle history)
 * - `saved()`       -> `/qx_saved`      (saved candles)
 * - `screenshot()`  -> `/qx_ss_pro_v2`  (chart image, PNG bytes)
 * - `result()`      -> `/qx_result`     (trade result check)
 * - `timeframes()`  -> `/qx_timeframes` (timeframes of the saved candles)
 * - `signal()`      -> `/qx_signal`     (next-candle direction)
 * - `future()`      -> `/qx_future`     (upcoming entries for a time window)
 * - `check()`       -> `/qx_check`      (find the asset in a chart image)
 * - `analyzer()`    -> `/qx_analyzer_v4` (market read; also v3, v5 and v6)
 * - `marketTrend()` -> `/qx_market_trend` (trend, support/resistance, safety)
 *
 * `client.pocket` (Pocket Option, `/po_*`) and `client.binolla` (Binolla,
 * `/bi_*`) offer the calls those brokers have.
 *
 * Key resolution order (first hit wins):
 *
 * 1. explicit per-call `apiKey`
 * 2. `keys[product]` (product id such as `"quotex-quotes"`)
 * 3. `keys["default"]`
 * 4. constructor `apiKey`
 * 5. environment `ATA_API_KEY`
 * 6. environment `ATA_KEY_<PRODUCT_UPPER_SNAKE>` (e.g. `ATA_KEY_QUOTEX_QUOTES`)
 *
 * If nothing resolves, calls throw `AuthenticationError` with an actionable
 * message — never a bare `undefined` key.
 */

import { readFile, stat } from "node:fs/promises";

import {
  Broker,
  analysisParams,
  products,
  route,
  type BrokerAssetsOptions,
  type BrokerBackend,
  type BrokerName,
} from "./brokers.js";
import * as config from "./config.js";
import { VERSION } from "./version.js";
import { TTLCache } from "./cache.js";
import { ALLError, AuthenticationError, ConfigurationError, ValidationError } from "./errors.js";
import { logger } from "./logging.js";
import { Analysis, FutureSignals, ImageCheck, TimeframeInfo } from "./models/analysis.js";
import { Asset } from "./models/asset.js";
import { Candle } from "./models/candle.js";
import { SavedCandles } from "./models/candle.js";
import { TradeResult } from "./models/tradeResult.js";
import { validateParams } from "./params.js";
import { Response, Transport } from "./transport.js";
import { isRecordLike, type ParamValue } from "./types.js";
import * as update from "./update.js";
import type { UpdateInfo, UpdatePolicy } from "./update.js";
import { redactUrl } from "./utils.js";

export type { UpdateInfo, UpdatePolicy };

export type UpdateCallback = (info: UpdateInfo) => void | Promise<void>;

export interface ClientOptions {
  apiKey?: string;
  keys?: Record<string, string>;
  baseUrl?: string;
  /** Read timeout in seconds (default 30, longer for calls known to be slow). */
  timeout?: number;
  /** Connect timeout in seconds. */
  connectTimeout?: number;
  maxRetries?: number;
  backoffFactor?: number;
  retryStatuses?: number[];
  userAgent?: string | null;
  authMode?: "bearer" | "query";
  cacheTtl?: number;
  updatePolicy?: UpdatePolicy | string;
  allowOutdated?: boolean;
  interactive?: boolean | null;
  transport?: Transport;
  runUpdateGate?: boolean;
  /** Concurrent requests used by `scan()`. */
  maxConcurrency?: number;
}

export interface AssetsOptions {
  onlyOpen?: boolean;
  refresh?: boolean;
  account?: number | null;
  apiKey?: string;
}

export interface CandleOptions {
  hours?: number | null;
  timeframe?: string | null;
  timezone?: string | null;
  offset?: number | null;
  timestamp?: number | null;
  period?: number | null;
  account?: number | null;
  /** Server-side hint at feed latency; the SDK pads transport timeout by 5 s. */
  timeout?: number | null;
  verboseLogging?: boolean | null;
  apiKey?: string;
}

/** Candle options of Pocket Option and Binolla. */
export interface BrokerCandleOptions {
  hours?: number | null;
  timeframe?: string | null;
  timezone?: string | null;
  apiKey?: string;
}

export interface SavedOptions {
  timeframe?: string | null;
  count?: number | null;
  timezone?: string | null;
  raw?: boolean | null;
  nocache?: boolean;
  apiKey?: string;
}

export interface ScreenshotOptions {
  timeframe?: string | null;
  timezone?: string | null;
  time?: string | null;
  result?: string | null;
  names?: string | null;
  /** Chart theme, `"1"` to `"6"`. */
  theme?: string | null;
  /** `false` hides the EMA line. */
  ema?: boolean | null;
  emaPeriod?: number | null;
  /** `false` hides the trend channel, `"mid"` keeps its centre line. */
  channel?: boolean | "mid" | null;
  /** `"all"` draws every support/resistance level, `"old"` the older ones. */
  snr?: "old" | "all" | null;
  /** `true` draws the best chart pattern, `"all"` every one. */
  patterns?: boolean | "all" | null;
  /** Only this pattern, e.g. `DOUBLE_TOP`. */
  pattern?: string | null;
  /** `false` hides the pattern's target line. */
  ptarget?: boolean | null;
  zigzag?: boolean | null;
  zzDepth?: number | null;
  zzDeviation?: number | null;
  zzBackstep?: number | null;
  zzf?: number | null;
  apiKey?: string;
}

export interface ResultOptions {
  time: string;
  direction: string;
  /** `YYYY-MM-DD`; looks up an older day in the saved candles. */
  date?: string | null;
  timeframe?: string | null;
  timezone?: string | null;
  mtg?: number | null;
  apiKey?: string;
}

export interface ScanOptions {
  concurrency?: number;
  apiKey?: string;
}

export interface SignalOptions {
  timeframe?: string | null;
  timezone?: string | null;
  apiKey?: string;
}

/** Options of the analyzers (v4 and up) and of market trend. */
export interface AnalysisOptions extends SignalOptions {
  /** Timeframes to combine, e.g. `"1m,5m,15m"` or an array. */
  timeframes?: string | string[] | null;
  marketType?: "auto" | "otc" | "real" | null;
  hours?: number | null;
  /** Candles to read: 50..2000, or 60..1500 for market trend. */
  count?: number | null;
  /** `false` skips the backtest. */
  backtest?: boolean | null;
  backtestBars?: number | null;
  allStrategies?: boolean | null;
  /** `false` analyses the asset even while it is closed. */
  checkOpen?: boolean | null;
}

export interface AnalyzerOptions extends AnalysisOptions {
  /**
   * Default `v4`. Each version has its own key. v3 takes only `timeframe` and
   * `timezone`; v6 covers a limited set of assets and names them in its error.
   */
  version?: "v3" | "v4" | "v5" | "v6";
}

export interface FutureOptions {
  /** Start of the window, 24-hour `HH:MM`. */
  startTime: string;
  /** End of the window, 24-hour `HH:MM`. */
  endTime: string;
  /** One symbol, an array, or a comma-separated string (up to 20). */
  assets?: string | string[] | null;
  timezone?: string | null;
  timeframe?: string | null;
  /** Days of history to learn from (default 3). */
  days?: number | null;
  mode?: "blackout" | "flow" | "normal" | null;
  /** Lowest hit rate to accept (default 50). */
  minPercentage?: number | null;
  filter?: 1 | 2 | null;
  separate?: 0 | 1 | null;
  dataType?: "today" | "preday" | "preday2" | null;
  startDate?: string | null;
  endDate?: string | null;
  adbPercentage?: number | null;
  /** Backtest over `startDate`..`endDate` (`normal` mode only). */
  advanceBacktest?: boolean | null;
  /** Needs `adbPercentage`. */
  removeDuplicate?: boolean | null;
  apiKey?: string;
}

interface CallOptions {
  apiKey?: string;
  /** Always applies. */
  timeout?: number | null;
  /** Applies only when the client has no timeout of its own. */
  slow?: number;
  body?: Buffer;
}

export class Client {
  /** Pocket Option (`/po_*`). */
  readonly pocket: Broker;
  /** Binolla (`/bi_*`). */
  readonly binolla: Broker;
  private _keys: Record<string, string> = {};
  private _authMode: "bearer" | "query";
  private _cacheTtl: number;
  private _cache: TTLCache;
  private _updatePolicy: UpdatePolicy | string | undefined;
  private _allowOutdated: boolean;
  private _interactive: boolean | null;
  private _updateHooks: UpdateCallback[] = [];
  private _gatePromise: Promise<void> | null = null;
  private _maxConcurrency: number;
  private _timeout: number | null;
  protected _transport: Transport;
  protected _closed = false;

  constructor(options: ClientOptions = {}) {
    const authMode = options.authMode ?? config.DEFAULT_AUTH_MODE;
    if (authMode !== "bearer" && authMode !== "query") {
      throw new ConfigurationError(
        "authMode must be 'bearer' (recommended: keeps keys out of URLs and logs) or 'query'.",
      );
    }
    if (options.keys) {
      for (const [product, key] of Object.entries(options.keys)) {
        if (!key) continue;
        this._keys[product] = key;
      }
    }
    if (options.apiKey) this._keys["__constructor__"] = options.apiKey;
    this._authMode = authMode;
    this._timeout = options.timeout ?? null;
    this._cacheTtl = options.cacheTtl ?? config.DEFAULT_CACHE_TTL;
    this._cache = new TTLCache(this._cacheTtl);
    this._updatePolicy = options.updatePolicy;
    this._allowOutdated = options.allowOutdated ?? false;
    this._interactive = options.interactive ?? null;
    this._maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? 8));

    this._transport =
      options.transport ??
      new Transport({
        baseUrl: options.baseUrl ?? config.BASE_URL,
        connectTimeout: options.connectTimeout,
        maxRetries: options.maxRetries,
        backoffFactor: options.backoffFactor,
        retryStatuses: options.retryStatuses,
        userAgent: options.userAgent ?? null,
      });

    const backend: BrokerBackend = {
      assets: (broker, o) => this._getAssets(broker, {}, o),
      candles: (broker, call, asset, o) => this._getCandles(broker, call, asset, o),
      saved: (broker, asset, o) => this._getSaved(broker, asset, o),
      timeframes: (broker, apiKey) => this._getTimeframes(broker, apiKey),
      screenshot: (broker, asset, o) => this._getScreenshot(broker, asset, o),
      result: (broker, asset, o) => this._getResult(broker, asset, o),
      analysis: (broker, call, params, apiKey) => this._getAnalysis(broker, call, params, apiKey),
      scan: (symbols, concurrency, fetch) => this._scan(symbols, concurrency, fetch),
    };
    this.pocket = new Broker("pocket", backend);
    this.binolla = new Broker("binolla", backend);
  }

  // ------------------------------------------------------------------
  // Lifecycle
  // ------------------------------------------------------------------
  /** Build a client from environment configuration (ATA_* variables). */
  static fromEnv(options: ClientOptions = {}): Client {
    return new Client({
      ...options,
      apiKey: options.apiKey ?? process.env[config.ENV_API_KEY] ?? undefined,
    });
  }

  close(): void {
    if (!this._closed) {
      this._transport.close();
      this._closed = true;
    }
  }

  // ------------------------------------------------------------------
  // Update gate & info
  // ------------------------------------------------------------------
  /** Installed SDK version string. */
  get version(): string {
    return VERSION;
  }

  private _runGate(): Promise<void> {
    if (!this._gatePromise) {
      this._gatePromise = update
        .ensureUsable(this.version, {
          policy: this._updatePolicy,
          allowOutdated: this._allowOutdated,
          interactive: this._interactive,
        })
        .then((info) => {
          if (info !== null && info.isOutdated) {
            for (const hook of this._updateHooks) {
              Promise.resolve()
                .then(() => hook(info))
                .catch((err) => logger.debug(`update hook raised: ${String(err)}`));
            }
          }
        })
        .catch((err) => {
          this._gatePromise = null;
          throw err;
        });
    }
    return this._gatePromise;
  }

  /** Register a callback receiving `UpdateInfo` when a newer SDK exists. */
  onUpdateAvailable(callback: UpdateCallback): void {
    this._updateHooks.push(callback);
  }

  /** Return `UpdateInfo`; never throws for network issues. */
  async checkUpdates(force = false): Promise<UpdateInfo> {
    try {
      return await update.checkForUpdate(force, this.version);
    } catch (err) {
      if (err instanceof ALLError) throw err;
      logger.debug(`update check failed: ${String(err)}`);
      return new update.UpdateInfo(this.version, null, false, 0, "error", false);
    }
  }

  // ------------------------------------------------------------------
  // Key resolution
  // ------------------------------------------------------------------
  private _resolveKey(broker: BrokerName, call: string, apiKey?: string): string {
    if (apiKey) return apiKey;
    const wanted = products(broker, call);
    for (const name of [...wanted, "default", "__constructor__"]) {
      if (Object.hasOwn(this._keys, name)) return this._keys[name]!; // existence checked
    }
    const envNames = wanted.map(
      (p) => config.ENV_KEY_PREFIX + p.toUpperCase().replace(/-/g, "_"),
    );
    for (const name of [config.ENV_API_KEY, ...envNames]) {
      const value = process.env[name];
      if (value) return value;
    }
    throw new AuthenticationError(
      `No API key available for '${call}'. Pass apiKey=..., build the client ` +
        `with keys={ '${wanted[0] ?? "default"}': 'ap_...' }, or set the environment variable ` +
        `ATA_API_KEY (or ${envNames[0] ?? "ATA_KEY_<PRODUCT>"}). ` +
        "Each product needs its own key from https://alltradingapi.com.",
    );
  }

  /** Validate `params`, resolve the key and send one request. */
  private async _call(
    broker: BrokerName,
    call: string,
    params: Record<string, ParamValue>,
    opts: CallOptions = {},
  ): Promise<Response> {
    const query = validateParams(call, params, broker);
    const path = route(broker, call);
    if (path === undefined) {
      throw new ConfigurationError(`Unknown endpoint '${call}'.`);
    }
    await this._runGate();
    const key = this._resolveKey(broker, call, opts.apiKey);
    const headers: Record<string, string> = {};
    if (this._authMode === "bearer") {
      headers["Authorization"] = `Bearer ${key}`;
    } else {
      query.push(["key", key]);
    }
    return this._transport.request(opts.body ? "POST" : "GET", path, {
      params: query,
      headers,
      body: opts.body ?? null,
      timeout: opts.timeout ?? this._timeout ?? opts.slow ?? null,
    });
  }

  private async _getAssets(
    broker: BrokerName,
    params: Record<string, ParamValue>,
    options: BrokerAssetsOptions,
  ): Promise<Asset[]> {
    const cacheKey = [broker, "assets", JSON.stringify(params), this._authMode].join("\u0000");
    let payload = options.refresh ? undefined : this._cache.get(cacheKey);
    if (payload === undefined) {
      payload = (await this._call(broker, "assets", params, { apiKey: options.apiKey })).json();
      this._cache.put(cacheKey, payload);
    }
    const assets = Asset.fromRows(Array.isArray(payload) ? payload : []);
    return options.onlyOpen ? assets.filter((a) => a.isOpen) : assets;
  }

  private async _getCandles(
    broker: BrokerName,
    call: string,
    asset: string,
    options: CandleOptions | BrokerCandleOptions,
  ): Promise<Candle[]> {
    const { apiKey, verboseLogging, ...rest } = options as CandleOptions;
    const response = await this._call(
      broker,
      call,
      { asset, ...rest, verbose_logging: verboseLogging },
      { apiKey, timeout: effectiveTimeout(rest.timeout) },
    );
    const rows = response.json();
    return Candle.fromRows(Array.isArray(rows) ? rows : []);
  }

  private async _getSaved(
    broker: BrokerName,
    asset: string,
    options: SavedOptions,
  ): Promise<SavedCandles> {
    const { apiKey, ...rest } = options;
    const response = await this._call(broker, "saved", { asset, ...rest }, { apiKey });
    return SavedCandles.fromPayload(response.json());
  }

  private async _getTimeframes(broker: BrokerName, apiKey?: string): Promise<TimeframeInfo[]> {
    const payload = (await this._call(broker, "timeframes", {}, { apiKey })).json();
    return TimeframeInfo.fromRows(isRecordLike(payload) ? payload["timeframes"] : []);
  }

  private async _getScreenshot(
    broker: BrokerName,
    asset: string,
    options: ScreenshotOptions,
  ): Promise<Buffer> {
    const { apiKey, emaPeriod, zzDepth, zzDeviation, zzBackstep, ...rest } = options;
    const response = await this._call(
      broker,
      "screenshot",
      {
        asset,
        ...rest,
        ema_period: emaPeriod,
        zz_depth: zzDepth,
        zz_deviation: zzDeviation,
        zz_backstep: zzBackstep,
      },
      { apiKey },
    );
    if (!response.contentType.startsWith("image/")) {
      throw new ALLError(
        `Expected an image from ${route(broker, "screenshot")} but got Content-Type ` +
          `'${response.contentType}' (status ${response.status}). The server may have ` +
          "returned an error; check the asset/time parameter values.",
        { status: response.status, url: redactUrl(response.url) ?? response.url },
      );
    }
    return response.content;
  }

  private async _getResult(
    broker: BrokerName,
    asset: string,
    options: ResultOptions,
  ): Promise<TradeResult> {
    const { apiKey, ...rest } = options;
    const response = await this._call(broker, "result", { asset, ...rest }, { apiKey });
    return new TradeResult(response.json());
  }

  private async _getAnalysis(
    broker: BrokerName,
    call: string,
    params: Record<string, ParamValue>,
    apiKey?: string,
  ): Promise<Analysis> {
    const response = await this._call(broker, call, params, {
      apiKey,
      slow: config.ANALYSIS_TIMEOUT,
    });
    return new Analysis(response.json());
  }

  /** Drop all client-side cached responses. */
  clearCache(): void {
    this._cache.clear();
  }

  // ------------------------------------------------------------------
  // Asset data
  // ------------------------------------------------------------------
  /** List every tradable asset with open/closed state and payouts. */
  async assets(options: AssetsOptions = {}): Promise<Asset[]> {
    const { account = null, ...rest } = options;
    return this._getAssets("quotex", { account }, rest);
  }

  // ------------------------------------------------------------------
  // Candles
  // ------------------------------------------------------------------
  /** Fetch recent candles for `asset` (default ~2h of 1m bars). */
  candles(asset: string, options: CandleOptions = {}): Promise<Candle[]> {
    return this._getCandles("quotex", "candles", asset, options);
  }

  /** Fetch candle history for `asset` (same parameters as candles). */
  history(asset: string, options: CandleOptions = {}): Promise<Candle[]> {
    return this._getCandles("quotex", "history", asset, options);
  }

  // ------------------------------------------------------------------
  // Saved candles
  // ------------------------------------------------------------------
  /** Fetch server-side saved candles (scanned from the 5s archive). */
  saved(asset: string, options: SavedOptions = {}): Promise<SavedCandles> {
    return this._getSaved("quotex", asset, options);
  }

  /** List the timeframes the saved-candles API can build. */
  timeframes(options: { apiKey?: string } = {}): Promise<TimeframeInfo[]> {
    return this._getTimeframes("quotex", options.apiKey);
  }

  // ------------------------------------------------------------------
  // Chart screenshots
  // ------------------------------------------------------------------
  /** Download a chart screenshot (PNG bytes) for `asset`. */
  screenshot(asset: string, options: ScreenshotOptions = {}): Promise<Buffer> {
    return this._getScreenshot("quotex", asset, options);
  }

  // ------------------------------------------------------------------
  // Trade result
  // ------------------------------------------------------------------
  /** Check a past trade entry (call/put at HH:MM) and its outcome(s). */
  result(asset: string, options: ResultOptions): Promise<TradeResult> {
    return this._getResult("quotex", asset, options);
  }

  // ------------------------------------------------------------------
  // Signals and analysis
  // ------------------------------------------------------------------
  /** Next-candle direction for `asset`. */
  signal(asset: string, options: SignalOptions = {}): Promise<Analysis> {
    const { apiKey, ...rest } = options;
    return this._getAnalysis("quotex", "signal", { asset, ...rest }, apiKey);
  }

  /** Market read for `asset`: direction, confidence and the full analysis. */
  async analyzer(asset: string, options: AnalyzerOptions = {}): Promise<Analysis> {
    const { version = "v4", ...rest } = options;
    if (!["v3", "v4", "v5", "v6"].includes(version)) {
      throw new ValidationError(`Invalid version '${version}'. Valid values: v3, v4, v5, v6.`);
    }
    return this._getAnalysis(
      "quotex",
      `analyzer_${version}`,
      analysisParams(asset, rest),
      rest.apiKey,
    );
  }

  /** Trend, support/resistance zones, movement and a safety read. */
  async marketTrend(asset: string, options: AnalysisOptions = {}): Promise<Analysis> {
    return this._getAnalysis(
      "quotex",
      "market_trend",
      analysisParams(asset, options),
      options.apiKey,
    );
  }

  /** Upcoming entries between two times of the day. */
  async future(options: FutureOptions): Promise<FutureSignals> {
    const { assets } = options;
    const response = await this._call(
      "quotex",
      "future",
      {
        start_time: options.startTime,
        end_time: options.endTime,
        asset: Array.isArray(assets) ? assets.join(",") : assets,
        timezone: options.timezone,
        timeframe: options.timeframe,
        days: options.days,
        mode: options.mode,
        min_percentage: options.minPercentage,
        filter: options.filter,
        separate: options.separate,
        data_type: options.dataType,
        start_date: options.startDate,
        end_date: options.endDate,
        adb_percentage: options.adbPercentage,
        advancebacktest: options.advanceBacktest,
        removeduplicate: options.removeDuplicate,
      },
      { apiKey: options.apiKey, slow: config.ANALYSIS_TIMEOUT },
    );
    return FutureSignals.fromPayload(response.json());
  }

  /**
   * Find the asset shown in a chart image.
   *
   * `image` is the image bytes, or the path of an image file (20 MiB at most).
   * This can take a minute or more.
   */
  async check(image: Uint8Array | string, options: { apiKey?: string } = {}): Promise<ImageCheck> {
    const size = typeof image === "string" ? (await stat(image)).size : image.byteLength;
    if (size === 0) throw new ValidationError("The image is empty.");
    if (size > config.MAX_IMAGE_BYTES) {
      throw new ValidationError("The image is larger than 20 MiB.");
    }
    const body = typeof image === "string" ? await readFile(image) : Buffer.from(image);
    const response = await this._call("quotex", "check", {}, {
      apiKey: options.apiKey,
      slow: config.CHECK_TIMEOUT,
      body,
    });
    return new ImageCheck(response.json());
  }

  // ------------------------------------------------------------------
  // Fan-out
  // ------------------------------------------------------------------
  /**
   * Fetch candles for many assets concurrently; per-asset failures never
   * abort. Returns `{ [symbol]: Candle[] | Error }`.
   */
  async scan(
    symbols: Iterable<string>,
    options: ScanOptions & Partial<CandleOptions> = {},
  ): Promise<Record<string, Candle[] | Error>> {
    const { concurrency, ...candleOptions } = options;
    return this._scan(symbols, concurrency, (s) => this.candles(s, candleOptions));
  }

  private async _scan(
    symbols: Iterable<string>,
    concurrency: number | undefined,
    fetch: (symbol: string) => Promise<Candle[]>,
  ): Promise<Record<string, Candle[] | Error>> {
    const list = [...symbols];
    const limit = Math.max(1, Math.min(this._maxConcurrency, concurrency ?? this._maxConcurrency));
    const results: Record<string, Candle[] | Error> = {};
    let index = 0;

    const workers: Promise<void>[] = [];
    for (let w = 0; w < Math.min(limit, list.length); w += 1) {
      workers.push(
        (async () => {
          while (index < list.length) {
            const current = index;
            index += 1;
            const symbol = list[current];
            if (symbol === undefined) break;
            try {
              results[symbol] = await fetch(symbol);
            } catch (err) {
              results[symbol] = err instanceof Error ? err : new Error(String(err));
            }
          }
        })(),
      );
    }
    await Promise.all(workers);
    return results;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
/** The server-side 'timeout' param hints at feed latency; pad for transport. */
function effectiveTimeout(paramTimeout: number | null | undefined): number | null {
  if (paramTimeout === null || paramTimeout === undefined) return null;
  return paramTimeout + 5.0;
}

/** Async SDK client — same surface as `Client` (all methods promise-based). */
export class AsyncClient extends Client {}
