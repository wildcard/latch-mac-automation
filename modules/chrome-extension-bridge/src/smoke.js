// Smoke test, never run automatically. Connects through the extension, opens one tab at the account page in the bridge's
// tab group, prints the profile directory and the signed-in email, closes the tab, disconnects.
import { probeAccount } from "./account.js";
import { loadConfig } from "./config.js";
import { connectExtension } from "./connect.js";
import { makeLogger } from "./log.js";

const cfgPath = process.argv[2] === "--config" ? process.argv[3] : process.env.CHROME_EXT_BRIDGE_CONFIG;
if (!cfgPath) { console.error("usage: node src/smoke.js --config <config.json>"); process.exit(64); }
const config = loadConfig(cfgPath);
const log = makeLogger();
let browser;
try {
  browser = await connectExtension(config, { log, timeout: 120000 });
  const context = browser.contexts()[0];
  if (!context) throw new Error("no browser context");
  const r = await probeAccount(context, config.workEmail);
  console.log(`profile=${config.chromeProfileDir}`);
  console.log(`email=${r.email ?? "<unknown>"}`);
  console.log(`matches_work_email=${r.state === "ok"}`);
} catch (err) {
  console.error("SMOKE_FAILED:", log.redact(err?.message || String(err)));
  process.exitCode = 1;
} finally {
  // For an extension connection close() only closes our websocket; it does not quit Chrome.
  try { await browser?.close(); } catch {}
}
