import { hostInScope } from "./config.js";
import { assertWorkProfile } from "./account.js";
import { clickFirstVisible, pickAccount } from "./google.js";
import { safeUrl } from "./log.js";
import { writeState } from "./state-file.js";

const MIN_VALID_MS = 30 * 60 * 1000;
const WAIT_MS = 90 * 1000;
const cookieKey = (c) => `${c.name}@${c.domain}`;

export function scopeFilter(target) {
  return (c) => hostInScope(c.domain, target.cookieHostSuffix, target.excludeHostSuffixes);
}

// Returns { ok: true, meta } or { ok: false, error }. Throws only for guard failures (profile mismatch / unknown).
export async function refreshTarget({ context, config, target, log, ensureProfile, fetchImpl = fetch, outputPath = target.outputPath, allowClick = true, control = false }) {
  const inScope = scopeFilter(target);
  const names = new Set(target.cookieNames);
  const tag = `[${target.name}]`;
  const prior = new Set((await context.cookies()).filter((c) => inScope(c) && names.has(c.name)).map((c) => c.value));

  const page = await context.newPage();
  let saved = null;
  try {
    // Best effort: delete prior session cookies so the sign-in mints new ones. The Playwright Extension refuses
    // Target.attachToTarget, so this usually fails there; freshness is then enforced by the prior-value check below.
    let cleared = false;
    try {
      const cdp = await context.newCDPSession(page);
      for (const name of names) await cdp.send("Network.deleteCookies", { name, domain: `.${target.cookieHostSuffix}` });
      await cdp.detach().catch(() => {});
      cleared = true;
      log("CLEARED_PRIOR_COOKIES", tag);
    } catch (err) {
      log("CLEAR_COOKIES_UNAVAILABLE", tag, err?.message || String(err));
    }
    // The extension cannot delete cookies, so a still-valid session cookie would make the site skip the sign-in and no new
    // cookie would be minted. Instead, drop the Cookie header on this tab's requests to in-scope hosts only. Nothing is
    // deleted or added in the browser; the site simply sees a logged-out request, and its Set-Cookie replaces the old value.
    if (!cleared && target.stripCookieHeader) {
      await page.route((u) => hostInScope(u.hostname, target.cookieHostSuffix, target.excludeHostSuffixes), async (route) => {
        const headers = { ...route.request().headers() };
        for (const k of Object.keys(headers)) if (k.toLowerCase() === "cookie") delete headers[k];
        await route.continue({ headers });
      });
      log("COOKIE_HEADER_STRIP_ON", tag);
    }
    log("NAV_SIGN_IN", tag);
    await page.goto(target.signInUrl, { waitUntil: "commit", timeout: 30000 });
    const minExpiresMs = Date.now() + MIN_VALID_MS;
    const deadline = Date.now() + WAIT_MS;
    let lastAt = "";
    while (Date.now() < deadline) {
      const cookies = await context.cookies();
      const fresh = cookies.filter((c) => inScope(c) && names.has(c.name) && (c.expires <= 0 || c.expires * 1000 > minExpiresMs) && !prior.has(c.value));
      if (fresh.length > 0) {
        saved = cookies.filter((c) => inScope(c) && (target.saveScope === "host" || names.has(c.name)));
        break;
      }
      const url = page.url();
      const at = safeUrl(url);
      if (at && at !== lastAt) { log("PAGE_AT", tag, at); lastAt = at; }
      let host = "";
      try { host = new URL(url).hostname; } catch {}
      try {
        if (!allowClick) {
          if (host === "accounts.google.com" || config.ssoProviderHostSuffixes.some((s) => host === s || host.endsWith(`.${s}`))) log("CLICK_SKIPPED", tag, `host=${host}`);
        } else if (config.ssoProviderHostSuffixes.some((s) => host === s || host.endsWith(`.${s}`))) {
          if (await clickFirstVisible(page, config.ssoButtonSelectors.join(", "), "CLICK_SSO_PROVIDER", log)) {
            await page.waitForTimeout(2500);
            continue;
          }
        } else if (host === "accounts.google.com") {
          if (await pickAccount(page, config.workEmail, log, "")) {
            await page.waitForTimeout(2500);
            continue;
          }
        }
      } catch (err) {
        log("STEP_ERR", tag, err?.message || String(err));
      }
      await page.waitForTimeout(1000);
    }
    if (!saved) {
      // Names and domains only, never values.
      const seen = (await context.cookies()).filter(inScope).map(cookieKey);
      log("REFRESH_FAILED_NO_COOKIES", tag, "lastAt=" + lastAt, "scopedCookies=" + JSON.stringify(seen));
    }
  } finally {
    try { await page.close(); } catch {}
  }
  if (!saved) return { ok: false, error: "no_cookies" };

  await ensureProfile();
  let file;
  try {
    file = writeState(outputPath, saved, inScope, config.maxStateBytes);
  } catch (err) {
    log("REFRESH_FAILED_WRITE", tag, err?.code || "");
    return { ok: false, error: err?.code || "write_failed" };
  }
  const statuses = {};
  for (const u of target.verifyUrls) {
    const host = new URL(u).hostname;
    const header = saved.filter((c) => hostInScope(host, c.domain.replace(/^\./, ""), [])).map((c) => `${c.name}=${c.value}`).join("; ");
    try {
      const r = await fetchImpl(u, { headers: { Cookie: header }, redirect: "manual" });
      statuses[host] = r.status;
    } catch {
      statuses[host] = "ERR";
    }
  }
  // Optional negative control: the same URLs without cookies, to show the exported cookies are what changes the response.
  const controlStatuses = {};
  if (control) {
    for (const u of target.verifyUrls) {
      try { controlStatuses[new URL(u).hostname] = (await fetchImpl(u, { redirect: "manual" })).status; } catch { controlStatuses[new URL(u).hostname] = "ERR"; }
    }
  }
  const primary = saved.find((c) => names.has(c.name) && c.expires > 0);
  const meta = {
    updatedAt: new Date().toISOString(),
    file: { path: outputPath, ...file },
    cookies: saved.map((c) => ({ name: c.name, domain: c.domain, expires: c.expires > 0 ? new Date(c.expires * 1000).toISOString() : "session" })),
    statuses,
    ...(control ? { controlStatuses } : {}),
    expiresMs: primary ? primary.expires * 1000 : 0,
  };
  log("REFRESH_OK", tag, JSON.stringify({ file: { sizeBytes: file.sizeBytes, mode: file.mode }, cookies: meta.cookies.map((c) => c.name), statuses }));
  return { ok: true, meta };
}
