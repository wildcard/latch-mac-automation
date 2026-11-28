const SAME_SITE = new Set(["Strict", "Lax", "None"]);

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

export function buildStatusDocument({ updatedAt, pid, result, reason, lastRefreshAt, stateStat, cookies, http }) {
  return {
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
      : null,
    cookies: (cookies || []).map((cookie) => ({
      name: cookie.name,
      domain: cookie.domain,
      expires: typeof cookie.expires === "number" && Number.isFinite(cookie.expires) ? cookie.expires : null,
    })),
    http: (http || []).map((item) => ({ url: item.url, status: item.status })),
  };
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
