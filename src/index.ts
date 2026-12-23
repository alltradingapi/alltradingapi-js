/**
 * alltradingapi — JavaScript/TypeScript SDK for the All Trading API.
 *
 * Independent, unofficial API provider. Not affiliated with, endorsed by, or
 * connected to Quotex, Pocket Option or Binolla. This SDK provides market data only; it cannot place
 * trades and is not financial advice.
 *
 * Quick start:
 *
 * ```js
 * import { Client } from "alltradingapi";
 *
 * const ata = new Client({ apiKey: "ap_..." });
 * const candles = await ata.candles("EURUSD_otc");
 * console.log(candles[candles.length - 1].close);
 * console.log((await ata.pocket.analyzer("EURUSD_otc")).side);
 * ata.close();
 * ```
 */

export { VERSION as __version } from "./version.js";
export { AsyncClient, Client } from "./client.js";
export { BROKERS, Broker } from "./brokers.js";
export type { BrokerAssetsOptions, BrokerName, BrokerSavedOptions } from "./brokers.js";
export type {
  AnalysisOptions,
  AnalyzerOptions,
  AssetsOptions,
  BrokerCandleOptions,
  CandleOptions,
  ClientOptions,
  FutureOptions,
  ResultOptions,
  ScreenshotOptions,
  SavedOptions,
  ScanOptions,
  SignalOptions,
} from "./client.js";
export {
  ALLError,
  AuthenticationError,
  ConfigurationError,
  MaintenanceError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
  ServerError,
  TimeoutError,
  TransportError,
  UpdateCheckError,
  UpdateRequiredError,
  UpstreamError,
  ValidationError,
  updateHint,
} from "./errors.js";
export { setLogLevel, logger } from "./logging.js";
export type { LogLevel, Logger } from "./logging.js";
export {
  APIObject,
  Analysis,
  Asset,
  Candle,
  FutureSignal,
  FutureSignals,
  ImageCheck,
  SavedCandles,
  TimeframeInfo,
  TradeOutcome,
  TradeResult,
  coerceOutcome,
  outcomeLost,
  outcomePending,
  outcomeWon,
} from "./models/index.js";
export { allowedParams, validateParams } from "./params.js";
export { Response, Transport } from "./transport.js";
export {
  UPDATE_POLICIES,
  UpdateInfo,
  checkForUpdate,
  coerceUpdatePolicy,
  compareVersions,
  ensureUsable,
  fetchLatest,
  installUpdate,
  isOutdated,
  parseVersion,
  resolvePolicy,
  resetGateState,
  upgradeCommand,
} from "./update.js";
export type { UpdatePolicy } from "./update.js";
export { isValidAsset as validateAsset, redactUrl } from "./utils.js";
export { TTLCache } from "./cache.js";
