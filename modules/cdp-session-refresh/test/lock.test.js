import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertStateDir, evaluateStateDir } from "../src/state-dir.js";
import { acquirePidLock, installLockCleanup, pidAlive, releasePidLock } from "../src/lock.js";
import { EventEmitter } from "node:events";

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cdp-state-"));
  fs.chmodSync(dir, 0o700);
  return dir;
}

test("STATE_DIR must be an owned mode 0700 directory and not a symlink", () => {
  const parent = tempDir();
  const dir = path.join(parent, "state");
  fs.mkdirSync(dir, { mode: 0o755 });
  assert.throws(() => assertStateDir(dir), (err) => err.code === "EPERM" && err.reason === "mode");
  fs.chmodSync(dir, 0o700);
  assert.doesNotThrow(() => assertStateDir(dir));
  const link = path.join(parent, "link");
  fs.symlinkSync(dir, link);
  assert.throws(() => assertStateDir(link), (err) => err.code === "EPERM" && err.reason === "symlink");
  const foreign = evaluateStateDir({
    isSymbolicLink() { return false; },
    isDirectory() { return true; },
    uid: 10,
    mode: 0o40700,
  }, 11);
  assert.deepEqual(foreign, { ok: false, reason: "owner" });
});

function deadPid() {
  for (const pid of [2147483646, 2147483645, 2147483644, 2147483643]) {
    if (!pidAlive(pid)) return pid;
  }
  throw new Error("no unused pid");
}

test("pid lock is single-instance and replaces a stale pid", () => {
  const dir = tempDir();
  const lockPath = path.join(dir, "daemon.lock");
  assert.equal(pidAlive(process.pid), true);
  const dead = deadPid();
  assert.equal(pidAlive(dead), false);
  const fd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
  fs.writeFileSync(fd, `${dead}\n`);
  fs.closeSync(fd);
  const lock = acquirePidLock(lockPath);
  assert.equal(lock.pid, process.pid);
  assert.match(fs.readFileSync(lockPath, "utf8"), new RegExp(`^${process.pid}\\n$`));
  assert.throws(() => acquirePidLock(lockPath), (err) => err.code === "ELOCKED" && err.pid === process.pid);
  const emitter = new EventEmitter();
  installLockCleanup(lock, emitter);
  emitter.emit("exit");
  assert.equal(fs.existsSync(lockPath), false);
  const again = acquirePidLock(lockPath);
  releasePidLock(again);
  assert.equal(fs.existsSync(lockPath), false);
});

test("a fresh empty lock is kept and an old corrupt lock is reclaimed", () => {
  const dir = tempDir();
  const fresh = path.join(dir, "fresh.lock");
  fs.writeFileSync(fresh, "");
  fs.chmodSync(fresh, 0o600);
  assert.throws(() => acquirePidLock(fresh), (err) => err.code === "ELOCKED");
  assert.equal(fs.readFileSync(fresh, "utf8"), "");
  const stale = path.join(dir, "stale.lock");
  fs.writeFileSync(stale, "not-a-pid");
  fs.chmodSync(stale, 0o600);
  const old = (Date.now() / 1000) - 30;
  fs.utimesSync(stale, old, old);
  const lock = acquirePidLock(stale);
  assert.equal(lock.pid, process.pid);
  assert.match(fs.readFileSync(stale, "utf8"), new RegExp(`^${process.pid}\\n$`));
  releasePidLock(lock);
});

test("two starters cannot both own a reclaimed lock", async () => {
  const dir = tempDir();
  const lockPath = path.join(dir, "daemon.lock");
  fs.writeFileSync(lockPath, `${deadPid()}\n`, { mode: 0o600 });
  const source = `
    import { acquirePidLock } from ${JSON.stringify(new URL("../src/lock.js", import.meta.url).href)};
    try {
      acquirePidLock(process.env.LOCK_PATH);
      process.stdout.write("won " + process.pid + "\\n");
      setInterval(() => {}, 1000);
    } catch (err) {
      process.stdout.write("lost " + err.code + "\\n");
    }
  `;
  const start = () => spawn(process.execPath, ["--input-type=module", "-e", source], {
    env: { ...process.env, LOCK_PATH: lockPath },
  });
  const first = start();
  const second = start();
  const output = async (child) => {
    let text = "";
    child.stdout.on("data", (chunk) => { text += chunk; });
    for (let i = 0; i < 50 && !text.includes("\n"); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return text;
  };
  const [left, right] = await Promise.all([output(first), output(second)]);
  first.kill("SIGTERM");
  second.kill("SIGTERM");
  const won = [left, right].filter((line) => line.startsWith("won"));
  const lost = [left, right].filter((line) => line.startsWith("lost"));
  assert.equal(won.length, 1);
  assert.equal(lost.length, 1);
  const pid = Number(won[0].trim().split(" ")[1]);
  assert.match(fs.readFileSync(lockPath, "utf8"), new RegExp(`^${pid}\\n$`));
});

test("pid lock refuses a symlink and does not replace its target", () => {
  const dir = tempDir();
  const target = path.join(dir, "target");
  const lockPath = path.join(dir, "daemon.lock");
  fs.writeFileSync(target, `${process.pid}\n`);
  fs.symlinkSync(target, lockPath);
  assert.throws(() => acquirePidLock(lockPath), (err) => err.code === "ELOOP");
  assert.equal(fs.readFileSync(target, "utf8"), `${process.pid}\n`);
});
