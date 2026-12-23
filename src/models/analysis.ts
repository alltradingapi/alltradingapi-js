/** Models for signals, analyzers, market trend, future signals and image checks. */

import { isRecordLike, type RecordLike } from "../types.js";
import { APIObject } from "./base.js";

function record(value: unknown): RecordLike {
  return isRecordLike(value) ? value : {};
}

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function text(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

/**
 * A market read from the signal, analyzer and market-trend APIs.
 *
 * The common answers are getters; everything else the API returned is still
 * there through `.get()`, `.raw` or `.toJSON()`.
 */
export class Analysis extends APIObject {
  /** False when the API could not read the market (e.g. asset closed). */
  get success(): boolean {
    return Boolean(this._data["success"]);
  }

  /** Why there is no read; empty on success. */
  get message(): string {
    return text(this._data["message"]) || text(this._data["error"]);
  }

  private get _prediction(): RecordLike {
    const analysis = record(this._data["analysis"]);
    const direct = analysis["next_candle_prediction"];
    if (isRecordLike(direct)) return direct;
    return record(record(analysis["trend"])["next_candle_prediction"]);
  }

  private get _summary(): RecordLike {
    return record(this._data["executive_summary"]);
  }

  get asset(): string {
    const analysis = record(this._data["analysis"]);
    const holders = [
      record(this._data["asset_info"]),
      record(analysis["asset_info"]),
      analysis,
      this._data,
    ];
    for (const holder of holders) {
      const value = holder["asset"];
      if (typeof value === "string") return value;
    }
    return "";
  }

  /** `UP`, `DOWN`, `NEUTRAL`, `UNKNOWN` or empty. */
  get direction(): string {
    return text(this._prediction["direction"] ?? this._summary["recommended_trade_direction"]);
  }

  /** `"call"`, `"put"`, or `null` when there is no clear side. */
  get side(): "call" | "put" | null {
    const direction = this.direction.toUpperCase();
    if (direction === "UP") return "call";
    if (direction === "DOWN") return "put";
    return null;
  }

  /** Confidence of the read, 0..100. */
  get confidence(): number {
    return num(this._prediction["confidence"] ?? this._summary["directional_conviction_score"]);
  }

  /** Short explanation of the read. */
  get reason(): string {
    return text(this._prediction["reason"]) || text(this._summary["headline_note"]);
  }
}

/** One upcoming entry from `/qx_future`. */
export class FutureSignal extends APIObject {
  get asset(): string {
    return text(this._data["asset"]);
  }

  get entryTime(): string {
    return text(this._data["entry_time"]);
  }

  /** Direction as the API sent it; empty when the mode gives none. */
  get mainDirection(): string {
    return text(this._data["main_direction"]);
  }
}

/** The answer of `/qx_future`. */
export class FutureSignals extends APIObject {
  get success(): boolean {
    return this.error === "";
  }

  /** Why no signals were made; empty on success. */
  get error(): string {
    return text(this._data["error"]);
  }

  get signals(): FutureSignal[] {
    return FutureSignal.fromRows(this._data["signals"]);
  }

  /** Accept the object envelope or the API's `[{"error": ...}]` list. */
  static fromPayload(payload: unknown): FutureSignals {
    return new FutureSignals(Array.isArray(payload) ? payload.find(isRecordLike) : payload);
  }
}

/** The answer of `/qx_check`: the asset seen in a chart image. */
export class ImageCheck extends APIObject {
  /** Symbol found in the image; empty when none was recognised. */
  get asset(): string {
    return text(this._data["asset"]);
  }

  /** Signal for that asset, when the API attached one. */
  get signal(): Analysis | null {
    const value = this._data["signal"];
    return isRecordLike(value) ? new Analysis(value) : null;
  }
}

/** One timeframe the saved-candles API can build. */
export class TimeframeInfo extends APIObject {
  get label(): string {
    return text(this._data["label"]);
  }

  get seconds(): number {
    return Math.trunc(num(this._data["seconds"]));
  }
}
