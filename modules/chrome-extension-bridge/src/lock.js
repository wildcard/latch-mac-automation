import fs from "node:fs";

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

function readPid(file) {
  try { return parseInt(fs.readFileSync(file, "utf8"), 10); } catch { return 0; }
}

// Single-instance lock. Also refuses to run beside a legacy daemon that writes the same files (legacyLockFile).
// Returns { ok: true, release } or { ok: false, reason, holder }.
export function acquireLock(lockFile, { legacyLockFile = "", pid = process.pid } = {}) {
  if (legacyLockFile) {
    const legacy = readPid(legacyLockFile);
    if (legacy && pidAlive(legacy)) return { ok: false, reason: "legacy_daemon_running", holder: legacy };
  }
  const held = readPid(lockFile);
  if (held && held !== pid && pidAlive(held)) return { ok: false, reason: "lock_held", holder: held };
  try { fs.unlinkSync(lockFile); } catch {}
  let fd;
  try {
    fd = fs.openSync(lockFile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.writeSync(fd, String(pid));
  } catch (e) {
    return { ok: false, reason: "lock_acquire_failed", code: e.code };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  const release = () => { if (readPid(lockFile) === pid) { try { fs.unlinkSync(lockFile); } catch {} } };
  return { ok: true, release };
}
