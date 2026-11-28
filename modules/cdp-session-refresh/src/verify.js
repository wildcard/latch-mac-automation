export async function verifyUrls(urls, fetchImpl) {
  const results = [];
  for (const url of urls || []) {
    let parsed = null;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password) {
      results.push({ url: "[invalid]", status: 0 });
      continue;
    }
    try {
      const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(15000)
        : undefined;
      const response = await fetchImpl(url, { method: "GET", redirect: "manual", signal });
      results.push({ url, status: Number(response.status) || 0 });
    } catch {
      results.push({ url, status: 0 });
    }
  }
  return results;
}

export function verifyOk(results) {
  return Array.isArray(results) && results.length > 0 && results.every((item) => item.status === 200);
}
