import fs from "node:fs";

export function evaluateStateDir(stat, uid) {
  if (typeof stat.isSymbolicLink === "function" && stat.isSymbolicLink()) {
    return { ok: false, reason: "symlink" };
  }
  if (typeof stat.isDirectory !== "function" || !stat.isDirectory()) {
    return { ok: false, reason: "not_directory" };
  }
  if (stat.uid !== uid) return { ok: false, reason: "owner" };
  if ((stat.mode & 0o777) !== 0o700) return { ok: false, reason: "mode" };
  return { ok: true };
}

export function assertStateDir(dir, uid = process.getuid()) {
  const stat = fs.lstatSync(dir);
  const result = evaluateStateDir(stat, uid);
  if (!result.ok) {
    throw Object.assign(new Error("state dir refused"), { code: "EPERM", reason: result.reason });
  }
  return stat;
}

export function ensureStateDir(dir, uid = process.getuid()) {
  let created = false;
  try {
    fs.lstatSync(dir);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    fs.mkdirSync(dir, { mode: 0o700 });
    created = true;
  }
  try {
    return assertStateDir(dir, uid);
  } catch (err) {
    if (created) {
      try { fs.rmdirSync(dir); } catch { /* not empty or already gone */ }
    }
    throw err;
  }
}
