import crypto from "node:crypto";
import fs from "node:fs";
import { STALE_LOCK_GRACE_MS } from "./constants.js";

const CREATE_FLAGS = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW | fs.constants.O_WRONLY;

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err.code === "ESRCH") return false;
    if (err.code === "EPERM") return true;
    throw err;
  }
}

function readLockPid(lockPath) {
  let fd;
  try {
    fd = fs.openSync(lockPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch (err) {
    if (err.code === "ELOOP" || err.code === "ENOENT") return null;
    throw err;
  }
  try {
    const text = fs.readFileSync(fd, "utf8").trim();
    if (!/^[1-9]\d*$/.test(text)) return null;
    const pid = Number(text);
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    return pid;
  } finally {
    fs.closeSync(fd);
  }
}

function createExclusive(filePath, pid) {
  const fd = fs.openSync(filePath, CREATE_FLAGS, 0o600);
  fs.writeFileSync(fd, `${pid}\n`);
  fs.fsyncSync(fd);
  return { fd, stat: fs.fstatSync(fd) };
}

function closeQuiet(fd) {
  try { fs.closeSync(fd); } catch { /* already closed */ }
}

function unlinkQuiet(filePath) {
  try { fs.unlinkSync(filePath); } catch { /* already gone */ }
}

// link() fails with EEXIST and does not replace a lock created in the gap.
function restoreWithoutOverwrite(aside, lockPath) {
  try {
    fs.linkSync(aside, lockPath);
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
  }
}

// Move the stale lock aside, confirm its pid is still dead, then create the
// new lock only with O_EXCL. Never rename onto the lock path.
function reclaimStale(lockPath, pid) {
  const aside = `${lockPath}.claim.${pid}.${crypto.randomBytes(6).toString("hex")}`;
  try {
    fs.renameSync(lockPath, aside);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }

  let owner;
  try {
    owner = readLockPid(aside);
  } catch (err) {
    restoreWithoutOverwrite(aside, lockPath);
    unlinkQuiet(aside);
    throw err;
  }
  if (owner != null && pidAlive(owner)) {
    restoreWithoutOverwrite(aside, lockPath);
    unlinkQuiet(aside);
    return null;
  }

  let created;
  try {
    created = createExclusive(lockPath, pid);
  } catch (err) {
    unlinkQuiet(aside);
    if (err.code === "EEXIST") return null;
    throw err;
  }
  unlinkQuiet(aside);

  let current;
  try {
    current = fs.lstatSync(lockPath);
  } catch {
    closeQuiet(created.fd);
    return null;
  }
  if (current.ino !== created.stat.ino || readLockPid(lockPath) !== pid) {
    closeQuiet(created.fd);
    return null;
  }
  return { fd: created.fd, path: lockPath, pid };
}

export function inspectPidLock(lockPath) {
  let stat;
  try {
    stat = fs.lstatSync(lockPath);
  } catch (err) {
    if (err.code === "ENOENT") return { ok: true, reason: "absent" };
    return { ok: false, reason: "unreadable" };
  }
  if (stat.isSymbolicLink()) return { ok: false, reason: "symlink" };
  if (!stat.isFile()) return { ok: false, reason: "not_file" };
  const owner = readLockPid(lockPath);
  if (owner != null && pidAlive(owner)) return { ok: false, reason: "lock_held", pid: owner };
  return { ok: true, reason: owner == null ? "empty" : "stale" };
}

export function acquirePidLock(lockPath, options = {}) {
  const graceMs = options.graceMs ?? STALE_LOCK_GRACE_MS;
  const nowMs = options.nowMs ?? Date.now();
  const pid = options.pid ?? process.pid;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const created = createExclusive(lockPath, pid);
      const current = fs.lstatSync(lockPath);
      if (current.ino !== created.stat.ino) {
        try { fs.closeSync(created.fd); } catch { /* already closed */ }
        continue;
      }
      return { fd: created.fd, path: lockPath, pid };
    } catch (err) {
      if (err.code !== "EEXIST" && err.code !== "ELOOP") throw err;
      let stat;
      try {
        stat = fs.lstatSync(lockPath);
      } catch (statErr) {
        if (statErr.code === "ENOENT") continue;
        throw statErr;
      }
      if (stat.isSymbolicLink()) {
        throw Object.assign(new Error("lock file is a symlink"), { code: "ELOOP" });
      }
      if (!stat.isFile()) {
        throw Object.assign(new Error("lock file is not regular"), { code: "EINVAL" });
      }
      const owner = readLockPid(lockPath);
      if (owner != null && pidAlive(owner)) {
        throw Object.assign(new Error("already running"), { code: "ELOCKED", pid: owner });
      }
      const ageMs = nowMs - Number(stat.mtimeMs);
      if (owner == null && Number.isFinite(ageMs) && ageMs < graceMs) {
        throw Object.assign(new Error("lock file is busy"), { code: "ELOCKED" });
      }
      const claimed = reclaimStale(lockPath, pid);
      if (claimed) return claimed;
    }
  }
  throw Object.assign(new Error("lock file is busy"), { code: "ELOCKED" });
}

export function releasePidLock(lock) {
  if (!lock) return;
  try { fs.closeSync(lock.fd); } catch { /* already closed */ }
  try {
    const current = readLockPid(lock.path);
    if (current === lock.pid) fs.unlinkSync(lock.path);
  } catch { /* already gone */ }
}

export function installLockCleanup(lock, emitter = process) {
  const cleanup = () => releasePidLock(lock);
  emitter.on("exit", cleanup);
  return cleanup;
}
