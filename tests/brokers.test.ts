import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { BROKERS, products, route, type BrokerName } from "../src/brokers.js";
import { Client } from "../src/client.js";
import * as config from "../src/config.js";
import { AuthenticationError, MaintenanceError, ServerError, ValidationError } from "../src/errors.js";
import { Analysis, FutureSignals } from "../src/models/analysis.js";
import { ENDPOINT_PARAMS, allowedParams, validateParams } from "../src/params.js";
import { Transport } from "../src/transport.js";
import { startFakeServer, type FakeServer } from "./fakeServer.js";

let server: FakeServer;

beforeAll(async () => {
  server = await startFakeServer();
});
afterAll(async () => {
  await server.close();
});
beforeEach(() => {
  for (const name of Object.keys(process.env)) {
    if (name === "ATA_API_KEY" || name.startsWith("ATA_KEY_")) delete process.env[name];
  }
});

const client = (opts: ConstructorParameters<typeof Client>[0] = {}) =>
  new Client({ apiKey: "ap_test", updatePolicy: "off", baseUrl: server.baseUrl, ...opts });

describe("routes and keys", () => {
  it("knows a product for every call", () => {
    const seen = new Set<string>();
    for (const broker of Object.keys(BROKERS) as BrokerName[]) {
      for (const call of Object.keys(ENDPOINT_PARAMS)) {
        const [main] = products(broker, call);
        if (main) seen.add(main);
        else expect(broker).not.toBe("quotex");
      }
    }
    expect([...seen].sort()).toEqual([...config.PRODUCTS].sort());
    expect(route("binolla", "analyzer_v6")).toBeUndefined();
  });

  it("uses each broker's own key", async () => {
    const ata = client({
      apiKey: undefined,
      keys: { "pocket-quotes": "ap_po", "binolla-saved": "ap_bi" },
    });
    await ata.pocket.candles("EURUSD_otc");
    expect(server.last).toMatchObject({ path: "/po_candles", auth: "Bearer ap_po" });
    await ata.binolla.timeframes(); // included with the saved-candles key
    expect(server.last).toMatchObject({ path: "/bi_timeframes", auth: "Bearer ap_bi" });
    await expect(ata.binolla.candles("EURUSD_otc")).rejects.toThrow(AuthenticationError);
    await expect(ata.binolla.candles("EURUSD_otc")).rejects.toThrow(/ATA_KEY_BINOLLA_QUOTES/);
    process.env.ATA_KEY_POCKET_ANALYZER_V4 = "ap_env";
    await ata.pocket.analyzer("EURUSD_otc");
    expect(server.last?.auth).toBe("Bearer ap_env");
    ata.close();
  });
});

