import { execFileSync } from "node:child_process";

// Reads the Playwright Extension token from the macOS Keychain. The value is returned to the caller only;
// it is never printed, logged or written to disk by this module.
export function readToken({ service, account, exec = execFileSync }) {
  let out;
  try {
    out = exec("/usr/bin/security", ["find-generic-password", "-s", service, "-a", account, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    throw Object.assign(
      new Error(
        `TOKEN_MISSING: no Keychain item for service "${service}", account "${account}". ` +
          `Run: security add-generic-password -s ${service} -a ${account} -w   (it prompts for the value; copy it from the extension's Manage clients page)`
      ),
      { code: "TOKEN_MISSING" }
    );
  }
  const token = String(out).trim();
  if (!token) throw Object.assign(new Error(`TOKEN_EMPTY: Keychain item "${service}" is empty`), { code: "TOKEN_MISSING" });
  return token;
}

export function tokenPresent(opts) {
  try {
    readToken(opts);
    return true;
  } catch {
    return false;
  }
}
