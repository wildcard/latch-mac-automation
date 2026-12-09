# Plan: a first-party Chrome extension for Latch

Status: **plan only, nothing here is implemented.** Written against kit 1.8.0.
Companion: [BACKLOG.md](BACKLOG.md) (ordered, idle-sized work items).

This plan covers (1) what Latch needs from a real, signed-in Chrome profile, (2) what the 1.8.0 extension bridge covers and does not, (3) the design of our own extension and native messaging host, (4) how to migrate without breaking what works, and (5) risks. It is written so that each piece can be built later in small steps by an agent that is otherwise idle, and so that anything touching the operator's machine is a named, separate step that needs the operator.

Terminology: the **operator** is the person whose Mac and Chrome profile are driven. The **legacy daemon** is the CDP refresher in [`modules/cdp-session-refresh`](../../modules/cdp-session-refresh) (remote debugging on the default port, one Allow prompt per new connection). The **bridge** is [`modules/chrome-extension-bridge`](../../modules/chrome-extension-bridge) (Playwright Extension 0.7.0 in token mode). The **Latch extension** is the new thing this plan designs.

---

## 1. Full-potential needs

### 1.1 What a Latch does in Chrome, today and wanted

| # | Capability | Why it exists |
|---|---|---|
| N1 | **Session refresh** of staff or preview logins: keep a fresh session-cookie state file for headless consumers | Headless tools cannot do the SSO dance; they need a current `{cookies, origins: []}` file |
| N2 | **Early refresh**: re-issue a still-valid cookie before it expires | Consumers must never see an expired cookie; some sites only re-issue when the old cookie is absent |
| N3 | **Preview walks and checks**: open pages with the real session, read text, take screenshots, compare against expectations | Reviewing a staging site as a signed-in user |
| N4 | **SSO approvals**: click "Allow" or the account chooser on a device-login or authorize page for the operator, for a known requester | Unblocks CLI logins for other bots without the operator being at the keyboard |
| N5 | **Screenshots and evidence**: page screenshots as receipts, with no secrets in frame | Proof that a step happened |
| N6 | **Help for other bots**: a narrow, audited interface other agents can ask Latch to use ("open this page, read this value, click this button") | One owner of the browser instead of every agent opening its own connection |
| N7 | **Profile and account awareness**: know which Chrome profile and which Google account is in front of every action, and refuse on mismatch | A wrong-profile action (personal account, wrong tenant) is the worst failure |
| N8 | **Multi-profile**: work with more than one profile on one Mac, each with its own expected account and its own allowed sites | The operator has work and personal profiles; they must never mix |
| N9 | **Unattended operation**: no prompt per connection, survive daemon restarts, Chrome restarts and sleep/wake | The operator is often away |
| N10 | **Quiet by default**: no focus stealing, tabs in a labelled group, closed on disconnect, nothing left behind | The operator is often present |
| N11 | **Trusted input**: clicks and typing that sites accept as real | Some SSO buttons ignore synthetic events |
| N12 | **Evidence of what happened**: an audit log of every browser action with host and path only, never values | Review after the fact |

### 1.2 Coverage map

Legend: ✅ handled, 🟡 partly or with caveats, ❌ not handled.

| Need | Legacy daemon | Bridge 1.8.0 | Why the bridge falls short | Latch extension (planned) |
|---|---|---|---|---|
| N1 refresh after expiry | ✅ | 🟡 | Works, but only after the old cookie expires (see N2) | ✅ |
| N2 early refresh | ✅ clears the cookie, then signs in | ❌ | The Playwright Extension has no `cookies` permission and refuses `Storage.setCookies`, `Storage.clearCookies`, `Network.clearBrowserCookies` and `Target.attachToBrowserTarget`. A still-valid cookie is never re-issued, so each cycle has a gap of about 15 to 30 s | ✅ via `chrome.cookies.remove` |
| N3 walks, reads, screenshots | ✅ | ✅ | Client can open only new tabs; cannot adopt existing ones | ✅ |
| N4 SSO approvals | ✅ (one prompt per connection) | 🟡 | No prompt, but clicks on live SSO pages are **untested** through the bridge | ✅ (to be proven, backlog) |
| N5 screenshots | ✅ | ✅ | Page screenshots work | ✅ |
| N6 help for other bots | 🟡 | 🟡 | Possible, but each caller needs the token or has to go through one daemon; no per-caller scoping | ✅ scoped client tokens |
| N7 profile and account guard | 🟡 | ✅ | Guard exists but loads the Google account page, so each connect costs about 10 s | ✅ cheap guard from `chrome.identity` plus a periodic web probe |
| N8 multi-profile | ❌ | 🟡 | One token per profile, one daemon config per profile; nothing coordinates them | ✅ one broker, one extension instance per profile |
| N9 unattended | ❌ prompt per new connection | 🟡 | No prompt. Chrome-restart survival **untested**; client is an alpha Playwright API | ✅ (restart survival proven in backlog before cutover) |
| N10 quiet | ✅ | 🟡 | A connect page opens in a tab of the profile each time; infobar on the controlled tab | ✅ no connect page; infobar only when the debugger tier is used |
| N11 trusted input | ✅ | ✅ | Proven on a harmless page | ✅ via `chrome.debugger` |
| N12 audit | 🟡 | 🟡 | Daemon logs exist; no unified record of all actions | ✅ broker audit log |

