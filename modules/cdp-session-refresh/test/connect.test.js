import test from "node:test";
import assert from "node:assert/strict";
import { connectWithDialog } from "../src/connect-session.js";

test("Allow is probed while connect is still in flight", async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  let started = false;
  const browser = { connected: true };
  const result = await connectWithDialog({
    endpoint: "http://127.0.0.1:9222",
    autoAllow: true,
    timeoutMs: 2000,
    pollMs: 5,
    connect() {
      started = true;
      return pending;
    },
    recover() {
      assert.equal(started, true);
      release(browser);
      return { click: true, attempted: true, reason: "allow" };
    },
  });
  assert.equal(result.browser, browser);
});

test("a click during a failed connect waits and retries once", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const browser = { connected: true };
  let connects = 0;
  let clicks = 0;
  const result = await connectWithDialog({
    endpoint: "http://127.0.0.1:9222",
    autoAllow: true,
    timeoutMs: 2000,
    pollMs: 5,
    settleMs: 5,
    connect() {
      connects += 1;
      if (connects === 1) {
        return gate.then(() => {
          throw Object.assign(new Error("closed"), { code: "ECONNECT" });
        });
      }
      return browser;
    },
    recover({ lastAttemptAtMs }) {
      clicks += 1;
      if (clicks === 1) {
        release();
        return { click: true, attempted: true, reason: "allow" };
      }
      assert.equal(typeof lastAttemptAtMs, "number");
      return { click: false, attempted: false, reason: "rate_limited" };
    },
  });
  assert.equal(result.browser, browser);
  assert.equal(connects, 2);
  assert.equal(clicks >= 1, true);
});

test("auto-allow defaults off and a hung connect times out", async () => {
  let called = false;
  await assert.rejects(connectWithDialog({
    endpoint: "http://127.0.0.1:9222",
    timeoutMs: 30,
    pollMs: 5,
    connect() {
      return new Promise(() => {});
    },
    recover() {
      called = true;
      return { click: true, attempted: true };
    },
  }), (err) => err.code === "ECONNECT");
  assert.equal(called, false);
});

test("a mismatched title is logged and not clicked", async () => {
  const events = [];
  const browser = { connected: true };
  await connectWithDialog({
    endpoint: "http://127.0.0.1:9222",
    autoAllow: true,
    timeoutMs: 200,
    pollMs: 5,
    connect() {
      return browser;
    },
    recover() {
      return { click: false, attempted: false, reason: "title_mismatch", title: "[url]" };
    },
    log(event, fields) {
      events.push({ event, fields });
    },
  });
  assert.equal(events[0].event, "dialog_title_mismatch");
  assert.equal(events[0].fields.title, "[url]");
});
