import fs from "node:fs";

// Writes a Playwright storage state: {cookies, origins: []}. Mode 0600 from creation, no symlink followed, atomic rename,
// size capped, and every cookie must satisfy inScope so a bug cannot export cookies from another host.
export function buildState(cookies, inScope) {
  if (!Array.isArray(cookies) || cookies.length === 0) throw Object.assign(new Error("no cookies to export"), { code: "ENOCOOKIE" });
  if (!cookies.every((c) => c && typeof c.domain === "string" && inScope(c))) throw Object.assign(new Error("cookie outside scope refused"), { code: "ESCOPE" });
  return JSON.stringify({ cookies, origins: [] }, null, 2);
}

export function writePrivateFile(dest, payload, maxBytes) {
  if (Buffer.byteLength(payload, "utf8") > maxBytes) throw Object.assign(new Error("state too large"), { code: "EFBIG" });
  const tmp = `${dest}.tmp-${process.pid}`;
  try { fs.unlinkSync(tmp); } catch {}
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    fs.writeSync(fd, payload);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try { if (fs.lstatSync(dest).isSymbolicLink()) fs.unlinkSync(dest); } catch {}
  fs.renameSync(tmp, dest);
  fs.chmodSync(dest, 0o600);
  const st = fs.lstatSync(dest);
  return { sizeBytes: st.size, mode: (st.mode & 0o777).toString(8), isRegularFile: st.isFile() && !st.isSymbolicLink() };
}

export function writeState(dest, cookies, inScope, maxBytes) {
  return writePrivateFile(dest, buildState(cookies, inScope), maxBytes);
}