### 1.3 What the bridge cannot be fixed to do

Everything in the "falls short" column of N2 is a property of the third-party extension's permission set, not of our code. We cannot add `cookies` to someone else's extension. The only ways to close the gap are our own extension or a forced re-authentication parameter on each site, and the second is outside our control. This is the main reason the plan exists.

### 1.4 Parity target

"Parity" means: Latch can do from a signed-in Chrome profile what the desktop-app browser extensions from the big assistants do, with no per-connection prompt and with explicit per-site control. From the public documentation of one such extension, the baseline is:

- a Web Store extension plus a native messaging helper that the desktop app registers with the browser;
- permissions to use the page debugger, read and change site data, manage tab groups, talk to a native application, and (optionally) downloads and history;
- per-site allow once / allow for site / block lists, managed in the desktop app, and file-URL access for uploads;
- the same connection works across Chromium browsers.

What we take and what we deliberately leave:

| Feature | Take? | Notes |
|---|---|---|
| Native messaging helper, no remote-debugging prompt | Yes | Core of the design |
| Debugger-based page control | Yes, as an opt-in tier | Infobar trade-off, see 2.3 |
| Tab groups for visible attribution | Yes | One group named for Latch |
| Per-site allow and block lists | Yes, but **static policy**, not prompts | Latch runs unattended; widening needs a human, see 2.5 |
| Cookie access | Yes, scoped to exact hosts | This is the feature the bridge lacks |
| Side chat, page-context mentions, "Ask" menu | No | Not a Latch need |
| Bookmarks, notifications, history | No by default | History only as a separate, off-by-default capability if ever needed |
| Downloads and file upload | Later, opt-in | Not needed for current targets |
| Edge, Brave, Vivaldi, Opera | Later | Manifest and host-manifest paths differ per browser; design keeps the paths pluggable |

We do not copy or reuse any third-party extension code. The Playwright Extension is Apache-2.0 and the bridge only uses it as a user installs it; the Latch extension is written from scratch under the repository's MIT license.

---

## 2. Our own extension: design

### 2.1 Architecture

```
 clients (CLI, bots, refresh job)            one per Mac
        │  Unix socket, scoped token          ┌──────────────┐
        ▼                                     │  Chrome       │
 ┌────────────┐   stdio frames   ┌─────────┐  │  profile A    │
 │  latchd    │◄────────────────►│ host    │◄─┤  MV3 service  │
 │  (broker)  │  (per profile)   │ shim    │  │  worker       │
 │  LaunchAgt │◄────────────────►│         │◄─┤  profile B …  │
 └────────────┘                  └─────────┘  └──────────────┘
   policy.json, audit log,        started by Chrome via
   state files (0600)             connectNative
```

Components:

1. **Extension (MV3, service worker only).** No content scripts, no `externally_connectable`, no web-accessible resources. It is a thin, policy-enforcing executor: it receives requests over its native port, checks them against the policy it holds, runs them with Chrome APIs, and returns results and events. It holds no secrets other than a random per-install instance id.
2. **Native messaging host shim `com.latch.bridge`.** A tiny executable that Chrome launches when the service worker calls `chrome.runtime.connectNative`. It speaks Chrome's stdio framing on one side and connects to the broker's Unix socket on the other. It does nothing else. It exits when the port closes.
3. **Broker `latchd`.** A long-lived per-user process (LaunchAgent, opt-in). It owns the stable local endpoint, so clients do not care whether Chrome is running, restarting or has several profiles. It authenticates clients, scopes what each may do, forwards requests to the right profile's shim, writes audit logs and, for session refresh, writes the state files itself so cookie values never travel to a generic client.
4. **Clients.** A small Node library and CLI, plus an optional CDP relay (see 2.4) so existing Playwright code keeps working.

