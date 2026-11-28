import { displayUrl } from "./verify.js";

const SAME_SITE = new Set(["Strict", "Lax", "None"]);
const TRIGGER_OUTCOMES = new Set(["success", "failed", "backoff"]);

export function toStorageCookie(cookie) {
  let expires = -1;
  if (typeof cookie.expires === "number" && Number.isFinite(cookie.expires) && cookie.expires > 0) {
    expires = cookie.expires;
  }
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: typeof cookie.path === "string" && cookie.path.startsWith("/") ? cookie.path : "/",
    expires,
    httpOnly: Boolean(cookie.httpOnly),
    secure: cookie.secure !== false,
    sameSite: SAME_SITE.has(cookie.sameSite) ? cookie.sameSite : "Lax",
  };
}

export function buildStateDocument(cookies) {
  return {
    cookies: (cookies || []).map(toStorageCookie),
    origins: [],
  };
}

export function buildStatusDocument({ updatedAt, pid, result, reason, lastRefreshAt, stateStat, state, cookies, http, trigger }) {
  const doc = {
    updatedAt,
    pid,
    result,
    reason,
    lastRefreshAt: lastRefreshAt || null,
    state: stateStat
      ? {
          sizeBytes: stateStat.size,
          isRegularFile: Boolean(stateStat.isFile),
          mode: stateStat.mode,
        }
      : (state || null),
    cookies: (cookies || []).map((cookie) => ({
      name: cookie.name,
      domain: cookie.domain,
      expires: typeof cookie.expires === "number" && Number.isFinite(cookie.expires) ? cookie.expires : null,
    })),
    http: (http || []).map((item) => ({ url: displayUrl(item.url), status: item.status })),
  };
  if (trigger && TRIGGER_OUTCOMES.has(trigger.outcome)) {
    doc.trigger = {
      consumedAtMs: Number.isFinite(trigger.consumedAtMs) ? trigger.consumedAtMs : null,
      outcome: trigger.outcome,
    };
  }
  return doc;
}

export function nearestExpiryMs(cookies, nowMs) {
  let nearest = null;
  for (const cookie of cookies || []) {
    if (typeof cookie.expires !== "number" || !Number.isFinite(cookie.expires) || cookie.expires <= 0) continue;
    const ms = cookie.expires > 10_000_000_000 ? cookie.expires : cookie.expires * 1000;
    if (ms <= nowMs) continue;
    if (nearest == null || ms < nearest) nearest = ms;
  }
  return nearest;
}
