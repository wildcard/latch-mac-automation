import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDryRun } from "../src/check.js";

const moduleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cdp-check-"));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function lsofScript(dir, text) {
  const bin = path.join(dir, "lsof");
  fs.writeFileSync(bin, text);
  fs.chmodSync(bin, 0o700);
  return bin;
}

function privateConfig(home) {
  const state = path.join(home, "state");
  fs.mkdirSync(state, { mode: 0o700 });
  const config = path.join(home, "config.json");
  fs.writeFileSync(config, JSON.stringify({
    STATE_DIR: state,
    TARGET_URL: "https://example.com/",
    VERIFY_URLS: ["https://example.com/health"],
    COOKIE_DOMAIN: "example.com",
  }));
  fs.chmodSync(config, 0o600);
  return config;
}

function withPlaywrightStub(fn) {
  const root = path.join(moduleRoot, "node_modules/playwright-core");
  const created = !fs.existsSync(path.join(root, "package.json"));
  if (created) {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({
      name: "playwright-core",
      main: "index.cjs",
    }));
    fs.writeFileSync(path.join(root, "index.cjs"), "module.exports = { chromium: { connectOverCDP() {} } };\n");
  }
  try {
    return fn();
  } finally {
    if (created) fs.rmSync(root, { recursive: true, force: true });
  }
}

test("dry-run accepts a private config and does not connect", () => {
  const home = tempDir();
  const config = privateConfig(home);
  const lsof = lsofScript(home, "#!/bin/sh\nexit 1\n");
  const env = { ...process.env, HOME: home, CDP_CONFIG: config, LSOF_BIN: lsof };
  withPlaywrightStub(() => {
    const result = runDryRun(env, { home });
    assert.equal(result.ok, true, result.errors.join(","));
    assert.equal(result.endpoint, "http://127.0.0.1:9222");
    const child = spawnSync(process.execPath, ["src/daemon.js", "--check"], {
      cwd: moduleRoot,
      env,
      encoding: "utf8",
    });
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /check ok/);
  });
  fs.chmodSync(config, 0o644);
  const open = spawnSync(process.execPath, ["src/daemon.js", "--dry-run"], {
    cwd: moduleRoot,
    env,
    encoding: "utf8",
  });
  assert.equal(open.status, 1);
  assert.match(open.stderr, /EPERM|check/);
});

test("dry-run fails when playwright-core does not resolve", () => {
  const home = tempDir();
  const state = path.join(home, "state");
  fs.mkdirSync(state, { mode: 0o700 });
  const config = path.join(home, "config.json");
  fs.writeFileSync(config, JSON.stringify({
    STATE_DIR: state,
    TARGET_URL: "https://example.com/",
    VERIFY_URLS: ["https://example.com/health"],
    COOKIE_DOMAIN: "example.com",
  }));
  fs.chmodSync(config, 0o600);
  const result = runDryRun({ ...process.env, HOME: home, CDP_CONFIG: config }, {
    home,
    loadChromium() {
      throw Object.assign(new Error("playwright-core is not installed"), { code: "EDEPEND" });
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes("EDEPEND"));
});

test("dry-run fails when another CDP client is connected", () => {
  const home = tempDir();
  const config = privateConfig(home);
  const env = { ...process.env, HOME: home, CDP_CONFIG: config };
  const result = runDryRun(env, {
    home,
    loadChromium() {},
    listForeignCdpClients() {
      return [{ pid: 4321, command: "node" }];
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes("peer:4321"));
  const lsof = lsofScript(home, "#!/bin/sh\nprintf '%s\\n' 'p4321' 'cnode'\n");
  const child = spawnSync(process.execPath, ["src/daemon.js", "--check"], {
    cwd: moduleRoot,
    env: { ...env, LSOF_BIN: lsof },
    encoding: "utf8",
  });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /peer:4321/);
});

test("dry-run refuses a missing config instead of the example defaults", () => {
  const unset = runDryRun({});
  assert.deepEqual(unset, { ok: false, errors: ["no_config"], endpoint: null });
  const missing = runDryRun({ CDP_CONFIG: path.join(tempDir(), "missing.json") });
  assert.deepEqual(missing, { ok: false, errors: ["no_config"], endpoint: null });
  const child = spawnSync(process.execPath, ["src/daemon.js", "--check"], {
    cwd: moduleRoot,
    env: { ...process.env, CDP_CONFIG: path.join(tempDir(), "missing.json") },
    encoding: "utf8",
  });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /no_config/);
  assert.equal(child.stdout.includes("example.com"), false);
});

test("a foreign CDP client at startup exits 0 after one log line", () => {
  const home = tempDir();
  const config = privateConfig(home);
  const lsof = lsofScript(home, "#!/bin/sh\nprintf '%s\\n' 'p4321' 'cnode'\n");
  const child = spawnSync(process.execPath, ["src/daemon.js"], {
    cwd: moduleRoot,
    env: { ...process.env, HOME: home, CDP_CONFIG: config, LSOF_BIN: lsof },
    encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stderr);
  const lines = child.stderr.split("\n").filter((line) => line.includes("4321") || line.includes("EPEER"));
  assert.deepEqual(lines, ["cdp-session-refresh: another client is connected; stop pid 4321"]);
});

test("a config error exits 0 so launchd does not restart it", () => {
  const child = spawnSync(process.execPath, ["src/daemon.js"], {
    cwd: moduleRoot,
    env: { ...process.env, CDP_CONFIG: path.join(tempDir(), "missing.json") },
    encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stderr, /ENOENT/);
});
