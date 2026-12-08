import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { decideAccount } from "../src/account.js";
import { acquireLock } from "../src/lock.js";
import { makeLogger, safeUrl } from "../src/log.js";
import { buildState, writeState } from "../src/state-file.js";
import { readToken, tokenPresent } from "../src/token.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ceb-"));
const inScope = (c) => c.domain.replace(/^\./, "").endsWith("example.com");
const cookie = (extra = {}) => ({ name: "session", value: "v", domain: ".example.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax", ...extra });

test("account guard: exact primary email only", () => {
  const w = "user@example.com";
  assert.equal(decideAccount({ primaryLabels: ["Google Account: A B (user@example.com)"] }, w).state, "ok");
  assert.equal(decideAccount({ primaryLabels: ["Google Account: A B (USER@example.com)"] }, w).state, "ok");
  assert.equal(decideAccount({ primaryLabels: ["Google Account: A B (other@example.org)"] }, w).state, "mismatch");
  assert.equal(decideAccount({ primaryLabels: ["Google Account: A (user@example.com)"], identifiers: ["other@example.org"] }, w).state, "mismatch");
  assert.equal(decideAccount({}, w).state, "unknown");
  assert.equal(decideAccount({ identifiers: ["user@example.com"] }, w).state, "ok");
  assert.equal(decideAccount({ identifiers: ["user@example.com", "x@example.org"] }, w).state, "unknown");
});

test("state file: 0600, origins empty, atomic, replaces a symlink", () => {
  const dir = tmp();
  const dest = path.join(dir, "state.json");
  const victim = path.join(dir, "victim.txt");
  fs.writeFileSync(victim, "keep");
  fs.symlinkSync(victim, dest);
  const info = writeState(dest, [cookie()], inScope, 131072);
  assert.equal(info.mode, "600");
  assert.ok(info.isRegularFile);
  assert.equal(fs.readFileSync(victim, "utf8"), "keep");
  const parsed = JSON.parse(fs.readFileSync(dest, "utf8"));
  assert.deepEqual(parsed.origins, []);
  assert.equal(parsed.cookies.length, 1);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes(".tmp-")), []);
});

test("state file: size limit, empty export and out-of-scope cookies are refused", () => {
  const dir = tmp();
  const dest = path.join(dir, "state.json");
  assert.throws(() => writeState(dest, [cookie({ value: "x".repeat(200000) })], inScope, 131072), { code: "EFBIG" });
  assert.throws(() => buildState([], inScope), { code: "ENOCOOKIE" });
  assert.throws(() => buildState([cookie({ domain: "evil.net" })], inScope), { code: "ESCOPE" });
  assert.ok(!fs.existsSync(dest));
});

test("lock: second instance refused, stale lock replaced, legacy daemon blocks", () => {
  const dir = tmp();
  const lockFile = path.join(dir, "a.lock");
  const first = acquireLock(lockFile, { pid: process.pid });
  assert.ok(first.ok);
  assert.equal(fs.statSync(lockFile).mode & 0o777, 0o600);
  const second = acquireLock(lockFile, { pid: process.pid + 1 });
  assert.equal(second.ok, false);
  assert.equal(second.reason, "lock_held");
  first.release();
  assert.ok(!fs.existsSync(lockFile));
  fs.writeFileSync(lockFile, "999999999");
  assert.ok(acquireLock(lockFile, { pid: process.pid }).ok);
  const legacy = path.join(dir, "legacy.lock");
  fs.writeFileSync(legacy, String(process.pid));
  const blocked = acquireLock(path.join(dir, "b.lock"), { legacyLockFile: legacy, pid: process.pid + 1 });
  assert.equal(blocked.reason, "legacy_daemon_running");
});

test("token: read via injected exec, missing fails closed without echoing anything secret", () => {
  const calls = [];
  const exec = (cmd, args) => { calls.push([cmd, args]); return "tok-abcdef123456\n"; };
  assert.equal(readToken({ service: "svc", account: "acct", exec }), "tok-abcdef123456");
  assert.deepEqual(calls[0][1], ["find-generic-password", "-s", "svc", "-a", "acct", "-w"]);
  const fail = () => { throw new Error("boom"); };
  assert.throws(() => readToken({ service: "svc", account: "acct", exec: fail }), { code: "TOKEN_MISSING" });
  assert.equal(tokenPresent({ service: "svc", account: "acct", exec: fail }), false);
  assert.throws(() => readToken({ service: "svc", account: "acct", exec: () => "  \n" }), { code: "TOKEN_MISSING" });
});

test("logger redacts registered secrets and URLs drop query strings", () => {
  const lines = [];
  const log = makeLogger((...a) => lines.push(a.join(" ")));
  log.addSecret("tok-abcdef123456");
  log("connect failed for tok-abcdef123456 here");
  assert.ok(!lines[0].includes("tok-abcdef123456"));
  assert.ok(lines[0].includes("[redacted]"));
  assert.equal(safeUrl("https://a.example.com/p/q?code=SECRET#frag"), "a.example.com/p/q");
});
