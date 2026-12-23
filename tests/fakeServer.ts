/**
 * A real HTTP server for end-to-end transport tests (localhost only).
 *
 * Canned routes mirror the live API contract, including error envelopes,
 * Retry-After on 429, gzip responses, and a PNG screenshot endpoint.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, "fixtures");

function load(name: string): Buffer {
  return readFileSync(path.join(FIXTURES, name));
}

function loadJson(name: string): unknown {
  return JSON.parse(load(name).toString("utf-8"));
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extra: Record<string, string> = {},
): void {
  const body = Buffer.from(JSON.stringify(payload), "utf-8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extra,
    "Content-Length": String(body.length),
  });
  res.end(body);
}

function sendGzipJson(res: ServerResponse, payload: unknown): void {
  const body = gzipSync(Buffer.from(JSON.stringify(payload), "utf-8"));
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Encoding": "gzip",
    "Content-Length": String(body.length),
  });
  res.end(body);
}

export interface FakeServer {
  baseUrl: string;
  close(): Promise<void>;
  /** Request counts per path (query string stripped). */
  hits: Record<string, number>;
  lastUserAgent: string | null;
  /** The last request, decoded. */
  last: {
    method: string;
    path: string;
    query: Record<string, string>;
    auth: string;
    body: Buffer | null;
  } | null;
}

const SIGNAL = {
  success: true,
  analysis: {
    asset: "EURUSD_otc",
    trend: {
      trend: "up",
      next_candle_prediction: { direction: "UP", confidence: 71.5, reason: "momentum" },
    },
  },
};
const ANALYZER = {
  success: true,
  analysis: {
    asset_info: { asset: "EURUSD_otc" },
    next_candle_prediction: { direction: "DOWN", confidence: 64, reason: "rejection" },
  },
};
const TREND = {
  success: true,
  asset_info: { asset: "EURUSD_otc" },
  executive_summary: {
    recommended_trade_direction: "NEUTRAL",
    directional_conviction_score: 40.2,
    headline_note: "range",
  },
};

/** Answers of the newer APIs, by route without the broker prefix. */
const NEW_ROUTES: Record<string, unknown> = {
  signal: SIGNAL,
  analyzer: ANALYZER,
  analyzer_v4: ANALYZER,
  analyzer_v5: ANALYZER,
  analyzer_v6: ANALYZER,
  market_trend: TREND,
  timeframes: { base_period: 5, timeframes: [{ label: "5s", seconds: 5 }] },
  future: { signals: [{ asset: "EURUSD_otc", entry_time: "06:01", main_direction: "" }] },
};

export async function startFakeServer(): Promise<FakeServer> {
  const state: FakeServer = {
    baseUrl: "",
    close: async () => {},
    hits: {},
    lastUserAgent: null,
    last: null,
  };

  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    const target = new URL(req.url ?? "/", "http://127.0.0.1");
    // Pocket Option and Binolla answer like their Quotex twins.
    const parsedPath = target.pathname;
    const twin = parsedPath.replace(/^\/(po|bi)_/, "/qx_");
    state.hits[parsedPath] = (state.hits[parsedPath] ?? 0) + 1;
    state.lastUserAgent = req.headers["user-agent"] ?? null;

    state.last = {
      method: req.method ?? "",
      path: parsedPath,
      query: Object.fromEntries(target.searchParams),
      auth: req.headers["authorization"] ?? "",
      body: null,
    };

    const readBody = (): Promise<Buffer> => {
      return new Promise((resolve) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => resolve(Buffer.concat(chunks)));
      });
    };

    if (req.method === "POST") {
      void readBody().then((body) => {
        if (state.last) state.last.body = body;
        if (parsedPath === "/qx_check") {
          sendJson(res, 200, { asset: "EURUSD_otc", signal: SIGNAL });
        } else if (parsedPath === "/qx_429") {
          sendJson(res, 429, { error: "Rate limit reached." }, { "Retry-After": "1" });
        } else if (parsedPath === "/qx_500") {
          sendJson(res, 500, { error: "boom" });
        } else {
          sendJson(res, 404, { error: "not found" });
        }
      });
      return;
    }

    const fresh = NEW_ROUTES[twin.slice(4)];
    if (fresh !== undefined) {
      sendJson(res, 200, fresh);
    } else if (parsedPath === "/qx_maintenance") {
      sendJson(res, 503, { error: "Under maintenance.", maintenance: true }, { "Retry-After": "600" });
    } else if (twin === "/qx_assets") {
      const auth = req.headers["authorization"] ?? "";
      if (!(auth.startsWith("Bearer ") || (req.url ?? "").includes("key="))) {
        sendJson(res, 401, { error: "A valid API key is required." });
      } else {
        sendJson(res, 200, loadJson("assets.json"));
      }
    } else if (twin === "/qx_gzip") {
      sendGzipJson(res, loadJson("candles.json"));
    } else if (twin === "/qx_429") {
      sendJson(res, 429, { error: "Rate limit reached." }, { "Retry-After": "1" });
    } else if (twin === "/qx_429_fast") {
      sendJson(res, 429, { error: "Rate limit reached." }, { "Retry-After": "0" });
    } else if (twin === "/qx_500") {
      sendJson(res, 500, { error: "boom" });
    } else if (twin === "/qx_502") {
      sendJson(res, 502, { error: "Upstream feed failure / insufficient candles." });
    } else if (twin === "/qx_400") {
      sendJson(res, 400, { error: "That parameter is not available on this API." });
    } else if (twin === "/qx_401") {
      sendJson(res, 401, { error: "A valid API key is required." });
    } else if (twin === "/qx_403") {
      sendJson(res, 403, { error: "This key does not include that API." });
    } else if (twin === "/qx_ss_pro_v2") {
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 0x30)]);
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": String(png.length) });
      res.end(png);
    } else if (twin === "/qx_truncated") {
      const body = Buffer.from('{"error": "truncat', "utf-8");
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": String(body.length) });
      res.end(body);
    } else if (twin === "/qx_candles") {
      sendJson(res, 200, loadJson("candles.json"));
    } else if (twin === "/qx_history") {
      sendJson(res, 200, loadJson("candles.json"));
    } else if (twin === "/qx_saved") {
      sendJson(res, 200, loadJson("saved.json"));
    } else if (twin === "/qx_result") {
      sendJson(res, 200, loadJson("result.json"));
    } else {
      sendJson(res, 404, { error: "not found" });
    }
  };

  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  state.baseUrl = `http://127.0.0.1:${port}`;
  state.close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  return state;
}