Why a broker and not "the host is the server": Chrome starts and stops the host with the extension's port. A host that is also the server disappears whenever Chrome quits or the service worker is recycled, which would put the old "is the endpoint up" problem back on every client. The broker makes the endpoint stable and the host disposable.

### 2.2 Manifest and permissions (least privilege)

Required:

| Permission | Used for | Notes |
|---|---|---|
| `nativeMessaging` | Reach the shim | Also keeps the service worker alive while the port is open |
| `cookies` | Read, remove and set cookies | Always paired with explicit `host_permissions` for allowlisted origins only |
| `tabs` | Open, navigate, close and list tabs; read URLs | Needed for the per-origin gate |
| `tabGroups` | One visible "Latch" group | Attribution for the operator |
| `storage` | Hold the synced policy and the instance id | `chrome.storage.local` |
| `alarms` | Reconnect backoff and timers | Service workers cannot rely on `setTimeout` |

Optional tiers (declared under `optional_permissions` where the API allows it, or shipped but unused until policy enables them):

| Permission | Used for | Trade-off |
|---|---|---|
| `scripting` | Read-only DOM extraction and in-page actions **without** the debugger | No infobar. Events are synthetic (`isTrusted` false), so some buttons ignore them |
| `debugger` | Trusted input, full-page screenshots, network events | Triggers Chrome's infobar, see 2.3 |
| `identity` + `identity.email` | `chrome.identity.getProfileUserInfo` for the cheap profile guard | Reports the browser-signed-in account (sync), which can differ from a web session. Used with a web probe, never alone |
| `webNavigation` | Enforce the allowlist at navigation commit time | Alternative: `tabs.onUpdated` plus debugger events |

Explicitly not requested: `<all_urls>` content scripts, `history`, `bookmarks`, `downloads`, `management`, `proxy`, `webRequest*`, `declarativeNetRequest`.

Host permissions: only the origins in the operator's policy. Prefer `optional_host_permissions` granted once, with a user gesture, on the extension's options page, so the install itself asks for no site access. Note that `debugger` is **not** limited by host permissions: once attached to a tab it can see any page. The per-origin limit for the debugger tier is therefore enforced in our own code (see 2.5), and that code is the most security-critical part of the extension.

### 2.3 `chrome.debugger` and its infobar

Attaching the debugger makes Chrome show "<extension> started debugging this browser" in every window of the profile, with a Cancel button that detaches the client. Facts to plan around:

- The bar appears for the whole time a tab is attached, not per command. Detach when idle.
- Chrome hides it for extensions installed by enterprise policy (`ExtensionInstallForcelist`) and with the `--silent-debugger-extension-api` launch switch. We use neither by default. The enterprise-policy route is a separate, optional experiment (backlog) because it has side effects: the browser shows as managed, the extension cannot be removed by the user, and on a Mac that is not managed the policy may simply not apply.
- The bar is also a feature: it is the operator's visible signal that something is controlling the browser. The design treats it as acceptable for trusted input and screenshots, and tries to avoid needing it for the main job.
- `chrome.debugger` cannot attach to `chrome://` pages, other extensions' pages, or the Web Store, and Chrome detaches if the page contains a restricted frame. The planned behavior is to report `attach_unavailable` and fall back to the `scripting` tier where possible.

**Key design bet: tier 0 needs no debugger.** Session refresh, the part that matters most, might need only `cookies`, `tabs` and a navigation:

1. Verify the profile and account guard.
2. Remove the target's session cookie for the exact host (`chrome.cookies.remove`).
3. Open the sign-in URL in a tab in the Latch group.
4. If the web session at the identity provider is still valid, the redirect completes by itself; wait for a new cookie via `chrome.cookies.onChanged`.
5. Close the tab; the broker verifies and writes the state file.

If an account chooser appears, the click needs tier 1 (debugger, trusted input) or an in-page click from `scripting` (to be tested; some identity providers accept it). So the infobar appears only on the rare path that needs a click. The first backlog spike tests this bet in a hermetic browser before anything else is built on it.

Tiers summary:

| Tier | APIs | Infobar | Typical use |
|---|---|---|---|
| 0 | cookies, tabs, tabGroups, alarms | No | Refresh when the identity session is live; list and close own tabs |
| 1 | + scripting, `tabs.captureVisibleTab` | No | Read page text and attributes; screenshot the visible tab |
| 2 | + debugger | Yes while attached | Trusted clicks and typing; full screenshots; network and console events |

Each tier is enabled per origin in policy; a request that needs a higher tier than allowed fails with `tier_not_allowed` and says which tier it needed.

