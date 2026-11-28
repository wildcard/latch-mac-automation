#!/usr/bin/env node
import { connectPersistentChrome } from "./browser.js";
import { loadConfig } from "./config.js";
import { resolveCdpUrl } from "./endpoint.js";
import { installEpipeGuards } from "./epipe.js";
import { runDialogRecovery } from "./dialog-runner.js";
import { acquirePidLock, installLockCleanup, releasePidLock } from "./lock.js";
import { createRuntime, runForever } from "./loop.js";
import { createLogger } from "./scrub.js";
import { ensureStateDir } from "./state-dir.js";
import { verifyUrls } from "./verify.js";

installEpipeGuards(process.stdout, process.stderr);
process.stdout.on("error", () => {});
process.stderr.on("error", () => {});

async function start() {
  const config = loadConfig(process.env);
  ensureStateDir(config.stateDir);
  let lock;
  try {
    lock = acquirePidLock(config.paths.lockFile);
  } catch (err) {
    if (err.code === "ELOCKED") {
      process.stderr.write("cdp-session-refresh: already running\n");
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
  const runtime = createRuntime(async () => {
    const endpoint = resolveCdpUrl(config.chromeActivePortFile);
    try {
      return await connectPersistentChrome(endpoint);
    } catch {
      const decision = await runDialogRecovery({ nowMs: Date.now(), lastAttemptAtMs: lastDialogAttemptAtMs });
      if (decision.attempted) lastDialogAttemptAtMs = Date.now();
      return connectPersistentChrome(endpoint);
    }
  });
  const log = createLogger((line) => {
    process.stderr.write(line);
  });
  await runForever({
    config,
    paths: config.paths,
    runtime,
    log,
    pid: process.pid,
    nowMs: () => Date.now(),
    verify: (urls) => verifyUrls(urls, globalThis.fetch),
    openCdp: (page) => page.context().newCDPSession(page),
  });
}

start().catch((err) => {
  const code = err && err.code ? err.code : "error";
  process.stderr.write(`cdp-session-refresh: ${code}\n`);
  process.exitCode = 1;
});
