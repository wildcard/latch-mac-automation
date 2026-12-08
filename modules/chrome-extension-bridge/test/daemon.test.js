import assert from "node:assert/strict";
import test from "node:test";
import { isDue, parseArgs } from "../src/daemon.js";

const base = { now: 1_000_000_000, intervalMin: 40, nearExpiryMin: 15 };

test("isDue: first run, forced, interval, near expiry, failure backoff", () => {
  const ok = { lastAttempt: base.now - 60_000, failStreak: 0, expiresMs: base.now + 3 * 3600_000 };
  assert.equal(isDue({ ...ok, lastAttempt: 0 }, { ...base, force: false }), true);
  assert.equal(isDue(ok, { ...base, force: true }), true);
  assert.equal(isDue(ok, { ...base, force: false }), false);
  assert.equal(isDue({ ...ok, lastAttempt: base.now - 41 * 60_000 }, { ...base, force: false }), true);
  assert.equal(isDue({ ...ok, expiresMs: base.now + 10 * 60_000 }, { ...base, force: false }), true);
  assert.equal(isDue({ ...ok, failStreak: 1, lastAttempt: base.now - 4 * 60_000 }, { ...base, force: false }), false);
  assert.equal(isDue({ ...ok, failStreak: 1, lastAttempt: base.now - 6 * 60_000 }, { ...base, force: false }), true);
  assert.equal(isDue({ ...ok, failStreak: 3, lastAttempt: base.now - 19 * 60_000 }, { ...base, force: false }), false);
  assert.equal(isDue({ ...ok, failStreak: 3, lastAttempt: base.now - 21 * 60_000 }, { ...base, force: false }), true);
});

test("isDue: waiting for a cookie to expire holds until retryAt, force still runs", () => {
  const st = { lastAttempt: base.now - 60_000, failStreak: 0, expiresMs: 0, retryAt: base.now + 600_000 };
  assert.equal(isDue(st, { ...base, force: false }), false);
  assert.equal(isDue(st, { ...base, force: true }), true);
  assert.equal(isDue({ ...st, retryAt: base.now - 1 }, { ...base, force: false }), true);
});

test("parseArgs", () => {
  assert.deepEqual(parseArgs(["--check", "--config", "c.json"], {}), { check: true, once: false, noClick: false, keep: false, outputDir: "", target: "", config: "c.json" });
  const o = parseArgs(["--once", "--output-dir", "/tmp/x", "--target", "t", "--no-click", "--keep", "--config", "c.json"], {});
  assert.deepEqual([o.once, o.outputDir, o.target, o.noClick, o.keep], [true, "/tmp/x", "t", true, true]);
  assert.equal(parseArgs([], { CHROME_EXT_BRIDGE_CONFIG: "e.json" }).config, "e.json");
  assert.throws(() => parseArgs(["--nope"], {}), { code: "EUSAGE" });
});
