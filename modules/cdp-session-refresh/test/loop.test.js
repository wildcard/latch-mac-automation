import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { atomicWriteFileSync } from "../src/atomic-write.js";
import { POLL_MS, refreshReason, runForever, runTick } from "../src/loop.js";
import { createLogger } from "../src/scrub.js";
import { consumeTrigger } from "../src/trigger.js";
import { backoffDecision } from "../src/control.js";

const PRIOR = "SENTINEL_PRIOR_COOKIE_VALUE_do_not_log";
const FRESH = "SENTINEL_FRESH_COOKIE_VALUE_do_not_log";
const ACCOUNT = "SENTINEL_ACCOUNT_IDENTIFIER_do_not_log";
const NOW = Date.parse("2026-01-15T00:00:00.000Z");

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cdp-loop-"));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function harness(dir, overrides = {}) {
  const paths = {
    stateDir: dir,
    stateFile: path.join(dir, "storage-state.json"),
    triggerFile: path.join(dir, "refresh.now"),
    statusFile: path.join(dir, "daemon-status.json"),
    backoffFile: path.join(dir, "cdp-session-refresh-backoff.json"),
    disableFile: path.join(dir, "cdp-session-refresh.disable"),
    holdFile: path.join(dir, "cdp-session-refresh.hold"),
  };
  const secretBag = [];
  const lines = [];
  let connects = 0;
  const ctx = {
    paths,
    pid: 4242,
    nowMs: () => overrides.nowMs ?? NOW,
    triggerMinIntervalMs: overrides.triggerMinIntervalMs ?? 60_000,
    backoffPolicy: overrides.backoffPolicy,
    config: {
      refreshIntervalMin: 40,
      nearExpiryMin: 15,
      maxStateBytes: overrides.maxStateBytes ?? 131072,
      cookieDomain: "example.com",
      cookieNames: ["session"],
      targetUrl: "https://example.com/",
      verifyUrls: ["https://example.com/health"],
      ssoProviderSelectors: [],
      accountIdentifier: overrides.accountIdentifier ?? "",
    },
    runtime: {
      async browser() {
        connects += 1;
        if (overrides.browser) return overrides.browser();
        throw new Error("browser called");
      },
    },
    openCdp: overrides.openCdp,
    verify: overrides.verify || (async () => [{ url: "https://example.com/health", status: 200 }]),
    noteSecrets(values) {
      for (const value of values || []) secretBag.push(value);
    },
    log: createLogger((line) => lines.push(line), () => secretBag),
    secretBag,
    lines,
    connectCount: () => connects,
  };
  return ctx;
}

function seedStatus(ctx, lastRefreshAtMs, expiresSec) {
  atomicWriteFileSync(ctx.paths.statusFile, `${JSON.stringify({
    updatedAt: new Date(lastRefreshAtMs).toISOString(),
    pid: 1,
    result: "ok",
    reason: "interval",
    lastRefreshAt: new Date(lastRefreshAtMs).toISOString(),
    state: null,
    cookies: [{ name: "session", domain: "example.com", expires: expiresSec }],
    http: [{ url: "https://example.com/health", status: 200 }],
  })}\n`);
}

function scriptedBrowser(afterCookies, pageText = "") {
  const events = [];
  const existing = {};
  const owned = [];
  const browser = {
    connected: true,
    async close() { browser.closed = true; },
    contexts() {
      return [{
        async newPage() {
          const page = {
            async goto() { events.push("goto"); },
            async close() { page.closed = true; },
            async innerText() { return pageText; },
            locator() { return { async count() { return 0; }, nth() { return {}; } }; },
          };
          owned.push(page);
          return page;
        },
      }];
    },
    existing,
    owned,
    events,
  };
  const cdp = {
    async send(method, params) {
      events.push({ method, params });
      if (method === "Network.deleteCookies") return {};
      if (method === "Network.getAllCookies") {
        const reads = events.filter((event) => event.method === "Network.getAllCookies").length;
        if (reads === 1) return { cookies: [{ name: "session", value: PRIOR, domain: ".example.com", path: "/" }] };
        return { cookies: afterCookies };
      }
      throw new Error("unexpected");
    },
  };
  return { browser, cdp };
}

