const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const timeout = (pr, ms, dflt) => Promise.race([pr.catch(() => dflt), new Promise((r) => setTimeout(() => r(dflt), ms))]);

export async function clickFirstVisible(page, selector, label, log) {
  const loc = typeof selector === "string" ? page.locator(selector) : selector;
  const count = await timeout(loc.count(), 3000, 0);
  for (let i = 0; i < count; i++) {
    const item = loc.nth(i);
    if (await timeout(item.isVisible(), 3000, false)) {
      log?.(label, `index=${i}/${count}`);
      await item.click({ timeout: 10000 });
      return true;
    }
  }
  return false;
}

// Exact-email account chooser. Only ever clicks a row for `email`; never a different account and never a blind Continue
// while another account's address is on the page. `email` is validated by the config loader, so it is safe in selectors.
export async function pickAccount(page, email, log, prefix = "") {
  log?.(`${prefix}PICK_ENTER`);
  const sels = [
    `[data-identifier="${email}"]`,
    `[data-email="${email}"]`,
    `li:has-text("${email}")`,
    `div[role="link"]:has-text("${email}")`,
  ].join(", ");
  if (await clickFirstVisible(page, sels, `${prefix}CLICK_ACCOUNT`, log)) return "picked";

  const byText = page.getByText(email, { exact: true });
  const n = await timeout(byText.count(), 3000, 0);
  for (let i = 0; i < n; i++) {
    const it = byText.nth(i);
    if (await it.isVisible().catch(() => false)) {
      log?.(`${prefix}CLICK_ACCOUNT_TEXT`, `index=${i}/${n}`);
      await it.click({ timeout: 10000 });
      return "picked";
    }
  }
  const body = (await timeout(page.locator("body").innerText({ timeout: 3000 }), 4000, "")) || "";
  const others = (body.match(EMAIL_RE) || []).map((e) => e.toLowerCase()).filter((e) => e !== email.toLowerCase());
  if (body.toLowerCase().includes(email.toLowerCase()) && others.length === 0) {
    const cont = page.locator('button:has-text("Continue"), button:has-text("Allow")');
    if (await clickFirstVisible(page, cont, `${prefix}CLICK_CONTINUE`, log)) return "continued";
  }
  log?.(`${prefix}NO_ACCOUNT_ACTION`, `otherAccountsVisible=${others.length > 0}`);
  return null;
}
