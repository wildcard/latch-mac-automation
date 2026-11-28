import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import { installEpipeGuards } from "../src/epipe.js";

test("EPIPE on stdout and stderr is swallowed", () => {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const epipe = Object.assign(new Error("EPIPE"), { code: "EPIPE" });
  assert.throws(() => stdout.emit("error", epipe));
  installEpipeGuards(stdout, stderr);
  assert.doesNotThrow(() => stdout.emit("error", epipe));
  assert.doesNotThrow(() => stderr.emit("error", epipe));
});

test("EPIPE guard is installed once", () => {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  installEpipeGuards(stdout, stderr);
  installEpipeGuards(stdout, stderr);
  assert.equal(stdout.listenerCount("error"), 1);
  assert.equal(stderr.listenerCount("error"), 1);
  const daemon = fs.readFileSync(new URL("../src/daemon.js", import.meta.url), "utf8");
  assert.equal((daemon.match(/installEpipeGuards\(/g) || []).length, 1);
  assert.doesNotMatch(daemon, /\.on\("error"/);
  const guard = fs.readFileSync(new URL("../src/epipe.js", import.meta.url), "utf8");
  assert.match(guard, /on\("error", \(\) => \{\}\)/);
});

test("browser adapter only connects over loopback CDP", () => {
  const src = fs.readFileSync(new URL("../src/browser.js", import.meta.url), "utf8");
  assert.match(src, /connectOverCDP/);
  assert.doesNotMatch(src, /\.launch\(/);
  assert.doesNotMatch(src, /launchPersistent/);
  assert.doesNotMatch(src, /userDataDir/);
  assert.doesNotMatch(src, /\.close\(/);
  assert.doesNotMatch(src, /webkit|firefox|Safari/i);
  assert.doesNotMatch(src, /process\.kill/);
});
