# Chrome extension bridge (opt-in)

> **Status: untested against a live Chrome yet.** The code is covered by mocked unit tests (`npm test`, no Chrome, no network). It has not connected to a real browser. Treat the first run as a trial and follow [MIGRATION.md](MIGRATION.md). Not installed by `install.sh`.

A long-lived Node daemon that keeps a site session fresh in the operator's everyday, signed-in Chrome profile, and writes a Playwright storage-state file (`{cookies, origins: []}`). It is the successor to [`../cdp-session-refresh`](../cdp-session-refresh) for machines where the remote-debugging prompt is the problem.

## Why

`chrome://inspect` remote debugging makes Chrome ask "Allow remote debugging?" for every new client connection. A daemon that restarts, or a second script, means another prompt for a person who is not at the keyboard.

The [Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm) avoids the prompt. It lives inside the browser profile and talks to the client over a loopback websocket. With the extension's per-profile **token**, the connect page approves itself, so a restart of the daemon or of Chrome needs no click. This is the same shape as how the "ChatGPT for Chrome" extension (a Web Store extension plus a helper the desktop app registers with Chrome) reaches a signed-in profile without a per-connection prompt. This module only uses Microsoft's open-source extension; it does not use or copy OpenAI's.

What it adds on top: the connection and token handling, a profile account guard, the cookie and state-file guards below, a lock, reconnect with backoff, and a smoke test.

## Safety guards

