import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const CREATE_FLAGS = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW | fs.constants.O_WRONLY;

// Create the temp inode mode 0600 before any byte is written, fsync, then rename.
export function atomicWriteFileSync(destPath, data, options = {}) {
  try {
    const existing = fs.lstatSync(destPath);
    if (existing.isSymbolicLink()) {
      throw Object.assign(new Error("refuse symlink destination"), { code: "ELOOP" });
    }
    if (!existing.isFile()) {
      throw Object.assign(new Error("destination is not a regular file"), { code: "EINVAL" });
    }
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }

  const dir = path.dirname(destPath);
  const base = path.basename(destPath);
  const rand = crypto.randomBytes(8).toString("hex");
  const tmp = path.join(dir, `${base}.tmp.${process.pid}.${rand}`);
  const fd = fs.openSync(tmp, CREATE_FLAGS, 0o600);
  try {
    const st = fs.fstatSync(fd);
    const mode = st.mode & 0o777;
    if (mode !== 0o600 || st.size !== 0) {
      throw Object.assign(new Error("pre-write file was not empty mode 0600"), { code: "EPERM" });
    }
    if (typeof options.beforeWrite === "function") {
      options.beforeWrite({ fd, path: tmp, mode, size: st.size });
    }
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    fs.writeFileSync(fd, buf);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
  } catch (err) {
    try { fs.closeSync(fd); } catch { /* already closed */ }
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
    throw err;
  }
  try {
    fs.renameSync(tmp, destPath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
    throw err;
  }
  let dirFd;
  try {
    dirFd = fs.openSync(dir, "r");
    fs.fsyncSync(dirFd);
  } finally {
    if (dirFd != null) fs.closeSync(dirFd);
  }
  return destPath;
}