### 2.4 Native messaging host `com.latch.bridge`

**Host manifest.** A JSON file named `com.latch.bridge.json`:

```json
{
  "name": "com.latch.bridge",
  "description": "Latch bridge host shim",
  "path": "/absolute/path/to/latch-bridge-host",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://<fixed-extension-id>/"]
}
```

Placement (macOS, current user):

| Browser | Directory |
|---|---|
| Chrome | `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/` |
| Chrome for Testing / Chromium | `~/Library/Application Support/Chromium/NativeMessagingHosts/` (and `<user-data-dir>/NativeMessagingHosts/` for a hermetic test profile) |
| Edge, Brave, Vivaldi | their own user-data directory, same subfolder name |
| System-wide (not planned) | `/Library/Google/Chrome/NativeMessagingHosts/` |

**Per profile, honestly.** Host manifests are per *browser user-data directory*, not per profile: all profiles of one Chrome share one manifest. Per-profile separation therefore comes from the extension instance, not from the manifest. Each profile's extension generates a random **instance id** at first run, includes it in its `hello`, and the broker maps instance id to a profile entry in the operator's policy (expected account, allowed origins). The operator pairs an instance with a profile once; until paired, the broker accepts only `hello` and `pair.status`.

Details that matter:

- `path` must be absolute and the file executable. Chrome launches it with a minimal environment (no shell `PATH`), so a script host must use an absolute interpreter path chosen at install time, or the host is a single static binary. Backlog item decides; the default recommendation is a small compiled binary or a Node single-executable build, to avoid depending on the user's Node install.
- Chrome passes the caller origin (`chrome-extension://<id>/`) as the first argument. The shim checks it equals the fixed id and exits otherwise.
- **Fixed extension id.** Put a `key` in the manifest so the id is the same for unpacked, packed and Web Store builds of our own dev key; `allowed_origins` is then stable. (A Web Store listing has its own id; the installer writes whichever ids the operator has enabled.)
- Framing: a 4-byte length in native byte order, then UTF-8 JSON. Host-to-Chrome messages are limited to 1 MB; Chrome-to-host to 64 MiB. Screenshots and large reads are chunked or written to a broker-owned file and returned by reference.
- Service-worker lifetime: an open `connectNative` port keeps an MV3 service worker alive. If the shim crashes the port closes; the worker reconnects with backoff via `chrome.alarms`, and on `runtime.onStartup` and `onInstalled`.

**Protocol (v1).** JSON, one object per frame, same shape on both hops (shim relays unchanged).

```json
{ "v": 1, "t": "req", "id": "c-1042", "method": "tabs.open",
  "params": { "url": "https://app.example.com/", "group": "Latch" },
  "ctx": { "client": "refresh", "profile": "p1" } }

{ "v": 1, "t": "res", "id": "c-1042", "ok": true,
  "result": { "tabId": 7, "windowId": 3 } }

{ "v": 1, "t": "res", "id": "c-1043", "ok": false,
  "error": { "code": "origin_not_allowed", "message": "host not in policy", "retryable": false } }

{ "v": 1, "t": "evt", "event": "cookie.changed",
  "data": { "host": "app.example.com", "name": "session", "cause": "explicit", "removed": false } }
```

- `t` is `req`, `res` or `evt`. `id` correlates a request and its response. Unknown fields are ignored; unknown major `v` is rejected.
- Handshake: the extension sends `hello` first: `{ extVersion, protocol: {min, max}, instanceId, capabilities[], tiers[], policyHash, browser: {name, version} }`. The broker answers `hello.ack` with the chosen protocol version and, if the policy hash differs, a `policy.sync`.
- Method families (all subject to policy): `guard.profile`, `tabs.open|navigate|close|list|group`, `cookies.get|remove|set|watch`, `refresh.run` (broker-driven composition of the others), `page.read|screenshot` (tier 1), `input.click|type|key` and `page.screenshot.full` (tier 2), `policy.sync|policy.status`, `ext.reload|ext.version`.
- Errors use a closed set of codes: `bad_request`, `unauthorized`, `forbidden_scope`, `origin_not_allowed`, `tier_not_allowed`, `profile_mismatch`, `profile_unreadable`, `attach_unavailable`, `tab_not_owned`, `timeout`, `browser_offline`, `protocol_version`, `internal`. Messages never contain cookie values, tokens or page text.
- Events: `cookie.changed`, `tab.closed`, `debugger.detached`, `profile.changed`, `port.shutdown`.
- Cookie values are returned only to a client that holds the `cookies.read-values` scope. The default refresh job does not hold it: `refresh.run` makes the broker write the state file and return names, expiry and a fingerprint only.

