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

test("dry-run accepts a private config and does not connect", () => {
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
  const env = { ...process.env, HOME: home, CDP_CONFIG: config };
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
  fs.chmodSync(config, 0o644);
  const open = spawnSync(process.execPath, ["src/daemon.js", "--dry-run"], {
    cwd: moduleRoot,
    env,
    encoding: "utf8",
  });
  assert.equal(open.status, 1);
  assert.match(open.stderr, /EPERM|check/);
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