test("poll interval is 5 seconds", async () => {
  assert.equal(POLL_MS, 5000);
  let delay = 0;
  await assert.rejects(runForever({
    once: false,
    tick: async () => {},
    sleep: async (ms) => {
      delay = ms;
      throw new Error("stop");
    },
  }), (err) => err.message === "stop");
  assert.equal(delay, 5000);
  const calls = [];
  await runForever({ once: true, tick: async () => { calls.push("tick"); }, sleep: async () => { calls.push("sleep"); } });
  assert.deepEqual(calls, ["tick"]);
});

test("trigger consume is atomic and does not follow a symlink", () => {
  const dir = tempDir();
  const trigger = path.join(dir, "refresh.now");
  fs.writeFileSync(trigger, "");
  assert.equal(consumeTrigger(trigger), true);
  assert.equal(fs.existsSync(trigger), false);
  assert.equal(consumeTrigger(trigger), false);
  const target = path.join(dir, "target");
  const link = path.join(dir, "refresh.now");
  fs.writeFileSync(target, "keep");
  fs.symlinkSync(target, link);
  assert.equal(consumeTrigger(link), true);
  assert.equal(fs.readFileSync(target, "utf8"), "keep");
});

test("refresh reasons cover trigger rate limit, near expiry, interval, and backoff", () => {
  const backoff = { allow: true, reason: "allow" };
  assert.equal(refreshReason({
    nowMs: NOW,
    backoff,
    triggerPending: true,
    lastRefreshAtMs: NOW - 10_000,
    nearestExpiryMs: null,
  }).reason, "trigger_rate_limited");
  assert.equal(refreshReason({
    nowMs: NOW,
    backoff,
    triggerPending: false,
    lastRefreshAtMs: NOW - 10_000,
    nearestExpiryMs: NOW + 5 * 60 * 1000,
  }).reason, "near_expiry_wait");
  assert.equal(refreshReason({
    nowMs: NOW,
    backoff,
    triggerPending: false,
    lastRefreshAtMs: NOW - 2 * 60 * 60 * 1000,
    nearestExpiryMs: NOW + 5 * 60 * 1000,
  }).reason, "near_expiry");
  assert.equal(refreshReason({
    nowMs: NOW,
    backoff,
    triggerPending: false,
    lastRefreshAtMs: null,
    nearestExpiryMs: null,
  }).reason, "interval");
  assert.equal(refreshReason({
    nowMs: NOW,
    backoff: { allow: false, reason: "circuit_open" },
    triggerPending: true,
    lastRefreshAtMs: null,
    nearestExpiryMs: null,
  }).reason, "circuit_open");
  assert.equal(backoffDecision([], NOW).reason, "allow");
  assert.equal(backoffDecision([NOW - 1000], NOW).reason, "retry_backoff");
  assert.equal(backoffDecision([NOW - 300000], NOW).reason, "allow");
  assert.equal(backoffDecision([NOW - 1000, NOW - 2000, NOW - 3000], NOW).reason, "circuit_open");
});

