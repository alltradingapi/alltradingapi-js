/**
 * Signals and market analysis for Quotex, Pocket Option and Binolla.
 *
 * Run:
 *   npm install alltradingapi
 *   node examples/04_signals.mjs
 *
 * Needs ATA_API_KEY, or one key per product (e.g. ATA_KEY_QUOTEX_SIGNALS,
 * ATA_KEY_POCKET_ANALYZER_V4, ATA_KEY_BINOLLA_ANALYZER_V4).
 */

import { ALLError, Client, MaintenanceError } from "alltradingapi";

const ASSET = "EURUSD_otc";
const ata = new Client();

const reads = {
  "Quotex signal": () => ata.signal(ASSET, { timeframe: "1m" }),
  "Pocket Option analyzer": () => ata.pocket.analyzer(ASSET),
  "Binolla analyzer": () => ata.binolla.analyzer(ASSET),
};

for (const [name, read] of Object.entries(reads)) {
  try {
    const found = await read();
    if (found.success) {
      console.log(`${name}: ${found.direction} (${found.confidence}%) ${found.reason}`);
    } else {
      console.log(`${name}: no read - ${found.message}`);
    }
  } catch (err) {
    if (err instanceof MaintenanceError) {
      console.log(`maintenance, try again in ${err.retryAfter} s`);
      break;
    }
    if (!(err instanceof ALLError)) throw err;
    console.log(`${name}: ${err.message}`);
  }
}
ata.close();
