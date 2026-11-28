import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const moduleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function writeMode(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

function run(home, env) {
  return spawnSync("bash", ["install-launchagent.sh"], {
    cwd: moduleRoot,
    env: { ...process.env, HOME: home, NODE_BIN: process.execPath, ...env },
    encoding: "utf8",
  });
}

function dest(home) {
  return path.join(home, "Library/Application Support/Latch/cdp-session-refresh");
}

function plistBackups(plist) {
  const dir = path.dirname(plist);
  const prefix = `${path.basename(plist)}.bak.`;
  return fs.readdirSync(dir).filter((name) => name.startsWith(prefix)).sort();
}

test("installer copies files without loading unless INSTALL_LOAD=1", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cdp-copy-"));
  const copied = run(home, {});
  assert.equal(copied.status, 0, copied.stderr);
  assert.match(copied.stdout, /INSTALL_LOAD=1/);
  const root = dest(home);
  assert.equal(fs.existsSync(path.join(root, "src/daemon.js")), true);
  const plist = path.join(home, "Library/LaunchAgents/com.latch.mac-toolchain.cdp-session-refresh.plist");
  assert.equal(fs.existsSync(plist), true);
  const unloaded = run(home, { INSTALL_LOAD: "1" });
  assert.notEqual(unloaded.status, 0);
  assert.match(unloaded.stderr, /config\.json/);
  assert.equal(fs.existsSync(`${plist}.bak`), false);
  writeMode(path.join(root, "config.json"), JSON.stringify({
    TARGET_URL: "https://example.com/",
    VERIFY_URLS: ["https://example.com/health"],
    COOKIE_DOMAIN: "example.com",
  }), 0o600);
  const missingDep = run(home, { INSTALL_LOAD: "1" });
  assert.notEqual(missingDep.status, 0);
  assert.match(missingDep.stderr, /playwright-core/);
  assert.equal(fs.existsSync(`${plist}.bak`), false);
});

test("INSTALL_LOAD backs up the plist only after the gates pass", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cdp-load-"));
  assert.equal(run(home, {}).status, 0);
  const root = dest(home);
  const plist = path.join(home, "Library/LaunchAgents/com.latch.mac-toolchain.cdp-session-refresh.plist");
  fs.writeFileSync(plist, "previous-plist\n");
  writeMode(path.join(root, "config.json"), JSON.stringify({
    TARGET_URL: "https://example.com/",
    VERIFY_URLS: ["https://example.com/health"],
    COOKIE_DOMAIN: "example.com",
  }), 0o600);
  writeMode(path.join(root, "node_modules/playwright-core/package.json"), '{"name":"playwright-core"}\n', 0o600);
  const lsof = path.join(home, "lsof");
  fs.writeFileSync(lsof, "#!/bin/sh\nprintf '%s\\n' 'p4321' 'cnode'\n");
  fs.chmodSync(lsof, 0o700);
  const busy = run(home, { INSTALL_LOAD: "1", INSTALL_SKIP_LAUNCHD: "1", LSOF_BIN: lsof });
  assert.notEqual(busy.status, 0, busy.stdout);
  assert.match(busy.stderr, /4321/);
  assert.equal(plistBackups(plist).length, 0);
  assert.equal(fs.readFileSync(plist, "utf8"), "previous-plist\n");
  fs.writeFileSync(lsof, "#!/bin/sh\nexit 1\n");
  const loaded = run(home, { INSTALL_LOAD: "1", INSTALL_SKIP_LAUNCHD: "1", LSOF_BIN: lsof });
  assert.equal(loaded.status, 0, loaded.stderr);
  const first = plistBackups(plist);
  assert.equal(first.length, 1);
  const backupDir = path.dirname(plist);
  assert.equal(fs.readFileSync(path.join(backupDir, first[0]), "utf8"), "previous-plist\n");
  assert.equal(fs.existsSync(`${plist}.bak`), false);
  assert.match(fs.readFileSync(plist, "utf8"), /com\.latch\.mac-toolchain\.cdp-session-refresh/);
  assert.match(fs.readFileSync(plist, "utf8"), /ThrottleInterval/);
  const again = run(home, { INSTALL_LOAD: "1", INSTALL_SKIP_LAUNCHD: "1", LSOF_BIN: lsof });
  assert.equal(again.status, 0, again.stderr);
  const second = plistBackups(plist);
  assert.equal(second.length, 2);
  assert.equal(fs.readFileSync(path.join(backupDir, first[0]), "utf8"), "previous-plist\n");
});

test("a failed copy would keep the previous src because replacement is staged", () => {
  const text = fs.readFileSync(path.join(moduleRoot, "install-launchagent.sh"), "utf8");
  assert.match(text, /mktemp -d/);
  assert.doesNotMatch(text, /rm -rf "\$DEST\/src"/);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cdp-stage-"));
  assert.equal(run(home, {}).status, 0, "first copy");
  const marker = path.join(dest(home), "src/marker.txt");
  fs.writeFileSync(marker, "old");
  assert.equal(run(home, {}).status, 0, "second copy");
  const root = dest(home);
  const names = fs.readdirSync(root);
  assert.equal(names.some((name) => name.startsWith(".src-prev.")), false);
  assert.equal(names.some((name) => name.startsWith(".stage.")), false);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(fs.existsSync(path.join(root, "src/daemon.js")), true);
});