- **Exact-email account chooser.** On Google's account chooser it clicks only the row for `WORK_EMAIL`. It never clicks a Continue button while another account's address is on the page.
- **Profile account guard.** Before any export (re-checked every 30 minutes) it opens the Google account page and requires the primary account to be exactly `WORK_EMAIL`, with no other account visible. A mismatch exits 2 and exports nothing. An unreadable page fails closed (no export, retried with backoff).
- **Exact-host cookie filter.** Cookies are exported only when their domain is `COOKIE_HOST_SUFFIX` or a subdomain of it, and not under an `EXCLUDE_HOST_SUFFIXES` entry. A cookie outside that scope makes the export fail instead of being skipped silently. `SIGN_IN_URL` and `VERIFY_URLS` must be inside the same scope, so cookies are never sent to another host. Verification requests carry cookies only for in-scope hosts.
- **State file.** Created mode `0600` before any byte is written, no symlink followed (a symlink at the destination is replaced), atomic rename, at most `MAX_STATE_BYTES` (hard cap 128 KB), `origins` always `[]`. An empty export never replaces the existing file.
- **Config file.** Refused when it is a symlink, not owned by the current user, or readable by group or world. Unknown keys are rejected. Error messages name the key, never the value. Output, trigger, status and lock files must live inside `STATE_DIR`.
- **No secrets in logs.** Cookie values and the token are never logged. The token is registered with the logger and redacted if it ever appears in an error. URLs are logged as host and path only.
- **One instance.** A lock file in `STATE_DIR` (mode `0600`, exclusive create, stale locks replaced). Set `LEGACY_LOCK_FILE` to the lock of an older daemon that writes the same files and this one refuses to start while that is alive.
- **Reconnect with backoff.** After a disconnect or three failed loop passes in a row (for example the person pressed Cancel on Chrome's debugging bar), it reconnects after 5 s, doubling to 5 min. The stored token is reused, so no prompt is involved. A missing token exits 3 and does not loop.

## Setup

1. Install the Playwright Extension in the Chrome profile you want to drive (Web Store link above). Accept its permission prompt.
2. Click the extension's toolbar icon to open **Manage clients** and copy the `PLAYWRIGHT_MCP_EXTENSION_TOKEN`. The token is specific to that profile.
3. Store it in the macOS Keychain yourself. The command prompts for the value, so it never lands in shell history, a file or a chat:
   ```bash
   security add-generic-password -s latch-pw-ext-token -a latch -w
   ```
4. Find the profile directory: open `chrome://version` in that profile and take the last path component of "Profile Path" (`Default`, `Profile 1`, ...).
5. Copy `config.example.json` to a private place, fill in your values, and `chmod 600` it. The example uses `example.com` only. Keys (all `UPPER_SNAKE`):

   | Key | Meaning |
   |---|---|
   | `WORK_EMAIL` | The one Google account this profile must hold. Used by the account chooser and the profile guard |
   | `CHROME_PROFILE_DIR` | `Default` or `Profile N` |
   | `KEYCHAIN_SERVICE`, `KEYCHAIN_ACCOUNT` | Where the token lives |
   | `STATE_DIR` | Private directory (created `0700`) for the lock, status, trigger and output files |
   | `TARGETS[].SIGN_IN_URL` | Page that starts the sign-in (https, inside the cookie scope) |
   | `TARGETS[].COOKIE_HOST_SUFFIX`, `EXCLUDE_HOST_SUFFIXES` | Cookie scope, see the host filter above |
   | `TARGETS[].COOKIE_NAMES` | Cookies that signal a completed login. At least one must come back with a new value |
   | `TARGETS[].SAVE_SCOPE` | `named` exports only `COOKIE_NAMES`; `host` exports every cookie in scope |
   | `TARGETS[].OUTPUT_PATH` | State file, relative to `STATE_DIR` |
   | `TARGETS[].VERIFY_URLS` | Optional in-scope URLs fetched with the saved cookies; the HTTP status is recorded |
   | `SSO_PROVIDER_HOST_SUFFIXES`, `SSO_BUTTON_SELECTORS` | Hosts where the "Continue with Google" button is clicked, and its selectors |
   | `LEGACY_LOCK_FILE` | Optional lock of an older daemon to refuse to run beside |
   | `REFRESH_INTERVAL_MIN`, `NEAR_EXPIRY_MIN` | Schedule (defaults 40 and 15) |

6. Install and check without touching Chrome:
   ```bash
   cd modules/chrome-extension-bridge
   PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --ignore-scripts
   node src/daemon.js --check --config /path/to/config.json    # CONFIG_OK targets=N token=present playwright-core=installed
   ```
7. Smoke test (opens one tab in the "Latch" tab group, prints the profile and the signed-in email, closes the tab):
   ```bash
   node src/smoke.js --config /path/to/config.json
   ```
8. Run: `node src/daemon.js --config /path/to/config.json`. Create the file named by `TRIGGER_FILE` (default `refresh.now` in `STATE_DIR`) to force a refresh. Status is in `status.json`.

## Warning bar and what the token allows

- While a client is attached, Chrome shows "Playwright Extension started debugging this browser" in every window of the profile. This is Chrome's own notice for the `chrome.debugger` API. Clicking Cancel drops the session; the daemon reconnects. Chrome hides the bar only for extensions installed by enterprise policy (`ExtensionInstallForcelist`) or when started with `--silent-debugger-extension-api`. This module does not do either.
- Anyone who holds the token can read every cookie in the profile through the extension. Keep it in the Keychain, rotate it from the extension's Manage clients page, and do not paste it anywhere.
- Playwright starts Chrome with the token in the extension's connect-page URL, so it is briefly visible in the local process list.
- Each connect opens the extension's connect page in a tab of that profile for a moment. `x-playwright-extension-background` keeps tabs from taking focus (needs Chrome 158.0.8127.2 or later).

## Known limits

- **Cookie clearing.** The extension refuses `Target.attachToTarget`, `Storage.setCookies`/`clearCookies` and `Network.clearBrowserCookies`. The step that deletes prior session cookies before sign-in therefore usually fails with this connection and is logged as `CLEAR_COOKIES_UNAVAILABLE`. Freshness is still enforced because an exported cookie must have a new value. If a site does not issue a new cookie without the clear, this module cannot refresh it until the extension is replaced by one that has the `cookies` permission.
- **Alpha Playwright.** `connectOverCDP('extension://chrome/<profile>')` exists in the Playwright 1.66 alpha line, not in stable 1.65.x. `package.json` pins `playwright-core@1.66.0-alpha-2026-12-06` exactly. The API can change before 1.66 is released.
- **Token mode opens a new tab only.** The client cannot take over tabs the person already has open. Pages that embed another extension's frame (`chrome-extension://`, `chrome://`) make Chrome detach the debugger.
- **Account probe selectors** for the Google account page are best-effort and unverified against a live page. If they miss, the guard fails closed and nothing is exported; the smoke test shows it first.
- **macOS only** for the Keychain lookup (`/usr/bin/security`).
- No LaunchAgent is provided yet.

## Tests

```bash
cd modules/chrome-extension-bridge && npm install --ignore-scripts && npm test
```

Mocks only: config validation, host scope, account decision, state-file guards, lock, token, logger redaction, refresh flow with a fake browser context.
