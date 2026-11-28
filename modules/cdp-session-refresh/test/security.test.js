import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { atomicWriteFileSync } from "../src/atomic-write.js";
import { readConfigFile, loadConfig } from "../src/config.js";
import { assertLoopbackCdpUrl, resolveCdpUrl } from "../src/endpoint.js";
import { FALLBACK_CDP_URL } from "../src/constants.js";

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cdp-atomic-"));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function writeMode(file, text, mode) {
  const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, mode);
  fs.writeFileSync(fd, text);
  fs.closeSync(fd);
  fs.chmodSync(file, mode);
}

test("atomic write is mode 0600 before any byte is written", () => {
  const dir = tempDir();
  const dest = path.join(dir, "storage-state.json");
  let seen = null;
  atomicWriteFileSync(dest, '{"cookies":[],"origins":[]}', {
    beforeWrite(info) {
      seen = info;
      assert.equal(fs.readFileSync(info.path, "utf8"), "");
    },
  });
  assert.equal(seen.mode, 0o600);
  assert.equal(seen.size, 0);
  assert.match(path.basename(seen.path), /\.tmp\.\d+\.[0-9a-f]+$/);
  assert.equal(fs.statSync(dest).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(dest, "utf8"), '{"cookies":[],"origins":[]}');
});

test("atomic write refuses a symlink destination and does not follow it", () => {
  const dir = tempDir();
  const target = path.join(dir, "target");
  const dest = path.join(dir, "link");
  fs.writeFileSync(target, "keep");
  fs.symlinkSync(target, dest);
  assert.throws(() => atomicWriteFileSync(dest, "new"), (err) => err.code === "ELOOP");
  assert.equal(fs.readFileSync(target, "utf8"), "keep");
});

test("config file rejects a symlink and a group-or-world mode", () => {
  const dir = tempDir();
  const body = '{"TARGET_URL":"https://example.com/"}';
  const ok = path.join(dir, "ok.json");
  const open = path.join(dir, "open.json");
  const target = path.join(dir, "target.json");
  const link = path.join(dir, "link.json");
  writeMode(ok, body, 0o600);
  writeMode(open, body, 0o640);
  writeMode(target, `{"SECRET":"SENTINEL_CONFIG_VALUE_do_not_log"}`, 0o600);
  fs.symlinkSync(target, link);
  assert.equal(readConfigFile(ok).TARGET_URL, "https://example.com/");
  const reader = path.join(dir, "reader.json");
  writeMode(reader, body, 0o400);
  assert.equal(readConfigFile(reader).TARGET_URL, "https://example.com/");
  assert.throws(() => readConfigFile(open), (err) => err.code === "EPERM");
  assert.throws(() => readConfigFile(link), (err) => err.code === "ELOOP" && !String(err.message).includes("SENTINEL_CONFIG_VALUE_do_not_log"));
  assert.equal(fs.readFileSync(target, "utf8").includes("SENTINEL_CONFIG_VALUE_do_not_log"), true);
});

test("loadConfig defaults and env override stay on example.com", () => {
  const home = tempDir();
  const config = loadConfig({}, { home });
  assert.equal(config.refreshIntervalMin, 40);
  assert.equal(config.nearExpiryMin, 15);
  assert.equal(config.maxStateBytes, 131072);
  assert.equal(config.pollMs, 5000);
  assert.equal(new URL(config.targetUrl).hostname, "example.com");
  assert.ok(config.verifyUrls.every((url) => new URL(url).hostname === "example.com"));
  assert.equal(config.cookieDomain, "example.com");
  assert.ok(config.chromeActivePortFile.endsWith(`${path.sep}DevToolsActivePort`));
  const file = path.join(home, "config.json");
  writeMode(file, JSON.stringify({
    TARGET_URL: "https://example.com/from-file",
    VERIFY_URLS: ["https://example.com/health"],
    COOKIE_DOMAIN: "example.com",
  }), 0o600);
  const merged = loadConfig({ CDP_CONFIG: file, TARGET_URL: "https://example.com/from-env" }, { home });
  assert.equal(merged.targetUrl, "https://example.com/from-env");
  assert.throws(() => loadConfig({ CDP_CONFIG: file, TARGET_URL: "http://example.com/" }, { home }), (err) => err.code === "EINVAL");
});

test("active port file uses the first line and a symlink falls back without being followed", () => {
  const dir = tempDir();
  const portFile = path.join(dir, "DevToolsActivePort");
  writeMode(portFile, "9333\nbrowser-path\n", 0o600);
  assert.equal(resolveCdpUrl(portFile), "http://127.0.0.1:9333");
  const target = path.join(dir, "secret-port");
  writeMode(target, "59999\n", 0o600);
  const link = path.join(dir, "port-link");
  fs.symlinkSync(target, link);
  assert.equal(resolveCdpUrl(link), FALLBACK_CDP_URL);
  assert.equal(FALLBACK_CDP_URL, "http://127.0.0.1:9222");
  assert.throws(() => assertLoopbackCdpUrl("http://example.com:9222"), (err) => err.code === "EINVAL");
  assert.throws(() => assertLoopbackCdpUrl("https://127.0.0.1:9222"), (err) => err.code === "EINVAL");
});
