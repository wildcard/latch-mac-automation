import fs from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { makeProfileGuard } from "./account.js";
import { connectExtension } from "./connect.js";
import { acquireLock } from "./lock.js";
import { makeLogger } from "./log.js";
import { runOnce } from "./once.js";
import { refreshTarget } from "./refresh.js";
import { writePrivateFile } from "./state-file.js";
import { tokenPresent } from "./token.js";

export const POLL_MS = 5000;
const PROFILE_RECHECK_MS = 30 * 60 * 1000;
const BACKOFF_START_MS = 5000;
const BACKOFF_CAP_MS = 5 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseArgs(argv, env = process.env) {
  const out = { check: false, once: false, noClick: false, keep: false, outputDir: "", target: "", config: env.CHROME_EXT_BRIDGE_CONFIG || "" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--check") out.check = true;
    else if (argv[i] === "--config") out.config = argv[++i] || "";
    else if (argv[i] === "--once") out.once = true;
    else if (argv[i] === "--no-click") out.noClick = true;
    else if (argv[i] === "--keep") out.keep = true;
    else if (argv[i] === "--output-dir") out.outputDir = argv[++i] || "";
    else if (argv[i] === "--target") out.target = argv[++i] || "";
    else throw Object.assign(new Error(`unknown argument ${argv[i]}`), { code: "EUSAGE" });
  }
  return out;
}

