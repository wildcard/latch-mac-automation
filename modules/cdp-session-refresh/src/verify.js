export function displayUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return "[invalid]";
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return "[invalid]";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

async function recordFetch(url, request) {
  const shown = displayUrl(url);
  if (shown === "[invalid]") return { url: shown, status: 0 };
  try {
    const status = await request(url);
    return { url: shown, status: Number(status) || 0 };
  } catch {
    return { url: shown, status: 0 };
  }
}

export async function verifyUrls(urls, fetchImpl) {
  const results = [];
  for (const url of urls || []) {
    results.push(await recordFetch(url, async (target) => {
      const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(15000)
        : undefined;
      const response = await fetchImpl(target, { method: "GET", redirect: "manual", signal });
      return Number(response.status) || 0;
    }));
  }
  return results;
}

// The browser context sends the session cookie jar. A cookieless fetch does not.
export async function verifyWithBrowser(context, urls) {
  if (!context || !context.request || typeof context.request.get !== "function") {
    throw Object.assign(new Error("session verify unavailable"), { code: "EVERIFY" });
  }
  const results = [];
  for (const url of urls || []) {
    results.push(await recordFetch(url, async (target) => {
      const response = await context.request.get(target, { maxRedirects: 0, timeout: 15000 });
      return typeof response.status === "function" ? response.status() : response.status;
    }));
  }
  return results;
}

export function verifyOk(results) {
  return Array.isArray(results) && results.length > 0 && results.every((item) => item.status === 200);
}
