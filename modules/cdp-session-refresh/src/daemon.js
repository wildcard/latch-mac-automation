#!/usr/bin/env node
import { connectPersistentChrome } from "./browser.js";
import { runDryRun } from "./check.js";
import { loadConfig } from "./config.js";
import { connectWithDialog } from "./connect-session.js";
import { resolveCdpUrl } from "./endpoint.js";
import { installEpipeGuards } from "./epipe.js";
import { acquirePidLock, installLockCleanup, releasePidLock } from "./lock.js";
import { createRuntime, runForever } from "./loop.js";
import { listForeignCdpClients } from "./peers.js";
import { createLogger } from "./scrub.js";
import { ensureStateDir } from "./state-dir.js";
import { cleanupStaleTemps } from "./temps.js";

installEpipeGuards(process.stdout, process.stderr);

const QUIET_CODES = new Set(["EINVAL", "ENOENT", "EPERM", "ELOOP", "EDEPEND", "EFBIG", "EPEER"]);

function refuseForeignClients(endpoint) {
  const port = Number(new URL(endpoint).port);
  const clients = listForeignCdpClients({ port, selfPid: process.pid });
  if (clients.length === 0) return;
  const pids = clients.map((client) => client.pid).join(",");
  process.stderr.write(`cdp-session-refresh: another client is connected; stop pid ${pids}\n`);
  throw Object.assign(new Error("cdp client already connected"), { code: "EPEER", logged: true });
}

function finish(err) {
  const code = err && err.code ? err.code : "error";
  if (!err || err.logged !== true) process.stderr.write(`cdp-session-refresh: ${code}\n`);
  // SuccessfulExit false restarts any non-zero exit. Config, dependency, and
  // peer failures exit 0 so launchd does not respawn them in a loop.
  process.exit(QUIET_CODES.has(code) ? 0 : 1);
}

async function start() {
  if (process.argv.includes("--check") || process.argv.includes("--dry-run")) {
    const result = runDryRun(process.env);
    if (!result.ok) {
      process.stderr.write(`cdp-session-refresh: check ${result.errors.join(",")}\n`);
      process.exit(1);
    }
    process.stdout.write("cdp-session-refresh: check ok\n");
    process.exit(0);
  }

  const config = loadConfig(process.env);
  ensureStateDir(config.stateDir);
  cleanupStaleTemps(config.stateDir);
  const endpoint = resolveCdpUrl(config.chromeActivePortFile);
  refuseForeignClients(endpoint);

  let lock;
  try {
    lock = acquirePidLock(config.paths.lockFile);
  } catch (err) {
    if (err.code === "ELOCKED") {
      const owner = err.pid ? ` pid ${err.pid}` : "";
      process.stderr.write(`cdp-session-refresh: already running${owner}\n`);
      process.exit(0);
    }
    throw err;
  }
  installLockCleanup(lock);
  const stop = () => {
    releasePidLock(lock);
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  let lastDialogAttemptAtMs = null;
  const log = createLogger((line) => {
    process.stderr.write(line);
  });
  const runtime = createRuntime(async () => {
    const current = resolveCdpUrl(config.chromeActivePortFile);
    refuseForeignClients(current);
    const connected = await connectWithDialog({
      endpoint: current,
      autoAllow: config.autoAllowDebugDialog === true,
      connect: (url, opts) => connectPersistentChrome(url, opts),
      lastAttemptAtMs: lastDialogAttemptAtMs,
      rememberAttempt(stamp) { lastDialogAttemptAtMs = stamp; },
      log: (event, fields) => log.event(event, fields),
    });
    return connected.browser;
  });
  await runForever({
    config,
    paths: config.paths,
    runtime,
    log,
    pid: process.pid,
    nowMs: () => Date.now(),
    openCdp: (page) => page.context().newCDPSession(page),
  });
}

start().catch(finish);
