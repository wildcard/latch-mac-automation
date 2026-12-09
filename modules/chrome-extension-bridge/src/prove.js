// Click and long-run proof, never run automatically. Connects through the extension, runs the profile guard, then repeatedly
// opens a tab of its own, clicks a link and types with page-level CDP input events (Input.dispatchMouseEvent / dispatchKeyEvent),
// reads the result, takes a page screenshot and closes the tab. No OS mouse or keyboard events, no form submit, and the only
// network page is example.com.
//   node src/prove.js --config <config.json> --out <dir> [--minutes 45] [--interval-sec 120] [--reconnect-every 5]
import fs from "node:fs";
import path from "node:path";
import { assertWorkProfile } from "./account.js";
import { loadConfig } from "./config.js";
import { connectExtension } from "./connect.js";
import { makeLogger } from "./log.js";

const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
const cfgPath = arg("config", process.env.CHROME_EXT_BRIDGE_CONFIG);
const outDir = arg("out");
const minutes = Number(arg("minutes", "45"));
const intervalSec = Number(arg("interval-sec", "120"));
const reconnectEvery = Number(arg("reconnect-every", "5"));
if (!cfgPath || !outDir || !path.isAbsolute(outDir) || !(minutes > 0) || !(intervalSec >= 5) || !(reconnectEvery >= 1)) {
  console.error("usage: node src/prove.js --config <config.json> --out <absolute dir> [--minutes 45] [--interval-sec 120] [--reconnect-every 5]");
  process.exit(64);
}
const config = loadConfig(cfgPath);
fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
const events = fs.openSync(path.join(outDir, "events.jsonl"), "a", 0o600);
const log = makeLogger();
const emit = (type, data = {}) => {
  const line = log.redact(JSON.stringify({ t: new Date().toISOString(), type, ...data }));
  fs.writeSync(events, line + "\n");
  console.log(line);
};

const PAGE = `<!doctype html><title>click-proof</title><button id=b onclick="window.__r.clicks.push({trusted:event.isTrusted,x:event.clientX,y:event.clientY})">go</button>
<input id=i onkeydown="window.__r.keys.push({trusted:event.isTrusted,k:event.key})"><a id=a href="https://example.com/">link</a><script>window.__r={clicks:[],keys:[]}</script>`;

async function cycle(context, n) {
  const started = Date.now();
  const out = { cycle: n };
  const page = await context.newPage();
  try {
    await page.setContent(PAGE);
    await page.click("#b");
    await page.click("#i");
    await page.keyboard.type("latch");
    const r = await page.evaluate(() => ({ ...window.__r, value: document.getElementById("i").value }));
    out.local = { clicks: r.clicks.length, clicksTrusted: r.clicks.every((c) => c.trusted), keys: r.keys.length, keysTrusted: r.keys.every((k) => k.trusted), typed: r.value === "latch" };
    // A trusted click on a link: the browser itself navigates to the harmless page.
    await Promise.all([page.waitForURL("https://example.com/**", { timeout: 30000, waitUntil: "domcontentloaded" }), page.click("#a")]);
    out.afterClick = { host: new URL(page.url()).hostname, title: (await page.title()).slice(0, 60), text: ((await page.textContent("body")) || "").trim().slice(0, 40) };
    await page.click("body"); // a click on the page body: read-only
    await page.screenshot({ path: path.join(outDir, `cycle-${String(n).padStart(2, "0")}.png`) });
    out.ok = out.local.clicks === 1 && out.local.clicksTrusted && out.local.typed && out.local.keysTrusted && out.afterClick.host === "example.com" && out.afterClick.title === "Example Domain";
  } catch (err) {
    out.ok = false;
    out.error = log.redact(String(err?.message || err)).split("\n")[0].slice(0, 200);
  } finally {
    try { await page.close(); } catch {}
  }
  out.pagesAfter = context.pages().length;
  out.ms = Date.now() - started;
  emit("cycle", out);
  return out.ok;
}

let browser = null;
let stop = false;
let closing = false;
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { stop = true; });
async function connect() {
  const t0 = Date.now();
  browser = await connectExtension(config, { log, timeout: 120000 });
  const context = browser.contexts()[0];
  if (!context) throw new Error("no browser context");
  const connectMs = Date.now() - t0;
  const email = await assertWorkProfile(context, config.workEmail); // throws on mismatch or unknown: nothing else runs
  emit("connected", { connectMs, guardOk: true, email: email === config.workEmail.toLowerCase() ? "matches-work-email" : "other" });
  let dropped = false;
  const mine = browser;
  mine.on("disconnected", () => { if (!stop && !closing && mine === browser) { dropped = true; emit("dropped"); } });
  return { context, wasDropped: () => dropped };
}

let failures = 0, total = 0, session = null;
const end = Date.now() + minutes * 60000;
try {
  session = await connect();
  for (let n = 1; !stop && Date.now() < end; n++) {
    if (n > 1 && (n - 1) % reconnectEvery === 0 || session.wasDropped()) {
      emit("reconnecting");
      closing = true;
      try { await browser.close(); } catch {}
      browser = null;
      closing = false;
      session = await connect();
    }
    total++;
    if (!(await cycle(session.context, n))) failures++;
    const wake = Math.min(end, Date.now() + intervalSec * 1000);
    while (!stop && Date.now() < wake) await new Promise((r) => setTimeout(r, 1000));
  }
  emit("done", { cycles: total, failures });
  process.exitCode = failures === 0 && total > 0 ? 0 : 1;
} catch (err) {
  emit("fatal", { error: log.redact(String(err?.message || err)).split("\n")[0].slice(0, 200), code: err?.code });
  process.exitCode = err?.code === "MISMATCH" ? 2 : 1;
} finally {
  closing = true;
  try { await browser?.close(); } catch {}
  fs.closeSync(events);
}
