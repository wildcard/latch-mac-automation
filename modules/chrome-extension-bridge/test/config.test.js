import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { hostInScope, loadConfig, normalizeConfig, readPrivateJson } from "../src/config.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const example = JSON.parse(fs.readFileSync(path.join(here, "..", "config.example.json"), "utf8"));
const clone = () => JSON.parse(JSON.stringify(example));
const home = path.join(os.tmpdir(), "ceb-home");

test("example config normalizes", () => {
  const c = normalizeConfig(clone(), { home });
  assert.equal(c.targets.length, 1);
  assert.equal(c.targets[0].outputPath, path.join(c.stateDir, "example-preview-state.json"));
  assert.equal(c.maxStateBytes, 131072);
});

test("hostInScope matches suffix and subdomains, honours excludes", () => {
  assert.ok(hostInScope("a.example.com", "example.com"));
  assert.ok(hostInScope(".example.com", "example.com"));
  assert.ok(hostInScope("example.com", "example.com"));
  assert.ok(!hostInScope("badexample.com", "example.com"));
  assert.ok(!hostInScope("example.com.evil.net", "example.com"));
  assert.ok(!hostInScope("x.live.example.com", "example.com", ["live.example.com"]));
  assert.ok(!hostInScope("live.example.com", "example.com", ["live.example.com"]));
  assert.ok(!hostInScope("", "example.com"));
});

test("rejects unknown keys, bad email, bad profile, http URL", () => {
  for (const mutate of [
    (c) => { c.EXTRA = 1; },
    (c) => { c.WORK_EMAIL = "not-an-email"; },
    (c) => { c.CHROME_PROFILE_DIR = "../Profile 1"; },
    (c) => { c.KEYCHAIN_SERVICE = "bad service; rm"; },
    (c) => { c.TARGETS[0].SIGN_IN_URL = "http://preview.example.com/"; },
    (c) => { c.TARGETS[0].SIGN_IN_URL = "https://user:pw@preview.example.com/"; },
    (c) => { c.TARGETS[0].COOKIE_NAMES = []; },
    (c) => { c.TARGETS[0].SAVE_SCOPE = "all"; },
    (c) => { c.MAX_STATE_BYTES = 10 * 1024 * 1024; },
  ]) {
    const c = clone();
    mutate(c);
    assert.throws(() => normalizeConfig(c, { home }), { code: "ECONFIG" });
  }
});

test("sign-in and verify URLs must be inside the cookie scope (cookies never go elsewhere)", () => {
  let c = clone();
  c.TARGETS[0].SIGN_IN_URL = "https://other.net/";
  assert.throws(() => normalizeConfig(c, { home }), /SIGN_IN_URL/);
  c = clone();
  c.TARGETS[0].VERIFY_URLS = ["https://live.example.com/"];
  assert.throws(() => normalizeConfig(c, { home }), /VERIFY_URLS/);
});

test("output path must stay inside STATE_DIR and be unique", () => {
  let c = clone();
  c.TARGETS[0].OUTPUT_PATH = "../escape.json";
  assert.throws(() => normalizeConfig(c, { home }), /OUTPUT_PATH/);
  c = clone();
  c.TARGETS.push({ ...c.TARGETS[0], NAME: "second" });
  assert.throws(() => normalizeConfig(c, { home }), /distinct/);
});

test("errors never echo values", () => {
  const c = clone();
  c.WORK_EMAIL = "secret-value-123";
  try { normalizeConfig(c, { home }); assert.fail("should throw"); } catch (e) { assert.ok(!e.message.includes("secret-value-123")); }
});

test("config file must be private, regular and not a symlink", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ceb-cfg-"));
  const f = path.join(dir, "config.json");
  fs.writeFileSync(f, JSON.stringify(example), { mode: 0o644 });
  fs.chmodSync(f, 0o644);
  assert.throws(() => readPrivateJson(f), /group or world/);
  fs.chmodSync(f, 0o600);
  assert.equal(readPrivateJson(f).WORK_EMAIL, example.WORK_EMAIL);
  const link = path.join(dir, "link.json");
  fs.symlinkSync(f, link);
  assert.throws(() => readPrivateJson(link), /symlink/);
  assert.throws(() => readPrivateJson(path.join(dir, "missing.json")), /not found/);
  assert.equal(loadConfig(f, { home }).workEmail, example.WORK_EMAIL);
});
