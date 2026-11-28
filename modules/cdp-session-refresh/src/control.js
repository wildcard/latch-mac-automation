import fs from "node:fs";
import { readPrivateJson } from "./config.js";
import {
  BACKOFF_BASE_MS,
  BACKOFF_CAP_MS,
  BACKOFF_MAX_ATTEMPTS,
  BACKOFF_WINDOW_MS,
} from "./constants.js";

export function pathExists(filePath) {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch (err) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
}

export function controlBlock(paths) {
  if (pathExists(paths.disableFile)) return { blocked: true, reason: "disabled" };
  if (pathExists(paths.holdFile)) return { blocked: true, reason: "maintenance_hold" };
  return { blocked: false, reason: "clear" };
}

export function backoffDecision(attempts, nowMs, policy = {}) {
  const windowMs = policy.windowMs ?? BACKOFF_WINDOW_MS;
  const baseMs = policy.baseMs ?? BACKOFF_BASE_MS;
  const capMs = policy.capMs ?? BACKOFF_CAP_MS;
  const maxAttempts = policy.maxAttempts ?? BACKOFF_MAX_ATTEMPTS;
  const recent = (attempts || []).filter((stamp) => Number.isFinite(stamp) && stamp <= nowMs && nowMs - stamp < windowMs);
  if (recent.length >= maxAttempts) return { allow: false, reason: "circuit_open" };
  if (recent.length === 0) return { allow: true, reason: "allow" };
  const waitMs = Math.min(capMs, baseMs * 2 ** (recent.length - 1));
  const last = Math.max(...recent);
  if (nowMs - last < waitMs) return { allow: false, reason: "retry_backoff", waitMs };
  return { allow: true, reason: "allow" };
}

export function readAttempts(filePath) {
  const loaded = readPrivateJson(filePath);
  if (loaded.missing || loaded.value == null) return [];
  const attempts = loaded.value.attempts;
  if (!Array.isArray(attempts) || attempts.some((item) => typeof item !== "number" || !Number.isFinite(item))) {
    throw Object.assign(new Error("backoff file refused"), { code: "EINVAL" });
  }
  return attempts;
}
