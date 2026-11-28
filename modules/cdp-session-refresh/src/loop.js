import fs from "node:fs";
import { atomicWriteFileSync } from "./atomic-write.js";
import { readPrivateJson } from "./config.js";
import {
  BACKOFF_WINDOW_MS,
  DEFAULT_NEAR_EXPIRY_MIN,
  DEFAULT_REFRESH_INTERVAL_MIN,
  POLL_MS,
  TRIGGER_MIN_INTERVAL_MS,
} from "./constants.js";
import { backoffDecision, controlBlock, readAttempts } from "./control.js";
import { buildStateDocument, buildStatusDocument, nearestExpiryMs } from "./publish.js";
import { collectSecrets, scrub } from "./scrub.js";
import { refreshSession } from "./session.js";
import { assertStateDir } from "./state-dir.js";
import { consumeTrigger, triggerExists } from "./trigger.js";
import { verifyOk } from "./verify.js";

export { POLL_MS };

export function refreshReason(input) {
  const intervalMs = input.intervalMs ?? DEFAULT_REFRESH_INTERVAL_MIN * 60 * 1000;
  const nearExpiryMs = input.nearExpiryMs ?? DEFAULT_NEAR_EXPIRY_MIN * 60 * 1000;
  const triggerMinIntervalMs = input.triggerMinIntervalMs ?? TRIGGER_MIN_INTERVAL_MS;
  if (!input.backoff.allow) return { refresh: false, reason: input.backoff.reason };
  const since = input.lastRefreshAtMs == null ? null : input.nowMs - input.lastRefreshAtMs;
  const tooSoon = since != null && since < triggerMinIntervalMs;
  if (input.triggerPending) {
    if (tooSoon) return { refresh: false, reason: "trigger_rate_limited" };
    return { refresh: true, reason: "trigger" };
  }
  if (input.nearestExpiryMs != null && input.nearestExpiryMs - input.nowMs <= nearExpiryMs) {
    if (tooSoon) return { refresh: false, reason: "near_expiry_wait" };
    return { refresh: true, reason: "near_expiry" };
  }
  if (since == null || since >= intervalMs) return { refresh: true, reason: "interval" };
  return { refresh: false, reason: "idle" };
}

export function browserStillOpen(browser) {
  if (!browser) return false;
  if (typeof browser.isConnected === "function") return browser.isConnected() === true;
  return browser.connected !== false;
}

export function createRuntime(connect) {
  let browser = null;
  return {
    async browser() {
      if (!browserStillOpen(browser)) browser = await connect();
      return browser;
    },
  };
}

function loadStatus(filePath) {
  const loaded = readPrivateJson(filePath, 131072);
  if (loaded.missing || loaded.value == null) return null;
  if (typeof loaded.value !== "object" || Array.isArray(loaded.value)) {
    throw Object.assign(new Error("status refused"), { code: "EINVAL" });
  }
  return loaded.value;
}

function rememberFailure(filePath, attempts, nowMs) {
  const next = attempts.concat(nowMs).filter((stamp) => stamp <= nowMs && nowMs - stamp < BACKOFF_WINDOW_MS);
  atomicWriteFileSync(filePath, `${JSON.stringify({ attempts: next })}\n`);
}

function writeStatus(ctx, spec) {
  const status = buildStatusDocument({
    updatedAt: new Date(spec.nowMs).toISOString(),
    pid: ctx.pid || process.pid,
    result: spec.result,
    reason: spec.reason,
    lastRefreshAt: spec.lastRefreshAt,
    stateStat: spec.stateStat,
    cookies: spec.cookies,
    http: spec.http,
  });
  const secrets = spec.secrets || [];
  if (typeof ctx.noteSecrets === "function") ctx.noteSecrets(secrets);
  const scrubbed = scrub(status, secrets);
  const line = JSON.stringify(scrubbed);
  for (const secret of collectSecrets(secrets)) {
    if (line.includes(secret)) throw Object.assign(new Error("status refused"), { code: "EPERM" });
  }
  atomicWriteFileSync(ctx.paths.statusFile, `${line}\n`);
  if (ctx.log) ctx.log.event("status", { result: spec.result, reason: spec.reason, http: scrubbed.http, cookies: scrubbed.cookies });
}