test("a rate-limited trigger is left in place and a later trigger is consumed", async () => {
  const dir = tempDir();
  const ctx = harness(dir);
  seedStatus(ctx, NOW - 10_000, Math.floor(NOW / 1000) + 86_400);
  fs.writeFileSync(ctx.paths.triggerFile, "");
  const limited = await runTick(ctx);
  assert.equal(limited.reason, "trigger_rate_limited");
  assert.equal(fs.existsSync(ctx.paths.triggerFile), true);
  assert.equal(ctx.connectCount(), 0);
  seedStatus(ctx, NOW - 2 * 60 * 60 * 1000, Math.floor(NOW / 1000) + 86_400);
  const scripted = scriptedBrowser([
    { name: "session", value: PRIOR, domain: ".example.com", path: "/" },
    { name: "session", value: FRESH, domain: "example.com", path: "/", expires: Math.floor(NOW / 1000) + 86_400 },
  ]);
  ctx.runtime.browser = async () => {
    ctx.connectCount = () => 1;
    return scripted.browser;
  };
  ctx.openCdp = async () => scripted.cdp;
  const acted = await runTick(ctx);
  assert.equal(acted.reason, "trigger");
  assert.equal(fs.existsSync(ctx.paths.triggerFile), false);
  const state = JSON.parse(fs.readFileSync(ctx.paths.stateFile, "utf8"));
  assert.deepEqual(state.origins, []);
  assert.deepEqual(state.cookies.map((cookie) => cookie.value), [FRESH]);
  const statusText = fs.readFileSync(ctx.paths.statusFile, "utf8");
  const status = JSON.parse(statusText);
  assert.equal(status.result, "ok");
  assert.equal(status.pid, 4242);
  assert.equal(status.state.isRegularFile, true);
  assert.equal(status.state.mode, "0600");
  assert.equal(typeof status.state.sizeBytes, "number");
  assert.deepEqual(status.cookies, [{ name: "session", domain: "example.com", expires: Math.floor(NOW / 1000) + 86_400 }]);
  assert.deepEqual(status.http, [{ url: "https://example.com/health", status: 200 }]);
  assert.equal(statusText.includes(PRIOR), false);
  assert.equal(statusText.includes(FRESH), false);
  assert.equal(ctx.lines.join("").includes(PRIOR), false);
  assert.equal(ctx.lines.join("").includes(FRESH), false);
  assert.equal(fs.statSync(ctx.paths.stateFile).mode & 0o777, 0o600);
  assert.equal(fs.statSync(ctx.paths.statusFile).mode & 0o777, 0o600);
  assert.equal(scripted.browser.closed, undefined);
});

test("state over the size cap is not written and its cookie value stays out of status", async () => {
  const dir = tempDir();
  const scripted = scriptedBrowser([{ name: "session", value: FRESH, domain: "example.com", path: "/" }]);
  const ctx = harness(dir, { maxStateBytes: 1024 });
  ctx.config.maxStateBytes = 64;
  ctx.runtime.browser = async () => scripted.browser;
  ctx.openCdp = async () => scripted.cdp;
  const result = await runTick(ctx);
  assert.equal(result.reason, "state_too_large");
  assert.equal(fs.existsSync(ctx.paths.stateFile), false);
  const statusText = fs.readFileSync(ctx.paths.statusFile, "utf8");
  assert.equal(JSON.parse(statusText).result, "state_too_large");
  assert.equal(statusText.includes(FRESH), false);
  assert.equal(statusText.includes(PRIOR), false);
  assert.equal(ctx.lines.join("").includes(FRESH), false);
  assert.equal(fs.statSync(ctx.paths.statusFile).mode & 0o777, 0o600);
});

test("hold, disable, and an unsafe state dir do not refresh", async () => {
  const dir = tempDir();
  const disabled = harness(dir);
  fs.writeFileSync(disabled.paths.disableFile, "");
  fs.writeFileSync(disabled.paths.triggerFile, "");
  assert.equal((await runTick(disabled)).reason, "disabled");
  assert.equal(fs.existsSync(disabled.paths.triggerFile), true);
  assert.equal(disabled.connectCount(), 0);

  const held = tempDir();
  const hold = harness(held);
  fs.symlinkSync(hold.paths.statusFile, hold.paths.holdFile);
  assert.equal((await runTick(hold)).reason, "maintenance_hold");
  assert.equal(hold.connectCount(), 0);

  const parent = tempDir();
  const real = path.join(parent, "real");
  fs.mkdirSync(real, { mode: 0o700 });
  const link = path.join(parent, "link");
  fs.symlinkSync(real, link);
  const refused = harness(real);
  refused.paths = { ...refused.paths, stateDir: link };
  assert.equal((await runTick(refused)).reason, "state_dir_refused");
  assert.equal(fs.existsSync(path.join(real, "daemon-status.json")), false);
});

test("a missing account identifier is not written to status or logs", async () => {
  const dir = tempDir();
  const scripted = scriptedBrowser([], "signed-out");
  const ctx = harness(dir, { accountIdentifier: ACCOUNT });
  ctx.runtime.browser = async () => scripted.browser;
  ctx.openCdp = async () => scripted.cdp;
  const result = await runTick(ctx);
  assert.equal(result.reason, "EACCOUNT");
  const blob = fs.readFileSync(ctx.paths.statusFile, "utf8") + ctx.lines.join("");
  assert.equal(blob.includes(ACCOUNT), false);
  assert.equal(fs.existsSync(ctx.paths.stateFile), false);
});