The schema lives as JSON Schema files next to golden request/response examples, so the extension, host, broker and clients are all tested against the same fixtures.

**Authentication between the shim, the broker and clients.**

- The broker listens on a Unix domain socket in a directory owned by the user with mode `0700`, the socket itself `0600`. On every connection it reads the peer's uid and pid (`getpeereid` or `LOCAL_PEERCRED`) and drops anything not the owner.
- The shim authenticates to the broker with a per-install shim secret kept in the macOS Keychain (service name `latch-bridge-shim`), via a challenge: the broker sends a nonce, the shim returns `HMAC(secret, nonce || instanceId)`. The shim obtains the secret from its own `security` call; the extension never sees it. Chrome's `allowed_origins` plus the origin argument check cover "who launched me"; the secret covers "who is talking to the broker".
- Clients authenticate with **scoped tokens** (Keychain service `latch-bridge-client`, one account per client name), same challenge. A token names a client and a scope list, for example `refresh` may call `refresh.run` and `cookies.watch` for the declared targets only; `walker` may call `tabs.*` and `page.read|screenshot` on allowlisted preview hosts but no `cookies.*`. Scopes are defined in the policy file, not the token.
- Tokens are never accepted on a command line, in a URL, or in an environment variable that is logged. They are read from the Keychain at call time. They are rotated by a command that writes the new value to the Keychain and restarts the client.
- Everything is local: no TCP listener by default. The optional CDP relay (below) listens on `127.0.0.1` with a random per-session path and requires the same token in a header.

**CDP relay (optional compatibility layer).** A second broker listener that exposes a Chrome DevTools Protocol websocket and translates it to `chrome.debugger.sendCommand` with flat sessions, so the existing Playwright-based code in the bridge module can `connectOverCDP` to Latch instead of a third-party extension. It is tier 2 only, per-origin gated like everything else, and not required for refresh. Whether chrome.debugger's flat-session support covers what Playwright needs is an open question (backlog spike).

### 2.5 Safety model

1. **Policy file** `policy.json` in the broker's private directory (`0600`, owner only). Contents: per profile `{ instanceId, expectedAccount, allowedOrigins[], tiers }`, per cookie target `{ host, cookieNames[], signInUrl, verifyUrls[] }`, per client `{ name, scopes[] }`. Validated strictly (unknown keys rejected, URLs must be `https` and inside the profile's allowed origins).
2. **Widening needs a human, narrowing does not.** The broker can push a policy that removes origins, tiers or scopes at any time. A policy that adds any of them is held as `pending` until the operator approves it on the extension's options page (a real click; also required by Chrome for new host permissions). This is the equivalent of the "allow for this site" prompt, moved off the unattended path.
3. **Exact-host cookie scope.** Cookie operations match the host exactly (or an explicitly listed suffix with an exclude list, as in the bridge). Domain cookies set for a parent domain are matched by the hostname of the request URL, never by "ends with". Cookies are never sent to another host and never leave the broker except as a state file for the declared target.
4. **Profile and account guard built in.** Every session starts with `guard.profile`: the profile's instance id must be paired, `chrome.identity.getProfileUserInfo` must report the expected account, and (cheap, cached for a configurable time) a web probe of the account page must show the expected primary account and no other. The broker also cross-checks the browser's own `Local State` profile list (read-only) for the profile-to-account mapping when the pairing was done by directory name. Any mismatch or unreadable result is `profile_mismatch` / `profile_unreadable` and the request fails closed. Guard failures are logged, never retried silently.
5. **Own tabs only.** The extension tracks tab ids it opened (and whether they are in the Latch group). Navigation, input and screenshots apply to owned tabs; `tab_not_owned` otherwise. Existing operator tabs are never read unless a policy flag `adopt` is set for that origin, off by default.
6. **Gate on every navigation.** For tier 1 and 2 the extension re-checks the tab's committed URL on every navigation (`webNavigation.onCommitted` or debugger `Page.frameNavigated`) and detaches / refuses if the tab left the allowlist or entered a restricted frame.
7. **No remote code.** MV3 forbids remotely hosted code and we add no `eval`, no dynamic import from the network. The build is reproducible from the repository and the extension contains no secrets.
8. **No page content in logs.** The audit log records time, client, method, host and path (no query), outcome and error code. Cookie values, tokens and page text are never logged; the logger redacts registered secrets as the bridge's does.
9. **Treat page text as untrusted.** `page.read` returns data for a caller that is itself responsible for not following instructions found on pages. The extension never executes anything it read from a page.
10. **Kill switches.** `latchd pause` (broker refuses everything), the extension's own Stop button (detaches the debugger, drops the port), and a policy `enabled: false`.

