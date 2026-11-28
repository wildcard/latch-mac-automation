import fs from "node:fs";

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

export function acquirePidLock(lockPath) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, CREATE_FLAGS, 0o600);
      fs.writeFileSync(fd, `${process.pid}\n`);
      fs.fsyncSync(fd);
      return { fd, path: lockPath, pid: process.pid };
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
      if (owner == null) {
        throw Object.assign(new Error("lock file is unreadable"), { code: "EINVAL" });
      }
      if (pidAlive(owner)) {
        throw Object.assign(new Error("already running"), { code: "ELOCKED", pid: owner });
      }
      try {
        fs.unlinkSync(lockPath);
      } catch (unlinkErr) {
        if (unlinkErr.code !== "ENOENT") throw unlinkErr;
      }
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
