import crypto from "node:crypto";
import fs from "node:fs";

export function triggerExists(filePath) {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch (err) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
}

// Rename is the claim. The claimed name is removed without reading a symlink target.
export function consumeTrigger(filePath) {
  const rand = crypto.randomBytes(6).toString("hex");
  const claimed = `${filePath}.consumed.${process.pid}.${rand}`;
  try {
    fs.renameSync(filePath, claimed);
  } catch (err) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
  let stat;
  try {
    stat = fs.lstatSync(claimed);
  } catch (err) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
  if (stat.isFile() || stat.isSymbolicLink()) {
    fs.unlinkSync(claimed);
    return true;
  }
  try { fs.renameSync(claimed, filePath); } catch { /* leave the claim if we cannot restore */ }
  throw Object.assign(new Error("trigger is not a file"), { code: "EINVAL" });
}
