import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const moduleRoot = path.resolve(here, "..");
const root = path.resolve(here, "../../..");

test("heal core version stays 1.6.0 while the toolchain is 1.8.0", () => {
  const toolchain = fs.readFileSync(path.join(root, "TOOLCHAIN_VERSION"), "utf8").trim();
  assert.equal(fs.readFileSync(path.join(root, "VERSION"), "utf8").trim(), "1.6.0");
  assert.equal(toolchain, "1.8.0");
  const pkg = JSON.parse(fs.readFileSync(path.join(moduleRoot, "package.json"), "utf8"));
  assert.equal(pkg.version, toolchain);
  const heal = fs.readFileSync(path.join(root, "grok-bot-local-exec-heal.sh"), "utf8");
  assert.match(heal, /KIT_VERSION="1\.6\.0"/);
  const install = fs.readFileSync(path.join(root, "install.sh"), "utf8");
  assert.match(install, /com\.latch\.grok-bot-local-exec-heal/);
  assert.doesNotMatch(install, /cdp-session-refresh/);
});

test("LaunchAgent template is opt-in and uses placeholder paths", () => {
  const plist = fs.readFileSync(new URL("../com.latch.mac-toolchain.cdp-session-refresh.plist.tmpl", import.meta.url), "utf8");
  assert.match(plist, /com\.latch\.mac-toolchain\.cdp-session-refresh/);
  assert.match(plist, /StandardOutPath/);
  assert.match(plist, /StandardErrorPath/);
  assert.match(plist, /__HOME__/);
  assert.match(plist, /__NODE__/);
  assert.match(plist, /<key>ThrottleInterval<\/key>\s*<integer>60<\/integer>/);
  assert.doesNotMatch(plist, /\/Users\//);
  assert.doesNotMatch(plist, /com\.latch\.grok-bot-local-exec-heal/);
  const example = JSON.parse(fs.readFileSync(new URL("../config.example.json", import.meta.url), "utf8"));
  assert.equal(new URL(example.TARGET_URL).hostname, "example.com");
  assert.ok(example.VERIFY_URLS.every((url) => new URL(url).hostname === "example.com"));
  assert.doesNotMatch(JSON.stringify(example), /@/);
});

test("opt-in installer writes the CDP agent and does not write the heal agent", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cdp-install-"));
  const nodeBin = process.execPath;
  const result = spawnSync("bash", ["install-launchagent.sh"], {
    cwd: moduleRoot,
    env: { ...process.env, HOME: home, INSTALL_SKIP_LAUNCHD: "1", NODE_BIN: nodeBin },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const plistPath = path.join(home, "Library/LaunchAgents/com.latch.mac-toolchain.cdp-session-refresh.plist");
  assert.equal(fs.statSync(plistPath).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(home, "Library/LaunchAgents/com.latch.grok-bot-local-exec-heal.plist")), false);
  const read = spawnSync("python3", ["-c", `
import plistlib, sys
with open(sys.argv[1], "rb") as handle:
    data = plistlib.load(handle)
print(data["Label"])
print(data["ProgramArguments"][0])
print(data["StandardOutPath"])
print(data["StandardErrorPath"])
`, plistPath], { encoding: "utf8" });
  assert.equal(read.status, 0, read.stderr);
  const [label, node, outLog, errLog] = read.stdout.trim().split("\n");
  assert.equal(label, "com.latch.mac-toolchain.cdp-session-refresh");
  assert.equal(node, nodeBin);
  assert.match(outLog, /MacToolchainCdpSessionRefresh\.out\.log$/);
  assert.match(errLog, /MacToolchainCdpSessionRefresh\.err\.log$/);
  assert.equal(fs.statSync(path.join(home, "Library/Application Support/Latch/cdp-session-refresh/state")).mode & 0o777, 0o700);
});