describe("brokers", () => {
  it.each([
    ["pocket", "po"],
    ["binolla", "bi"],
  ] as const)("%s offers the shared calls", async (name, prefix) => {
    const ata = client();
    const broker = ata[name];
    const at = (call: string) => expect(server.last?.path).toBe(`/${prefix}_${call}`);
    expect((await broker.assets()).length).toBeGreaterThan(0);
    at("assets");
    expect((await broker.candles("EURUSD_otc", { hours: 2 })).length).toBeGreaterThan(0);
    at("candles");
    expect((await broker.history("EURUSD_otc")).length).toBeGreaterThan(0);
    at("history");
    expect((await broker.saved("EURUSD_otc", { count: 3 })).length).toBe(3);
    at("saved");
    expect((await broker.timeframes())[0]?.seconds).toBe(5);
    at("timeframes");
    expect((await broker.screenshot("EURUSD_otc", { emaPeriod: 20, ema: false })).length).toBe(72);
    at("ss_pro_v2");
    expect(server.last?.query).toEqual({ asset: "EURUSD_otc", ema: "false", ema_period: "20" });
    await broker.result("EURUSD_otc", { time: "20:00", direction: "call", date: "2026-12-01" });
    at("result");
    expect(server.last?.query["date"]).toBe("2026-12-01");
    expect((await broker.analyzer("EURUSD_otc", { checkOpen: false })).side).toBe("put");
    at("analyzer_v4");
    expect((await broker.marketTrend("EURUSD_otc")).side).toBeNull();
    at("market_trend");
    ata.close();
  });

  it("caches assets per broker", async () => {
    const ata = client();
    const hits = () => [server.hits["/qx_assets"] ?? 0, server.hits["/po_assets"] ?? 0] as const;
    const [qx, po] = hits();
    await ata.assets();
    await ata.pocket.assets();
    await ata.pocket.assets({ onlyOpen: true });
    expect(hits()).toEqual([qx + 1, po + 1]);
    await ata.pocket.assets({ refresh: true });
    expect(hits()).toEqual([qx + 1, po + 2]);
    ata.close();
  });

  it("applies each broker's symbol and parameter rules", async () => {
    expect(validateParams("candles", { asset: "#AAPL" }, "pocket")).toEqual([["asset", "#AAPL"]]);
    expect(validateParams("saved", { asset: "0700.HK_otc" }, "binolla")).toHaveLength(1);
    expect(() => validateParams("candles", { asset: "#AAPL" })).toThrow(ValidationError);
    expect(() => validateParams("candles", { asset: "#AAPL" }, "binolla")).toThrow(ValidationError);
    expect(() => validateParams("signal", { asset: "EURUSD_otc" }, "pocket")).toThrow(ValidationError);
    expect(() => validateParams("candles", { asset: "EURUSD_otc", offset: 60 }, "pocket")).toThrow(
      /Unknown parameter/,
    );
    expect(allowedParams("assets", "binolla")).toEqual([]);

    const ata = client();
    await ata.pocket.candles("#AAPL");
    expect(server.last?.query["asset"]).toBe("#AAPL"); // '#' survives URL encoding
    const found = await ata.pocket.scan(["#AAPL", "bad symbol"], { hours: 1 });
    expect(found["#AAPL"]).toBeInstanceOf(Array);
    expect(found["bad symbol"]).toBeInstanceOf(ValidationError);
    ata.close();
  });
});

