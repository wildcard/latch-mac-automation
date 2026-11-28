import fs from "node:fs";
import { atomicWriteFileSync } from "./atomic-write.js";
import { readRepairableJson } from "./config.js";
import {
  BACKOFF_WINDOW_MS,
  DEFAULT_NEAR_EXPIRY_MIN,
  DEFAULT_REFRESH_INTERVAL_MIN,
  POLL_MS,
  TRIGGER_MIN_INTERVAL_MS,
} from "./constants.js";
import { backoffDecision, controlBlock } from "./control.js";
import { buildStateDocument, buildStatusDocument, nearestExpiryMs } from "./publish.js";
import { collectSecrets, scrub } from "./scrub.js";
import { refreshSession } from "./session.js";
import { assertStateDir } from "./state-dir.js";
import { consumeTrigger, triggerExists } from "./trigger.js";
import { verifyOk, verifyWithBrowser } from "./verify.js";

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

function validAttempts(value) {
  return Boolean(value)
    && Array.isArray(value.attempts)
    && value.attempts.every((item) => typeof item === "number" && Number.isFinite(item));
}

function loadStatus(ctx) {
  const filePath = ctx.paths.statusFile;
  const opened = readRepairableJson(filePath, 131072);
  if (opened.missing) return null;
  const usable = opened.parsed && opened.value && typeof opened.value === "object" && !Array.isArray(opened.value);
  if (!usable || opened.loose) {
    const value = usable ? opened.value : null;
    const body = value
      ? `${JSON.stringify(value)}\n`
      : `${JSON.stringify({ result: "repaired", reason: "repaired", lastRefreshAt: null, cookies: [], http: [] })}\n`;
    atomicWriteFileSync(filePath, body);
    if (ctx.log) ctx.log.event("status_repaired", {});
    return value;
  }
  return opened.value;
}

function loadAttempts(ctx) {
  const filePath = ctx.paths.backoffFile;
  const opened = readRepairableJson(filePath, 65536);
  if (opened.missing) return [];
  const valid = opened.parsed && validAttempts(opened.value);
  if (!valid || opened.loose) {
    const kept = valid ? opened.value.attempts : [];
    atomicWriteFileSync(filePath, `${JSON.stringify({ attempts: kept })}\n`);
    if (ctx.log) ctx.log.event("backoff_repaired", {});
    return kept;
  }
  return opened.value.attempts;
}

function rememberFailure(filePath, attempts, nowMs) {
  const next = attempts.concat(nowMs).filter((stamp) => stamp <= nowMs && nowMs - stamp < BACKOFF_WINDOW_MS);
  atomicWriteFileSync(filePath, `${JSON.stringify({ attempts: next })}\n`);
}

function sameDocument(previous, next) {
  if (!previous) return false;
  return previous.result === next.result
    && previous.reason === next.reason
    && (previous.lastRefreshAt || null) === (next.lastRefreshAt || null)
    && JSON.stringify(previous.cookies || []) === JSON.stringify(next.cookies || [])
    && JSON.stringify(previous.http || []) === JSON.stringify(next.http || [])
    && JSON.stringify(previous.trigger || null) === JSON.stringify(next.trigger || null);
}

function writeStatus(ctx, spec) {
  const status = buildStatusDocument({
    updatedAt: new Date(spec.nowMs).toISOString(),
    pid: ctx.pid || process.pid,
    result: spec.result,
    reason: spec.reason,
    lastRefreshAt: spec.lastRefreshAt,
    stateStat: spec.stateStat,
    state: spec.state,
    cookies: spec.cookies,
    http: spec.http,
    trigger: spec.trigger,
  });
  if (spec.onlyIfChanged && sameDocument(spec.previous, status)) return false;
  const secrets = spec.secrets || [];
  if (typeof ctx.noteSecrets === "function") ctx.noteSecrets(secrets);
  const scrubbed = scrub(status, secrets);
  const line = JSON.stringify(scrubbed);
  for (const secret of collectSecrets(secrets)) {
    if (line.includes(secret)) throw Object.assign(new Error("status refused"), { code: "EPERM" });
  }
  atomicWriteFileSync(ctx.paths.statusFile, `${line}\n`);
  if (typeof ctx.onStatusWrite === "function") ctx.onStatusWrite(scrubbed);
  if (ctx.log) ctx.log.event("status", { result: spec.result, reason: spec.reason, http: scrubbed.http, cookies: scrubbed.cookies });
  return true;
}

