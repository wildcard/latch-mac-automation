export function domainMatches(cookieDomain, configured) {
  const want = String(configured || "").replace(/^\./, "").toLowerCase();
  const got = String(cookieDomain || "").replace(/^\./, "").toLowerCase();
  if (!want || !got) return false;
  return got === want || got.endsWith(`.${want}`);
}

export function cookieSelected(cookie, filter) {
  if (!cookie || typeof cookie.name !== "string" || typeof cookie.value !== "string") return false;
  if (!domainMatches(cookie.domain, filter.domain)) return false;
  if (filter.names && filter.names.length > 0 && !filter.names.includes(cookie.name)) return false;
  return true;
}

export function selectFreshCookies(cookies, priorValues, filter) {
  const prior = priorValues instanceof Set ? priorValues : new Set(priorValues || []);
  return (cookies || []).filter((cookie) => cookieSelected(cookie, filter) && !prior.has(cookie.value));
}

export async function clickFirstVisible(page, selectors) {
  for (const selector of selectors || []) {
    const locator = page.locator(selector);
    const count = await locator.count();
    for (let index = 0; index < count; index += 1) {
      const item = locator.nth(index);
      if (await item.isVisible()) {
        await item.click();
        return { clicked: true, selector, index };
      }
    }
  }
  return { clicked: false };
}

export async function withOwnedPage(browser, fn) {
  const contexts = typeof browser.contexts === "function" ? browser.contexts() : [];
  const context = contexts[0];
  if (!context || typeof context.newPage !== "function") {
    throw Object.assign(new Error("persistent chrome context missing"), { code: "ENOCONTEXT" });
  }
  const page = await context.newPage();
  try {
    return await fn(page, context);
  } finally {
    await page.close();
  }
}

export async function refreshSession({ browser, openCdp, filter, targetUrl, selectors, accountIdentifier }) {
  return withOwnedPage(browser, async (page) => {
    const cdp = await openCdp(page);
    const listed = await cdp.send("Network.getAllCookies");
    const priorCookies = (listed.cookies || []).filter((cookie) => cookieSelected(cookie, filter));
    const priorValues = new Set(priorCookies.map((cookie) => cookie.value));
    for (const cookie of priorCookies) {
      await cdp.send("Network.deleteCookies", {
        name: cookie.name,
        domain: cookie.domain,
        path: cookie.path || "/",
      });
    }
    await page.goto(targetUrl, { waitUntil: "domcontentloaded" });
    if (selectors && selectors.length > 0) await clickFirstVisible(page, selectors);
    if (accountIdentifier) {
      const text = await page.innerText("body");
      if (!String(text).includes(accountIdentifier)) {
        throw Object.assign(new Error("account identifier not present"), { code: "EACCOUNT" });
      }
    }
    const after = await cdp.send("Network.getAllCookies");
    const cookies = selectFreshCookies(after.cookies || [], priorValues, filter);
    const observedValues = priorCookies.map((cookie) => cookie.value).concat(cookies.map((cookie) => cookie.value));
    return { cookies, observedValues };
  });
}