### 2.6 Installation without Web Store friction

Options, honestly compared:

| Route | Friction | Updates | Infobar | Fits |
|---|---|---|---|---|
| **A. Unpacked (Developer mode, Load unpacked)** | Operator turns on Developer mode and picks a folder once. Chrome may show a "disable developer mode extensions" warning on restart; must be checked on the target Chrome version. A stable `key` keeps the id fixed | Manual: build, then reload the extension (our `ext.reload` method can trigger `chrome.runtime.reload()`) | Yes at tier 2 | Phase 1 shadow testing |
| **B. Web Store, unlisted** | Developer account and a review. Broad permissions (`debugger`, `cookies`, `nativeMessaging`) draw scrutiny and may be rejected or slow; a privacy policy and a clear single-purpose statement are required. Unlisted means reachable by link only | Automatic | Yes at tier 2 | Phase 2, once stable |
| **B′. Web Store, private to trusted testers or an organization** | Same review; visibility limited to named accounts or a Workspace domain | Automatic | Yes at tier 2 | The safest listing to start with |
| **C. Enterprise policy `ExtensionInstallForcelist`** | Needs a managed-preferences profile or MDM. A machine that is not managed may ignore it for non-Store sources; a Store extension can be forced. Browser then shows as "managed" | Automatic | **Hidden** | Optional experiment; needs the operator's decision because of the managed-browser side effects |
| D. Packed `.crx` double-click or drag | Blocked by Chrome on macOS for non-Store extensions | n/a | n/a | Not viable |
| E. Launch flag `--load-extension` | Removed from branded Chrome builds in recent versions; still works in Chromium and Chrome for Testing | n/a | n/a | CI only, never the operator's Chrome |

Recommendation: **A for the first proofs, B′ to ship updates safely, C only as an optional experiment** if the infobar proves to be a real problem after tier 0 exists. Unpacked-only is a legitimate steady state for a single-operator install but updates are manual and the extension is easier to tamper with on disk, so the installer keeps the build in a user-owned directory and verifies a hash of the build before enabling tier 2.

The native host is installed separately by `latch-bridge install`, which writes the host manifest, supports `--dry-run`, prints exactly which file it will write and which browsers it found, and is reversible with `uninstall`. Nothing in the repository's `install.sh` installs it.

### 2.7 Update strategy

- **Versioning.** `extVersion` (semver) and `protocol` (integer major) are separate. The broker supports the current and previous protocol major; it refuses an extension outside its range with `protocol_version` and a clear message instead of misbehaving.
- **Order of upgrade.** Broker first (it accepts both), then extension, then clients.
- **Unpacked.** `latchx ext sync` copies the new build into a fresh versioned directory, repoints a `current` symlink only after hash verification, keeps the previous build, then asks the extension to reload. Rollback is repointing the symlink and reloading.
- **Web Store.** Auto-updates; we pin staged rollouts to the operator's profile first through the trusted-testers listing.
- **Policy and host shim.** The shim is versioned with the broker. A shim older than the broker is replaced by the installer; a mismatch is surfaced by `latchx doctor`.
- **Dependency hygiene.** Locked dependencies, no postinstall scripts, `npm audit` in CI, no network access at extension runtime.

### 2.8 Test harness

Layers, all runnable without the operator's Chrome:

