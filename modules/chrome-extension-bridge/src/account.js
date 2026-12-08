const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
export const ACCOUNT_PROBE_URL = "https://myaccount.google.com/?authuser=0";

const emailsIn = (strings) => [...new Set(strings.flatMap((s) => (String(s).match(EMAIL_RE) || []).map((e) => e.toLowerCase())))];

// Pure decision used by the guard: the primary account must be exactly the expected email and no other account may be visible.
export function decideAccount({ primaryLabels = [], identifiers = [] }, expectedEmail) {
  const expected = expectedEmail.toLowerCase();
  const primary = emailsIn(primaryLabels);
  const any = emailsIn(identifiers);
  const emails = [...new Set([...primary, ...any])];
  const email = primary[0] || (any.length === 1 ? any[0] : null);
  if (!email) return { state: "unknown", email: null, emails };
  if (email !== expected || emails.some((e) => e !== expected)) return { state: "mismatch", email, emails };
  return { state: "ok", email, emails };
}

// Opens the account page in a new tab of the bridge's tab group, reads the signed-in account, closes the tab.
export async function probeAccount(context, expectedEmail) {
  const page = await context.newPage();
  try {
    await page.goto(ACCOUNT_PROBE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForLoadState("load", { timeout: 15000 }).catch(() => {});
    const host = new URL(page.url()).hostname;
    if (host !== "myaccount.google.com") return { state: "unknown", email: null, emails: [], landedHost: host };
    await page.waitForSelector('[aria-label*="Google Account"], [data-email], [data-identifier]', { timeout: 10000 }).catch(() => {});
    const found = await page.evaluate(() => ({
      primaryLabels: [...document.querySelectorAll('[aria-label*="Google Account"]')].map((el) => el.getAttribute("aria-label") || ""),
      identifiers: [...document.querySelectorAll("[data-email],[data-identifier]")].map((el) => el.getAttribute("data-email") || el.getAttribute("data-identifier") || ""),
    }));
    return { ...decideAccount(found, expectedEmail), landedHost: host };
  } finally {
    try { await page.close(); } catch {}
  }
}

// Fails closed. Throws code MISMATCH (caller must abort) or UNKNOWN (caller must not export).
export async function assertWorkProfile(context, expectedEmail) {
  const r = await probeAccount(context, expectedEmail);
  if (r.state === "ok") return r.email;
  throw Object.assign(new Error(r.state === "mismatch" ? `PROFILE_GUARD_MISMATCH signedInCount=${r.emails.length}` : `PROFILE_GUARD_UNKNOWN landedHost=${r.landedHost}`), {
    code: r.state === "mismatch" ? "MISMATCH" : "UNKNOWN",
  });
}

// Profile guard factory shared by the daemon and the one-shot run. The result is cached for `recheckMs`.
// MISMATCH calls onMismatch (the daemon exits 2); UNKNOWN throws so nothing is exported.
export function makeProfileGuard({ getContext, email, log, onMismatch, recheckMs = 30 * 60 * 1000 }) {
  let okAt = 0;
  const ensure = async () => {
    if (Date.now() - okAt < recheckMs) return;
    try {
      const found = await assertWorkProfile(getContext(), email);
      okAt = Date.now();
      log("PROFILE_GUARD_OK", `email=${found}`);
    } catch (err) {
      if (err?.code === "MISMATCH") { log("PROFILE_GUARD_ABORT", err.message); onMismatch(err); }
      log("PROFILE_GUARD_FAIL_CLOSED", err?.message || String(err));
      throw new Error("profile guard could not confirm the configured account");
    }
  };
  ensure.reset = () => { okAt = 0; };
  return ensure;
}