// Next attempt is due when forced, first run, near expiry, on the interval, or after the failure backoff (5 min doubling to 60).
export function isDue(st, { force, now, intervalMin, nearExpiryMin }) {
  if (force || st.lastAttempt === 0) return true;
  // The site kept a still-valid cookie and did not re-issue it: nothing to do until that cookie expires.
  if (st.retryAt) return now >= st.retryAt;
  const backoffMs = Math.min(60, 5 * 2 ** Math.max(0, st.failStreak - 1)) * 60 * 1000;
  if (st.failStreak > 0) return now - st.lastAttempt > backoffMs;
  if (st.expiresMs > 0 && st.expiresMs - now < nearExpiryMin * 60 * 1000) return true;
  return now - st.lastAttempt > intervalMin * 60 * 1000;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.config) {
    console.error("usage: node src/daemon.js [--check | --once --output-dir <dir> [--target <name>] [--no-click] [--keep]] --config <config.json>   (or set CHROME_EXT_BRIDGE_CONFIG)");
    process.exit(64);
  }
  const config = loadConfig(args.config);
  const log = makeLogger();

  if (args.check) {
    // No Chrome connection: validates the config file, the Keychain item and the dependency only.
    let dep = true;
    try { createRequire(import.meta.url).resolve("playwright-core"); } catch { dep = false; }
    const tok = tokenPresent({ service: config.keychainService, account: config.keychainAccount });
    console.log(`CONFIG_OK targets=${config.targets.length} token=${tok ? "present" : "missing"} playwright-core=${dep ? "installed" : "missing"}`);
    process.exit(tok && dep ? 0 : 1);
  }

  if (args.once) {
    // One-shot dry run: separate output dir and lock, no status file, no trigger file, no reconnect loop.
    const results = await runOnce(config, { outputDir: args.outputDir, targetName: args.target, allowClick: !args.noClick, keep: args.keep }, log);
    process.exit(results.every((r) => r.ok) ? 0 : 1);
  }

  fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
  const lock = acquireLock(config.lockFile, { legacyLockFile: config.legacyLockFile });
  if (!lock.ok) {
    log("LOCK_EXIT", lock.reason, lock.holder ? `holder=${lock.holder}` : "");
    process.exit(0);
  }
  process.on("exit", lock.release);
  let stopping = false;
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => { stopping = true; lock.release(); process.exit(0); });

  const states = new Map(config.targets.map((t) => [t.name, { lastAttempt: 0, failStreak: 0, expiresMs: 0, retryAt: 0, meta: null }]));
  let context = null;
  let browser = null;

  const writeStatus = () => {
    const targets = {};
    for (const [name, st] of states) targets[name] = { failStreak: st.failStreak, lastAttempt: st.lastAttempt ? new Date(st.lastAttempt).toISOString() : null, last: st.meta };
    try { writePrivateFile(config.statusFile, JSON.stringify({ pid: process.pid, updatedAt: new Date().toISOString(), targets }, null, 2), 262144); } catch (e) { log("STATUS_WRITE_ERR", e?.code || ""); }
  };

  const ensureProfile = makeProfileGuard({ getContext: () => context, email: config.workEmail, log, onMismatch: () => process.exit(2) });

  const runTarget = async (target, force) => {
    const st = states.get(target.name);
    if (!isDue(st, { force, now: Date.now(), intervalMin: config.refreshIntervalMin, nearExpiryMin: config.nearExpiryMin })) return;
    st.lastAttempt = Date.now();
    let r;
    try {
      r = await refreshTarget({ context, config, target, log, ensureProfile });
    } catch (err) {
      st.failStreak++;
      writeStatus();
      throw err;
    }
    if (r.ok) { st.failStreak = 0; st.retryAt = 0; st.expiresMs = r.meta.expiresMs; st.meta = r.meta; }
    else if (r.error === "valid_cookie_not_reissued") { st.failStreak = 0; st.retryAt = r.validUntilMs + 15000; st.meta = { waitingForExpiry: true, retryAt: new Date(st.retryAt).toISOString(), at: new Date().toISOString() }; }
    else { st.failStreak++; st.retryAt = 0; st.meta = { lastError: r.error, at: new Date().toISOString() }; }
    writeStatus();
  };

  const runSession = async () => {
    log("CONNECTING_EXTENSION", `pid=${process.pid}`);
    browser = await connectExtension(config, { log, timeout: 120000 });
    context = browser.contexts()[0];
    log("CONNECTED", `contexts=${browser.contexts().length}`);
    if (!context) throw new Error("no browser context");
    ensureProfile.reset();
    await ensureProfile();
    // Not forced: a reconnect must not re-run sign-ins that are not due (isDue still runs first runs, near expiry and retries).
    for (const t of config.targets) await runTarget(t, false);

    let errStreak = 0;
    while (browser.isConnected() && !stopping) {
      try {
        const force = fs.existsSync(config.triggerFile);
        if (force) { try { fs.unlinkSync(config.triggerFile); } catch {} log("TRIGGER_REFRESH_NOW"); }
        for (const t of config.targets) await runTarget(t, force);
        errStreak = 0;
      } catch (err) {
        errStreak++;
        log("LOOP_ERR", err?.message || String(err), `streak=${errStreak}`);
        if (errStreak >= 3) break; // assume the debugger detached (Cancel on the warning bar, Chrome restart): reconnect
      }
      await sleep(POLL_MS);
    }
    try { await browser.close(); } catch {}
    browser = null;
    context = null;
  };

  // Reconnect with exponential backoff. The stored token is reused, so no user prompt is involved.
  let backoff = BACKOFF_START_MS;
  while (!stopping) {
    const startedAt = Date.now();
    try {
      await runSession();
      log("DISCONNECTED", `reconnecting in ${backoff / 1000}s`);
    } catch (err) {
      const m = log.redact(err?.message || String(err));
      log("SESSION_ERR", m);
      if (err?.code === "TOKEN_MISSING") { console.error(m); process.exit(3); }
    }
    if (Date.now() - startedAt > 60000) backoff = BACKOFF_START_MS;
    await sleep(backoff);
    backoff = Math.min(backoff * 2, BACKOFF_CAP_MS);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err?.code === "ECONFIG" || err?.code === "EUSAGE" ? err.message : "fatal: " + (err?.message || err));
    process.exit(err?.code === "ECONFIG" ? 78 : 1);
  });
}