1. **Unit.** Protocol schema validation with golden fixtures; policy validator; scope checker; host-matching and cookie-scope functions; framing encode/decode including 1 MB boundaries; token challenge.
2. **Component, fake Chrome.** The host shim and broker tested with a fake stdio peer that plays the extension; clients tested against a fake broker.
3. **Hermetic browser.** Headless Chromium (Playwright's bundled Chromium or Chrome for Testing, new headless) launched with `--disable-extensions-except` and `--load-extension` against a temporary user-data directory, with the host manifest written into that directory's `NativeMessagingHosts`. A **fake identity provider** and a **fake app** run on `127.0.0.1` and are mapped to `*.example.com` names with `--host-resolver-rules`, so cookie scope, exact-host matching and sign-in redirects can be exercised for real, offline. The fake provider has switches to model the real limits: "does not re-issue while the old cookie is valid", "shows an account chooser", "slow redirect", "restricted frame".
4. **CI.** A GitHub Actions job on a Linux runner runs layers 1 to 3 on every PR touching the module. Layer 3 is a separate job so unit failures are cheap to see.
5. **On-Mac proofs** are the only layer that needs the operator and are listed explicitly in the backlog with entry and exit criteria. They are never part of CI.

Assertions that must exist before cutover: guard fails closed on wrong account and on unreadable page; cookie ops refuse an out-of-scope host; a policy widening is held pending; the debugger detaches when a tab leaves the allowlist; the service worker recovers from a killed shim; protocol version mismatch is refused; no cookie value or token appears in logs, errors or the audit file (checked by scanning with known secret strings).

---

## 3. Migration path

Three stages of the same job: **legacy daemon (CDP)**, **bridge (third-party extension, 1.8.0)**, **Latch extension**. Each stage keeps writing the same `{cookies, origins: []}` state-file shape, so consumers never change.

```
 M0  legacy in charge (today)
 M1  bridge installed beside it, read-only checks and dry runs   ← done in 1.8.0
 M2  Latch extension installed beside both, shadow mode
 M3  canary: one low-risk target moves to the Latch extension
 M4  all targets on the Latch extension; legacy kept warm but idle
 M5  legacy retired after a hold period
```

### 3.1 Rules that hold at every stage

- **The legacy daemon stays untouched until the operator explicitly approves a cutover**, in their own words, recorded in the private notes with the date. An agent's say-so is never approval. Installing or testing a new component is not approval to stop the old one.
- **Shadow before switch.** In M2 the Latch extension refreshes into a temporary directory and the comparison job checks names, expiries, scope and fingerprints against what the legacy daemon produced. Values are never compared in the clear or logged.
- **No new prompts for the operator.** A stage that raises a prompt more than once per intended change fails its gate.
- **One lock.** Every daemon and broker refuses to start when another writer of the same state file is alive (the existing `LEGACY_LOCK_FILE` mechanism, extended to the broker).
- **Reversible by one command per stage**, documented before the stage starts and rehearsed once before the cutover.

### 3.2 Gates

| Gate | From → to | Must be true |
|---|---|---|
| G1 | M1 → M2 | Bridge restart-survival and live SSO click proofs recorded; hermetic harness green; protocol v1 frozen; security checklist (5.4) first pass done |
| G2 | M2 → M3 | At least 3 days of shadow refreshes with zero guard failures; refresh produced a cookie that authenticates a headless fetch on every in-scope target; no cookie value or token in any log; Chrome restart survival proven; operator has seen the infobar behavior at the tiers enabled |
| G3 | M3 → M4 | Canary target ran at least 7 days with **no consumer-visible gap** (state file never held an expired session cookie); rollback rehearsed; independent security review closed; operator approval in their own words |
| G4 | M4 → M5 | 14 days at M4 with no rollback; legacy files kept for at least a further week; operator approval in their own words |

A gate fails closed: if any item cannot be checked, the answer is "not yet".

### 3.3 Rollback

- **M2/M3 → previous stage:** `latchd pause`, remove the target from the Latch extension policy, and re-enable the previous daemon's target. Because the legacy daemon was never stopped, this is a config change, not a restoration.
- **M4 → M3:** the legacy daemon is still configured and warm; restart its refresh for the affected target. The output path is the same, so consumers do not change.
- **M5:** only after the hold; restoring means reinstalling from the repository at the last pre-retirement tag. The README of the legacy module stays in the repo.
- **Extension misbehaves in Chrome:** the extension's Stop button, then disable it in the extensions page; the broker reports `browser_offline` and refresh falls back to the previous stage if it is still configured.

---

## 4. Risks and open questions

### 4.1 Chrome policy and platform

- **Chrome changes the rules.** Branded Chrome has already restricted extension sideloading flags; Developer-mode warnings, the debugger infobar and `chrome.debugger` semantics could change. Mitigation: pin tested Chrome versions in the harness, keep tier 0 free of the debugger, keep the bridge and legacy paths until the Latch extension has a track record.
- **Device-bound session credentials.** If a site binds sessions to a key that never leaves the machine's secure hardware, an exported cookie file stops working for headless consumers, regardless of how we obtained it. The design keeps the browser as the place where the session is used (`page.*` and `refresh.run` verify in-browser) and treats "export to headless" as a capability that may disappear. Open: which of the targets will adopt this, and when.
- **Web Store review.** Open: whether an extension with `debugger`, `cookies` and `nativeMessaging` is accepted at all, even unlisted. The fallback is unpacked-only, which is acceptable for a single operator.
- **Managed Chrome.** On a machine that is already managed, the operator's organization may block unpacked extensions or native hosts. Open: how to detect this early (`chrome://policy` readout via the doctor command, read-only).
- **macOS permissions.** The host and broker are user-level processes with no special TCC grants. Open: whether Gatekeeper needs the host binary to be signed and notarized when Chrome launches it (likely when downloaded rather than built locally).

### 4.2 MV3 service-worker lifetime

- An MV3 service worker is terminated when idle, but an open native port keeps it alive. Open: behavior across Chrome updates, extension updates, sleep/wake and memory pressure, and what happens to an attached debugger session when the worker restarts.
- **Plan:** the worker holds no state that cannot be rebuilt. Tab ownership and the policy are in `chrome.storage.local` / `storage.session`; on start the worker re-sends `hello` with the list of owned tabs; the broker reconciles. A 24 hour soak with forced worker restarts is a backlog item, not an assumption.
- Timers use `chrome.alarms`; backoff is bounded.

### 4.3 Google and SSO sign-in flows

- A live sign-in can ask for a password, a second factor, a passkey, a "verify it's you" step or an account chooser. **None of the unattended paths may type credentials.** If the flow needs more than an account-chooser click for an expected account, the refresh stops with `needs_human` and reports it.
- Sign-in pages may treat debugger-attached browsers differently. Tier 0 is therefore preferred because it looks like ordinary navigation. Open: does clicking an account-chooser row from `scripting` work, or is trusted input needed?
- Pop-up based SSO ("Continue with …" opens a window) needs `tabs.onCreated` handling and the same allowlist for the pop-up host.
- Account probes depend on page layout; they fail closed and the harness has a canary for layout changes.

### 4.4 Security review

- **Threat model topics to write down first:** a malicious page reaching the extension (no content scripts or external messaging, so only through our own API surface); a local process of the same user reaching the broker (socket and token scopes; same-user malware can read the Keychain anyway, so the goal is to limit accidents and other bots, not to defend against root); a compromised client token (scoped, rotatable, no cookie-value scope by default); supply chain (locked dependencies, reproducible build, no remote code); confused deputy (a bot asking for a page that tricks it into asking for more).
- **Review gates:** self-review checklist before M2; independent review (a second agent and a human) before M3; re-review on any permission or scope change. Permission changes are called out in every release note.
- **Prompt injection:** page text is hostile input to whatever agent reads it. The extension returns data; policies about what an agent may do with it live in the agent's own rules. The audit log makes after-the-fact review possible.

### 4.5 Other open questions

- Does `chrome.debugger` flat-session support cover everything Playwright's `connectOverCDP` needs (the relay)? A spike decides whether the relay is worth building.
- Can the cheap guard (`chrome.identity`) replace the 10 s web probe, or is the probe needed on every start? Likely both, with the probe cached.
- Host language and packaging (compiled binary versus Node single-executable versus script with pinned interpreter).
- How does `adopt` (reading tabs the operator already has open) get a meaningful consent model, if ever? Default is no.
- Multi-browser support (Edge, Brave) after the Chrome path is proven.

---

## 5. Delivery plan

Work is cut into small, independently shippable items in [BACKLOG.md](BACKLOG.md). Principles:

1. **Prove the 1.8.0 bridge first** (restart survival, live sign-in click). These results decide how much the bridge is worth keeping as a fallback and they inform the extension design.
2. **Validate the key bet early** (tier 0 refresh without the debugger) in the hermetic harness, before building protocol and broker.
3. **Everything that does not touch the operator's machine goes first and runs while idle.** Items that need the operator are marked and kept few; each one asks once, with a precise description of what will happen, and is otherwise skipped.
4. **Every item ships behind the existing opt-in.** The extension module is not installed by `install.sh`, has no LaunchAgent until a backlog item adds an opt-in one, and follows the repository's usual PR shape.
5. **Release.** The module can ship as an opt-in kit release (draft PRs only until the operator says to publish). Documentation for outside readers (README, install guide, honest limits) is part of the work, not a trailing task.

### 5.1 Definition of done for "full potential"

All of the following hold on a real machine, recorded in the receipts:

- No prompt on any connect, including after a Chrome restart.
- Refresh produces a new cookie before expiry (no consumer-visible gap) on a site that re-issues only when the cookie is absent.
- A walk of a preview site with screenshots, with no infobar when tier 1 suffices.
- The profile guard refuses a wrong profile in under 2 s and passes the right one in under 3 s warm.
- Two profiles side by side, each with its own account expectation, neither able to act on the other's sites.
- A second bot can ask for a page read through a scoped token and cannot read cookies.
- Everything above runs for 7 days without a prompt or a silent failure, and the audit log explains every action.