export async function runTick(ctx) {
  const nowMs = ctx.nowMs();
  const paths = ctx.paths;
  try {
    assertStateDir(paths.stateDir);
  } catch (err) {
    if (ctx.log) ctx.log.event("state_dir_refused", { code: err.reason || err.code || "EPERM" });
    return { acted: false, reason: "state_dir_refused" };
  }

  const control = controlBlock(paths);
  if (control.blocked) {
    writeStatus(ctx, {
      nowMs,
      result: control.reason,
      reason: control.reason,
      cookies: [],
      http: [],
      lastRefreshAt: null,
      stateStat: null,
      secrets: [],
    });
    return { acted: false, reason: control.reason };
  }

  let previous = null;
  try {
    previous = loadStatus(paths.statusFile);
  } catch (err) {
    if (ctx.log) ctx.log.event("status_refused", { code: err.code || "EPERM" });
    return { acted: false, reason: "status_refused" };
  }

  let attempts = [];
  try {
    attempts = readAttempts(paths.backoffFile);
  } catch (err) {
    if (ctx.log) ctx.log.event("backoff_refused", { code: err.code || "EPERM" });
    return { acted: false, reason: "backoff_refused" };
  }

  const parsedLast = previous && previous.lastRefreshAt ? Date.parse(previous.lastRefreshAt) : NaN;
  const plan = refreshReason({
    nowMs,
    backoff: backoffDecision(attempts, nowMs, ctx.backoffPolicy || {}),
    triggerPending: triggerExists(paths.triggerFile),
    lastRefreshAtMs: Number.isFinite(parsedLast) ? parsedLast : null,
    nearestExpiryMs: nearestExpiryMs(previous && previous.cookies, nowMs),
    intervalMs: ctx.config.refreshIntervalMin * 60 * 1000,
    nearExpiryMs: ctx.config.nearExpiryMin * 60 * 1000,
    triggerMinIntervalMs: ctx.triggerMinIntervalMs,
  });
  if (!plan.refresh) return { acted: false, reason: plan.reason };

  if (plan.reason === "trigger" && !consumeTrigger(paths.triggerFile)) {
    return { acted: false, reason: "trigger_lost" };
  }

  const previousSuccess = previous && previous.lastRefreshAt ? previous.lastRefreshAt : null;
  try {
    const browser = await ctx.runtime.browser();
    const refreshed = await refreshSession({
      browser,
      openCdp: ctx.openCdp,
      filter: { domain: ctx.config.cookieDomain, names: ctx.config.cookieNames },
      targetUrl: ctx.config.targetUrl,
      selectors: ctx.config.ssoProviderSelectors,
      accountIdentifier: ctx.config.accountIdentifier || "",
    });
    const http = await ctx.verify(ctx.config.verifyUrls);
    const secrets = (refreshed.observedValues || []).concat(ctx.config.accountIdentifier ? [ctx.config.accountIdentifier] : []);
    if (!verifyOk(http)) {
      rememberFailure(paths.backoffFile, attempts, nowMs);
      writeStatus(ctx, {
        nowMs,
        result: "verify_failed",
        reason: plan.reason,
        cookies: refreshed.cookies,
        http,
        lastRefreshAt: previousSuccess,
        stateStat: null,
        secrets,
      });
      return { acted: true, reason: "verify_failed" };
    }
    const body = JSON.stringify(buildStateDocument(refreshed.cookies));
    if (Buffer.byteLength(body) > ctx.config.maxStateBytes) {
      rememberFailure(paths.backoffFile, attempts, nowMs);
      writeStatus(ctx, {
        nowMs,
        result: "state_too_large",
        reason: plan.reason,
        cookies: [],
        http,
        lastRefreshAt: previousSuccess,
        stateStat: null,
        secrets,
      });
      return { acted: true, reason: "state_too_large" };
    }
    atomicWriteFileSync(paths.stateFile, body);
    const st = fs.lstatSync(paths.stateFile);
    if (!st.isFile()) throw Object.assign(new Error("state file refused"), { code: "EPERM" });
    writeStatus(ctx, {
      nowMs,
      result: "ok",
      reason: plan.reason,
      cookies: refreshed.cookies,
      http,
      lastRefreshAt: new Date(nowMs).toISOString(),
      stateStat: {
        size: st.size,
        isFile: true,
        mode: (st.mode & 0o777).toString(8).padStart(4, "0"),
      },
      secrets,
    });
    return { acted: true, reason: plan.reason };
  } catch (err) {
    try { rememberFailure(paths.backoffFile, attempts, nowMs); } catch { /* failure is still reported */ }
    const code = err && err.code ? String(err.code) : "ERROR";
    try {
      writeStatus(ctx, {
        nowMs,
        result: "refresh_failed",
        reason: code,
        cookies: [],
        http: [],
        lastRefreshAt: previousSuccess,
        stateStat: null,
        secrets: ctx.config.accountIdentifier ? [ctx.config.accountIdentifier] : [],
      });
    } catch { /* do not replace a refused status with a second write */ }
    return { acted: true, reason: code };
  }
}

export async function runForever(ctx) {
  const tick = ctx.tick || runTick;
  const sleep = ctx.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (;;) {
    await tick(ctx);
    if (ctx.once) return;
    await sleep(POLL_MS);
  }
}