describe("new Quotex calls", () => {
  it("reads a signal", async () => {
    const ata = client();
    const signal = await ata.signal("EURUSD_otc", { timeframe: "1m" });
    expect(signal.success).toBe(true);
    expect(signal.asset).toBe("EURUSD_otc");
    expect(signal.direction).toBe("UP");
    expect(signal.side).toBe("call");
    expect(signal.confidence).toBe(71.5);
    expect(signal.reason).toBe("momentum");
    ata.close();
  });

  it("picks the analyzer version", async () => {
    const ata = client();
    for (const [version, path] of [
      ["v3", "/qx_analyzer"],
      ["v4", "/qx_analyzer_v4"],
      ["v5", "/qx_analyzer_v5"],
      ["v6", "/qx_analyzer_v6"],
    ] as const) {
      expect((await ata.analyzer("EURUSD_otc", { version })).side).toBe("put");
      expect(server.last?.path).toBe(path);
    }
    await expect(ata.analyzer("EURUSD_otc", { version: "v9" as never })).rejects.toThrow(ValidationError);
    await expect(ata.analyzer("EURUSD_otc", { version: "v3", hours: 2 })).rejects.toThrow(ValidationError);
    ata.close();
  });

  it("sends switches as true and false", async () => {
    const ata = client();
    await ata.marketTrend("EURUSD_otc", {
      backtest: false,
      checkOpen: true,
      timeframes: ["1m", "5m"],
      marketType: "otc",
    });
    expect(server.last?.query).toEqual({
      asset: "EURUSD_otc",
      timeframes: "1m,5m",
      market_type: "otc",
      backtest: "false",
      check_open: "true",
    });
    ata.close();
  });

  it("reports a closed asset without throwing", () => {
    const closed = new Analysis({ success: false, message: "Asset is currently closed" });
    expect(closed.success).toBe(false);
    expect(closed.message).toBe("Asset is currently closed");
    expect([closed.direction, closed.side, closed.confidence]).toEqual(["", null, 0]);
  });

  it("finds future signals", async () => {
    const ata = client();
    const found = await ata.future({
      startTime: "06:00",
      endTime: "08:00",
      assets: ["EURUSD_otc", "USDBDT_otc"],
      removeDuplicate: false,
    });
    expect(found.success).toBe(true);
    expect(found.signals[0]?.entryTime).toBe("06:01");
    expect(server.last?.query).toMatchObject({
      asset: "EURUSD_otc,USDBDT_otc",
      removeduplicate: "off",
    });
    const window = { startTime: "06:00", endTime: "08:00" };
    await expect(ata.future({ ...window, assets: Array(21).fill("EURUSD_otc") })).rejects.toThrow(
      ValidationError,
    );
    await expect(ata.future({ ...window, mode: "fast" as never })).rejects.toThrow(ValidationError);

    const failed = FutureSignals.fromPayload([{ error: "Start time cannot be after end time" }]);
    expect(failed.success).toBe(false);
    expect(failed.error).toMatch(/^Start time/);
    expect(failed.signals).toEqual([]);
    ata.close();
  });

  it("checks an image from bytes and from disk", async () => {
    const ata = client();
    const found = await ata.check(Buffer.from([0x89, 0x50, 0x00, 0xff]));
    expect(found.asset).toBe("EURUSD_otc");
    expect(found.signal?.side).toBe("call");
    expect(server.last).toMatchObject({ method: "POST", path: "/qx_check" });
    expect(server.last?.body).toEqual(Buffer.from([0x89, 0x50, 0x00, 0xff]));

    const dir = await mkdtemp(path.join(os.tmpdir(), "ata-"));
    try {
      const file = path.join(dir, "chart.png");
      await writeFile(file, "from-disk");
      await ata.check(file);
      expect(server.last?.body?.toString()).toBe("from-disk");
    } finally {
      await rm(dir, { recursive: true });
    }
    await expect(ata.check(new Uint8Array())).rejects.toThrow(ValidationError);
    await expect(ata.check(Buffer.alloc(config.MAX_IMAGE_BYTES + 1))).rejects.toThrow(ValidationError);
    ata.close();
  });

  it("validates screenshot options", () => {
    const sent = Object.fromEntries(
      validateParams("screenshot", {
        asset: "EURUSD_otc",
        channel: "mid",
        patterns: "all",
        zigzag: true,
        zzf: 0.05,
      }),
    );
    expect(sent).toMatchObject({ channel: "mid", patterns: "all", zigzag: "true", zzf: "0.05" });
    for (const bad of [{ channel: "low" }, { snr: "new" }, { zzf: 0.5 }, { theme: "a b" }, { ema: "no" }]) {
      expect(() => validateParams("screenshot", { asset: "EURUSD_otc", ...bad })).toThrow(ValidationError);
    }
  });
});

describe("timeouts, maintenance and User-Agent", () => {
  it("uses the client timeout, and more time for slow calls by default", async () => {
    const seen: Array<number | null | undefined> = [];
    const spy = vi.spyOn(Transport.prototype, "request").mockImplementation(async (_m, _p, opts) => {
      seen.push(opts?.timeout);
      throw new ServerError("stop");
    });
    const run = async (ata: Client) => {
      await ata.candles("EURUSD_otc").catch(() => {});
      await ata.signal("EURUSD_otc").catch(() => {});
      await ata.candles("EURUSD_otc", { timeout: 20 }).catch(() => {});
    };
    await run(client());
    await run(client({ timeout: 7 }));
    spy.mockRestore();
    expect(seen).toEqual([null, config.ANALYSIS_TIMEOUT, 25, 7, 7, 25]);
  });

  it("raises maintenance at once, without retrying", async () => {
    const transport = new Transport({ baseUrl: server.baseUrl, maxRetries: 3 });
    const err = await transport.request("GET", "/qx_maintenance").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MaintenanceError);
    expect(err).toBeInstanceOf(ServerError);
    expect((err as MaintenanceError).retryAfter).toBe(600);
    expect(server.hits["/qx_maintenance"]).toBe(1);
    transport.close();
  });

  it("sends a browser User-Agent on GET and POST", async () => {
    const ata = client();
    for (const call of [() => ata.pocket.candles("#AAPL"), () => ata.check(Buffer.from("png"))]) {
      server.lastUserAgent = null;
      await call();
      expect(server.lastUserAgent).toMatch(/^Mozilla\/5\.0/);
    }
    ata.close();
  });
});
