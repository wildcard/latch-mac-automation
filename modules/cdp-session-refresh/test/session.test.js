import test from "node:test";
import assert from "node:assert/strict";
import { verifyWithBrowser } from "../src/verify.js";
import { clickFirstVisible, pollFreshCookies, selectFreshCookies } from "../src/session.js";
import { createRuntime } from "../src/loop.js";
import { refreshSession } from "../src/session.js";

const PRIOR = "SENTINEL_PRIOR_COOKIE_VALUE_do_not_log";
const FRESH = "SENTINEL_FRESH_COOKIE_VALUE_do_not_log";

test("fresh cookies exclude prior values and other domains", () => {
  const fresh = selectFreshCookies([
    { name: "session", value: PRIOR, domain: ".example.com" },
    { name: "session", value: FRESH, domain: "example.com" },
    { name: "other", value: "other-value-not-selected", domain: "example.com" },
    { name: "session", value: FRESH, domain: "example.org" },
    { name: "session", value: PRIOR, domain: "www.example.com" },
  ], new Set([PRIOR]), { domain: "example.com", names: ["session"] });
  assert.deepEqual(fresh.map((cookie) => cookie.value), [FRESH]);
});

test("clickFirstVisible skips hidden duplicate controls", async () => {
  const clicks = [];
  const page = {
    locator() {
      const items = [
        { id: "hidden", visible: false },
        { id: "shown", visible: true },
      ];
      return {
        async count() { return items.length; },
        nth(index) {
          return {
            async isVisible() { return items[index].visible; },
            async click() { clicks.push(items[index].id); },
          };
        },
      };
    },
  };
  const result = await clickFirstVisible(page, ["#sso-example"]);
  assert.equal(result.clicked, true);
  assert.equal(result.index, 1);
  assert.deepEqual(clicks, ["shown"]);
});

test("refresh deletes prior cookies before navigation and closes only the owned tab", async () => {
  const events = [];
  let browserClosed = false;
  const existing = { async close() { existing.closed = true; } };
  const owned = [];
  const browser = {
    connected: true,
    async close() { browserClosed = true; },
    contexts() {
      return [{
        existing,
        async newPage() {
          const page = {
            async goto() { events.push("goto"); },
            async close() { page.closed = true; },
            async innerText() { return "example-account"; },
            locator() {
              return { async count() { return 0; }, nth() { throw new Error("no element"); } };
            },
          };
          owned.push(page);
          return page;
        },
      }];
    },
  };
  const cdp = {
    async send(method, params) {
      events.push(method);
      if (method === "Network.deleteCookies") {
        assert.equal(Object.hasOwn(params, "value"), false);
        assert.equal(params.name, "session");
        return {};
      }
      if (method === "Network.getAllCookies") {
        const first = events.filter((name) => name === "Network.getAllCookies").length === 1;
        return {
          cookies: first
            ? [{ name: "session", value: PRIOR, domain: ".example.com", path: "/" }]
            : [
                { name: "session", value: PRIOR, domain: ".example.com", path: "/" },
                { name: "session", value: FRESH, domain: "example.com", path: "/", expires: 1_900_000_000, secure: true },
              ],
        };
      }
      throw new Error("unexpected cdp method");
    },
  };
  const result = await refreshSession({
    browser,
    openCdp: async () => cdp,
    filter: { domain: "example.com", names: ["session"] },
    targetUrl: "https://example.com/",
    selectors: [],
    accountIdentifier: "",
  });
  assert.deepEqual(result.cookies.map((cookie) => cookie.value), [FRESH]);
  assert.ok(result.observedValues.includes(PRIOR));
  assert.ok(events.indexOf("Network.deleteCookies") < events.indexOf("goto"));
  assert.ok(events.indexOf("goto") < events.lastIndexOf("Network.getAllCookies"));
  assert.equal(browserClosed, false);
  assert.equal(existing.closed, undefined);
  assert.equal(owned.length, 1);
  assert.equal(owned[0].closed, true);
});

test("verification uses the browser context request and hides query strings", async () => {
  const seen = [];
  const context = {
    request: {
      async get(url, options) {
        seen.push({ url, options });
        return { status: () => 200 };
      },
    },
  };
  const results = await verifyWithBrowser(context, ["https://example.com/health?token=SENTINEL_QUERY_SECRET"]);
  assert.equal(seen[0].url, "https://example.com/health?token=SENTINEL_QUERY_SECRET");
  assert.equal(seen[0].options.maxRedirects, 0);
  assert.deepEqual(results, [{ url: "https://example.com/health", status: 200 }]);
  assert.equal(JSON.stringify(results).includes("SENTINEL_QUERY_SECRET"), false);
});

test("cookie polling waits for fresh names and fails closed without them", async () => {
  const reads = [];
  const samples = [
    [],
    [{ name: "session", value: PRIOR, domain: "example.com" }],
    [{ name: "session", value: FRESH, domain: "example.com" }],
  ];
  const cdp = {
    async send() {
      reads.push("read");
      return { cookies: samples[Math.min(reads.length, samples.length) - 1] };
    },
  };
  let clock = 0;
  const cookies = await pollFreshCookies(cdp, new Set([PRIOR]), { domain: "example.com", names: ["session"] }, {
    cookieTimeoutMs: 50,
    cookiePollMs: 10,
    nowMs: () => clock,
    sleep: async (ms) => { clock += ms; },
  });
  assert.deepEqual(cookies.map((cookie) => cookie.value), [FRESH]);
  assert.equal(reads.length, 3);
  clock = 0;
  const empty = {
    async send() { return { cookies: [] }; },
  };
  await assert.rejects(pollFreshCookies(empty, new Set(), { domain: "example.com", names: ["session"] }, {
    cookieTimeoutMs: 0,
    nowMs: () => 0,
    sleep: async () => {},
  }), (err) => err.code === "ENOCOOKIE");
});

test("one CDP client is reused until it disconnects", async () => {
  let connects = 0;
  const browser = { connected: true, async close() { throw new Error("closed"); } };
  const runtime = createRuntime(async () => {
    connects += 1;
    return browser;
  });
  assert.equal(await runtime.browser(), browser);
  assert.equal(await runtime.browser(), browser);
  assert.equal(connects, 1);
  browser.connected = false;
  await runtime.browser();
  assert.equal(connects, 2);
});