function preserved(previous) {
  return {
    cookies: previous && Array.isArray(previous.cookies) ? previous.cookies : [],
    http: previous && Array.isArray(previous.http) ? previous.http : [],
    lastRefreshAt: previous && previous.lastRefreshAt ? previous.lastRefreshAt : null,
    state: previous && previous.state ? previous.state : null,
  };
}

function triggerMeta(reason, nowMs, outcome) {
  if (reason !== "trigger") return null;
  return { consumedAtMs: nowMs, outcome };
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
    let previous = null;
    try {
      previous = loadStatus(ctx);
    } catch (err) {
      if (err.code === "ELOOP") return { acted: false, reason: "status_refused" };
      throw err;
    }
    const kept = preserved(previous);
    writeStatus(ctx, {
      nowMs,
      result: control.reason,
      reason: control.reason,
      cookies: kept.cookies,
      http: kept.http,
      lastRefreshAt: kept.lastRefreshAt,
      state: kept.state,
      secrets: [],
      onlyIfChanged: true,
      previous,
    });
    return { acted: false, reason: control.reason };
  }

  let previous = null;
  try {
    previous = loadStatus(ctx);
  } catch (err) {
    if (ctx.log) ctx.log.event("status_refused", { code: err.code || "EPERM" });
    return { acted: false, reason: "status_refused" };
  }

  let attempts = [];
  try {
    attempts = loadAttempts(ctx);
  } catch (err) {
    if (ctx.log) ctx.log.event("backoff_refused", { code: err.code || "EPERM" });
    return { acted: false, reason: "backoff_refused" };
  }

  const parsedLast = previous && previous.lastRefreshAt ? Date.parse(previous.lastRefreshAt) : NaN;
  const triggerPending = triggerExists(paths.triggerFile);
  const plan = refreshReason({
    nowMs,
    backoff: backoffDecision(attempts, nowMs, ctx.backoffPolicy || {}),
    triggerPending,
    lastRefreshAtMs: Number.isFinite(parsedLast) ? parsedLast : null,
    nearestExpiryMs: nearestExpiryMs(previous && previous.cookies, nowMs),
    intervalMs: ctx.config.refreshIntervalMin * 60 * 1000,
    nearExpiryMs: ctx.config.nearExpiryMin * 60 * 1000,
    triggerMinIntervalMs: ctx.triggerMinIntervalMs,
  });
  if (!plan.refresh) {
    if (triggerPending && (plan.reason === "retry_backoff" || plan.reason === "circuit_open")) {
      const kept = preserved(previous);
      writeStatus(ctx, {
        nowMs,
        result: plan.reason,
        reason: plan.reason,
        cookies: kept.cookies,
        http: kept.http,
        lastRefreshAt: kept.lastRefreshAt,
        state: kept.state,
        trigger: { consumedAtMs: null, outcome: "backoff" },
        secrets: [],
        onlyIfChanged: true,
        previous,
      });
    }
    return { acted: false, reason: plan.reason };
  }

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
      cookieTimeoutMs: ctx.cookieTimeoutMs,
      cookiePollMs: ctx.cookiePollMs,
      sleep: ctx.sleep,
      nowMs: ctx.nowMs,
    });
    const verify = ctx.verify || ((urls, session) => verifyWithBrowser(session.context, urls));
    const http = await verify(ctx.config.verifyUrls, { context: refreshed.context, cookies: refreshed.cookies });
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
        trigger: triggerMeta(plan.reason, nowMs, "failed"),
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
        trigger: triggerMeta(plan.reason, nowMs, "failed"),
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
      trigger: triggerMeta(plan.reason, nowMs, "success"),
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
        trigger: triggerMeta(plan.reason, nowMs, "failed"),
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
