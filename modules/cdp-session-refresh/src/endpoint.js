import fs from "node:fs";
import { FALLBACK_CDP_URL } from "./constants.js";

export function assertLoopbackCdpUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw Object.assign(new Error("cdp url refused"), { code: "EINVAL" });
  }
  if (parsed.protocol !== "http:") {
    throw Object.assign(new Error("cdp url refused"), { code: "EINVAL" });
  }
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw Object.assign(new Error("cdp url refused"), { code: "EINVAL" });
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error("cdp url refused"), { code: "EINVAL" });
  }
  return parsed.origin;
}

export function readActivePort(portFile) {
  let fd;
  try {
    fd = fs.openSync(portFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > 4096) return null;
    const line = fs.readFileSync(fd, "utf8").split(/\r?\n/, 1)[0].trim();
    if (!/^\d+$/.test(line)) return null;
    const port = Number(line);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return assertLoopbackCdpUrl(`http://127.0.0.1:${port}`);
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

export function resolveCdpUrl(portFile, fallback = FALLBACK_CDP_URL) {
  return readActivePort(portFile) || assertLoopbackCdpUrl(fallback);
}
