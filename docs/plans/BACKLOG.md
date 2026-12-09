# Backlog: Latch Chrome extension

Companion to [latch-chrome-extension.md](latch-chrome-extension.md). Items are ordered. Each is sized for a few hours of agent work, ships on its own branch and draft PR, and has acceptance criteria that can be checked without asking anyone.

## How to pick up work

- Take the first item whose **Needs operator** column is `no` and whose dependencies are done. Items marked `yes` wait for a window; do not start them on your own.
- An item that needs the operator asks **once**, saying exactly what will happen on their machine, how long it takes and how to undo it. If there is no answer, skip it and move on.
- Nothing here installs software, changes Chrome settings or touches a LaunchAgent unless the item says so and is marked `yes`.
- Every item keeps the existing opt-in shape: not installed by `install.sh`, no LaunchAgent until an item explicitly adds one, no secrets or cookie values in code, tests, logs or docs, examples use `example.com` only.
- The legacy CDP daemon is never stopped or reconfigured by any item before the cutover item (LX-33), which needs explicit approval.
- Size: **S** about 2 hours, **M** about 4 hours, **L** about 6 hours. Anything bigger should be split before starting.

## Index

| ID | Title | Size | Needs operator | Depends on |
|---|---|---|---|---|
| LX-01 | Bridge: Chrome restart survival proof | M | **yes** (restart window) | none |
| LX-02 | Bridge: live sign-in click proof | M | **yes** (presence, target OK) | none |
| LX-03 | Protocol v1: JSON Schema, golden fixtures, threat model | M | no | none |
| LX-04 | Module scaffold, build, lint, CI job | M | no | none |
| LX-05 | Hermetic browser harness with fake IdP and fake app | L | no | LX-04 |
| LX-06 | Spike: tier 0 refresh without the debugger | M | no | LX-05 |
| LX-07 | Spike: account-chooser click from `scripting` vs trusted input | S | no | LX-05 |
| LX-08 | Bridge: faster guard and warm connect | M | no | none |
| LX-09 | Native host shim (framing, origin check) | M | no | LX-03, LX-04 |
| LX-10 | Policy file: schema, validator, widening rule | M | no | LX-03 |
| LX-11 | Broker core: socket, peer check, routing, audit log | L | no | LX-09, LX-10 |
| LX-12 | Broker: scoped client tokens and Keychain access | M | no | LX-11 |
| LX-13 | Extension skeleton: native port, hello, reconnect, alarms | M | no | LX-05, LX-09 |
| LX-14 | Extension: profile identity, instance id, pairing, guard | M | no | LX-13, LX-10 |
| LX-15 | Extension: tabs and tab group, own-tab tracking | M | no | LX-13 |
| LX-16 | Extension: cookies API with exact-host scope | M | no | LX-13, LX-10 |
| LX-17 | Refresh engine (tier 0) and gap metrics | L | no | LX-06, LX-11, LX-16 |
| LX-18 | Tier 1: scripting reads and visible-tab screenshots | M | no | LX-15 |
| LX-19 | Tier 2: debugger with per-navigation gate | L | no | LX-15, LX-10 |
| LX-20 | Client library and CLI (`latchx`) | M | no | LX-12 |
| LX-21 | Installer for the host manifest (dry run first) | M | no | LX-09 |
| LX-22 | `latchx doctor` (read-only diagnostics) | S | no | LX-20, LX-21 |
| LX-23 | Multi-profile routing and per-profile policy | M | no | LX-14, LX-11 |
| LX-24 | CDP relay spike (Playwright over the debugger) | L | no | LX-19 |
| LX-25 | Service-worker lifecycle tests (kill, update, sleep simulation) | M | no | LX-13, LX-05 |
| LX-26 | Security self-review and abuse tests | M | no | LX-17, LX-19 |
| LX-27 | Docs: README, install guide, honest limits | M | no | LX-21 |
| LX-28 | First unpacked install in one profile, shadow mode | M | **yes** (Developer mode, infobar) | LX-17, LX-21, LX-26 |
| LX-29 | Shadow comparison against the legacy daemon, 3 days | S | no (after LX-28) | LX-28 |
| LX-30 | On-machine restart survival and 24 h worker soak | M | **yes** (restart window) | LX-28 |
| LX-31 | Live sign-in flow through the Latch extension | M | **yes** (presence, target OK) | LX-28 |
| LX-32 | Independent security review | M | **yes** (reviewer or second agent) | LX-26 |
| LX-33 | Canary cutover of one target and rollback drill | M | **yes** (explicit approval) | LX-29, LX-30, LX-31, LX-32 |
| LX-34 | Web Store private listing package | M | **yes** (developer account, submission) | LX-27 |
| LX-35 | Policy-install and infobar experiment | M | **yes** (managed-browser decision) | LX-28 |
| LX-36 | Full cutover and retirement hold | S | **yes** (explicit approval) | LX-33 |
| LX-37 | Release as an opt-in kit version | S | **yes** (publish approval) | LX-33 |

---

## Items

### LX-01 · Bridge: Chrome restart survival proof
Size M · Needs operator: **yes**, a window in which Chrome may be quit and relaunched. Restarting Chrome drops any open remote-debugging connection and brings back one Allow prompt for the legacy daemon, so the window must be announced first. Undo: none needed; the bridge and legacy daemon both reconnect.
- Write `prove-restart.js` (and a short runbook) that records connect state, asks the operator to quit and relaunch Chrome, then reconnects with the stored token and runs the profile guard.
- Run it once in the window.
- Acceptance: the result (reconnected without a prompt in N seconds, or the exact failure) is recorded in the module README under "Known limits" replacing "not tested"; the script exits non-zero on failure; no token or cookie value in output.

### LX-02 · Bridge: live sign-in click proof
Size M · Needs operator: **yes**, presence and an OK on one named non-production target.
- Add a `--click-sso` dry run that, on a target that has no valid session, clicks the account-chooser row for the expected account only and stops at the target's own page.
- Acceptance: the chooser click works or fails with a recorded reason; the account guard blocks the click when another account is visible (tested with a fake page first); results written into the README's "Not verified" list; no credentials typed.

### LX-03 · Protocol v1: schema, fixtures, threat model
Size M · Needs operator: no
- JSON Schema for `req`, `res`, `evt`, `hello`, `hello.ack`, `policy.sync`, and every method in the plan, plus the closed error-code list.
- Golden request and response examples per method, including failures.
- `THREAT-MODEL.md` (assets, actors, trust boundaries, abuse cases from section 4.4 of the plan).
- Acceptance: a validator test loads every fixture and passes; every error code has at least one fixture; no value-bearing field appears in any log-shaped example; the doc lists what is out of scope.

### LX-04 · Module scaffold, build, lint, CI
Size M · Needs operator: no
- Create `modules/latch-chrome-extension/` with `extension/`, `host/`, `broker/`, `client/`, `protocol/`, `test/`; MV3 `manifest.json` with a fixed `key`; deterministic build (no network at build, no postinstall, locked dependencies).
- CI job runs lint, unit tests and a manifest permissions check that fails if a permission outside the plan's list appears.
- Acceptance: `npm test` is green on a clean checkout; the permission check fails on an added `history` permission in a negative test; `install.sh` is unchanged.

### LX-05 · Hermetic browser harness
Size L · Needs operator: no (installs a test browser on the CI or agent box only, never on the operator's Mac)
- Launcher for headless Chromium with `--disable-extensions-except`, `--load-extension`, a temporary user-data directory and a `NativeMessagingHosts` manifest written inside it.
- Fake identity provider and fake app on loopback, mapped to `*.example.com` names, with switches: no re-issue while valid, account chooser, slow redirect, restricted frame, second account present.
- Acceptance: a test loads a trivial extension, makes it call `connectNative` to a stub host and gets a reply; the fake IdP reproduces "cookie not re-issued while valid" and "re-issued after removal"; the harness cleans every temp dir and process; CI job added.

### LX-06 · Spike: tier 0 refresh without the debugger
Size M · Needs operator: no
- In the harness, a throwaway extension removes a target cookie with `chrome.cookies.remove`, opens the sign-in URL in a tab, waits for `cookies.onChanged`, closes the tab.
- Acceptance: written result in `docs/plans/spikes/tier0.md` stating whether the bet holds for each fake IdP switch; if it does not hold for the account chooser, says what is needed instead; no production code depends on it yet. This result may change LX-17 and LX-19 priorities.

### LX-07 · Spike: account-chooser click, `scripting` vs trusted input
Size S · Needs operator: no
- Compare an in-page click from `chrome.scripting` with a debugger `Input.dispatchMouseEvent` click against the fake chooser, including a variant that ignores untrusted events.
- Acceptance: a short table in `docs/plans/spikes/click.md`; recommendation for which tier handles the chooser; notes what would need confirming on a real provider (that confirmation is LX-31).

### LX-08 · Bridge: faster guard and warm connect
Size M · Needs operator: no (changes only the bridge module and its tests)
- Cache the guard result across reconnects inside the daemon, probe on a timer instead of every connect, and measure the connect path with timing events.
- Acceptance: unit tests for the cache and expiry; timing events in `status.json`; no change to fail-closed behavior (a test proves a stale or mismatched result is never trusted); README states the measured warm connect time from a mock.

### LX-09 · Native host shim
Size M · Needs operator: no
- Implement stdio framing (4-byte native-endian length, UTF-8 JSON), the 1 MB host-to-browser limit with chunking, the origin argument check, and a clean exit on port close.
- Decide packaging (compiled binary, Node single-executable, or script with a pinned absolute interpreter) in a short decision record.
- Acceptance: fuzz-style tests for truncated, oversized and malformed frames; shim exits on a wrong origin argument; decision record committed; shim talks to a fake broker socket in a test.

### LX-10 · Policy file: schema, validator, widening rule
Size M · Needs operator: no
- Strict schema (unknown keys rejected), profile entries, cookie targets, client scopes; widening-versus-narrowing diff function; file-permission checks (mode, owner, no symlink).
- Acceptance: tests for each rejection class; a policy that adds an origin, tier or scope is classified `pending`; one that only removes is classified `apply`; error messages name keys, never values.

### LX-11 · Broker core
Size L · Needs operator: no
- Unix socket server in a private directory (`0700`, socket `0600`), peer uid check, routing to the right profile connection, audit log (host and path only), pause switch, lock against another writer of the same state file.
- Acceptance: tests with fake shim and fake client; a connection from another uid is refused (simulated); the audit log contains no query strings, values or tokens (scan test with planted secrets); `pause` makes every request fail with `forbidden_scope` within one second.

### LX-12 · Broker: scoped client tokens and Keychain access
Size M · Needs operator: no (tests use an injected fake keychain, not the real one)
- Challenge-response with per-client secrets, scopes defined in policy, Keychain access behind an interface.
- Acceptance: a client can call only what its scope allows; a replayed challenge is rejected; a secret never appears in a command line, URL or log (scan test); rotation is a documented command with a test.

### LX-13 · Extension skeleton
Size M · Needs operator: no
- Service worker that opens `connectNative`, sends `hello`, handles `hello.ack`, reconnects with bounded backoff using `chrome.alarms`, and answers `ext.version`.
- Acceptance: harness test shows hello round trip; killing the shim triggers a reconnect within the backoff bound; protocol mismatch is refused with `protocol_version`.

### LX-14 · Extension: identity, instance id, pairing, guard
Size M · Needs operator: no
- Random instance id in `chrome.storage.local`; `guard.profile` using `chrome.identity.getProfileUserInfo`; unpaired instances may only call `hello` and `pair.status`.
- Acceptance: harness tests for paired, unpaired, wrong account, account unreadable (all but the first fail closed); guard result reported with a reason code.

### LX-15 · Extension: tabs and tab group
Size M · Needs operator: no
- `tabs.open|navigate|close|list|group`, one group named for Latch, tracking of owned tab ids, `tab_not_owned` otherwise, close-on-disconnect.
- Acceptance: harness tests; tabs left open by a crashed client are closed on the next hello; operator-owned tabs are never listed or touched (test with a pre-existing tab).

### LX-16 · Extension: cookies with exact-host scope
Size M · Needs operator: no
- `cookies.get|remove|set|watch` with host matching by request hostname, optional suffix with exclude list, partition key handling, values returned only with the value scope.
- Acceptance: tests for a parent-domain cookie, a lookalike host, an excluded host, and a partitioned cookie; an out-of-scope request returns `origin_not_allowed` and logs only the host.

### LX-17 · Refresh engine (tier 0) and gap metrics
Size L · Needs operator: no
- Broker-side `refresh.run`: guard, remove cookie, open sign-in tab, wait for new cookie, verify through a policy-listed URL, write the state file (`0600`, atomic, `origins: []`), close the tab. Record per-cycle gap and re-issue behavior in `status.json`.
- Acceptance: harness runs against every fake IdP switch; the state file is byte-compatible with the bridge's; a cookie outside scope aborts the export; `needs_human` is returned (never typed through) when the flow asks for more than the chooser; zero gap is demonstrated in the "no re-issue while valid" case.

### LX-18 · Tier 1: scripting reads and visible-tab screenshots
Size M · Needs operator: no
- `page.read` (text and selected attributes, size-capped) and `page.screenshot` for the visible tab, with the per-origin gate.
- Acceptance: tests for a gated host, a restricted URL and an oversized page; no infobar appears (asserted in the harness where the browser exposes it); outputs carry no cookie or header data.

### LX-19 · Tier 2: debugger with per-navigation gate
Size L · Needs operator: no
- Lazy attach, `input.click|type|key`, full screenshot, detach on idle, detach when the tab leaves the allowlist or enters a restricted frame, `attach_unavailable` with fallback hint.
- Acceptance: tests for leaving the allowlist mid-session (debugger detaches within one navigation), idle detach, restricted frame, and the Stop button path; the typing method refuses to run on identity-provider password fields (selector and input-type check) by default.

### LX-20 · Client library and CLI `latchx`
Size M · Needs operator: no
- Node client plus CLI: `tabs`, `screenshot`, `read`, `refresh`, `policy status`, JSON output, non-zero exits on failure, token read from the Keychain interface at call time.
- Acceptance: CLI tests against the fake broker; `--help` documents scopes; no flag accepts a token value; short skill document so other agents can use it.

### LX-21 · Installer for the host manifest
Size M · Needs operator: no for the code and `--dry-run`; the real write on a Mac is part of LX-28
- `latch-bridge install|uninstall|status` with `--dry-run` default, support for Chrome, Chromium and a hermetic test directory, absolute-path and executable checks, hash recording.
- Acceptance: dry run prints the exact file and browsers found and writes nothing (test asserts no file touched); install into a temp directory in tests; uninstall removes only what it wrote.

### LX-22 · `latchx doctor`
Size S · Needs operator: no
- Read-only checks: host manifest present and valid, shim version, broker running, instance paired, extension version, policy status, and (read-only) whether the browser reports managed policies.
- Acceptance: each check has a pass and a fail test; output never prints a token or cookie value; exit code reflects the worst result.

### LX-23 · Multi-profile routing
Size M · Needs operator: no
- Broker supports several instances at once; policy per profile; a request names its profile and can never reach another profile's origins.
- Acceptance: tests with two fake instances proving isolation (profile A's client scope cannot act on profile B, and a wrong-profile guard failure on B does not affect A); status shows each profile.

### LX-24 · CDP relay spike
Size L · Needs operator: no
- Prototype a loopback websocket that maps DevTools Protocol commands to the debugger API with flat sessions, then run the bridge module's `prove.js` flow against it in the harness.
- Acceptance: `docs/plans/spikes/cdp-relay.md` with a go or no-go, the list of Playwright commands that failed, and the effort to close them; no production code merged unless go.

### LX-25 · Service-worker lifecycle tests
Size M · Needs operator: no
- Harness tests that kill the shim, force a worker restart, reload the extension and simulate a long idle period, then assert tab ownership, policy and the debugger state recover correctly.
- Acceptance: every scenario passes or has a filed, reproduced limitation written into the plan's section 4.2.

### LX-26 · Security self-review and abuse tests
Size M · Needs operator: no
- Walk the threat model: add tests for each abuse case (out-of-scope host, lookalike host, widened policy, replayed challenge, oversized frame, cookie value in logs, tab adoption without flag, debugger on a restricted frame).
- Acceptance: all abuse tests pass; a checklist file records each control with the test that proves it; permission list in the manifest matches the plan.

### LX-27 · Docs for outside readers
Size M · Needs operator: no
- Module README (what it is, tiers, honest limits, comparison with the bridge and legacy daemon), install guide for unpacked mode, uninstall, FAQ about the infobar.
- Acceptance: leak scan clean; every limit named in the plan appears in the README; no operator-specific names or paths.

### LX-28 · First unpacked install, one profile, shadow mode
Size M · Needs operator: **yes**. Asks for: turn on Developer mode in one profile, Load unpacked from a folder we prepare, accept the extension's permission prompt, allow the infobar to appear at tier 2, and let `latch-bridge install` write one host manifest file. About 10 minutes. Undo: remove the extension and run `uninstall`.
- Pair the instance, enable tier 0 only, shadow refresh into a temporary directory.
- Acceptance: `latchx doctor` green; guard passes for the right account; nothing written to any consumer's state file; the legacy daemon's state and process are untouched (checked before and after by hash of its status file and uptime).

### LX-29 · Shadow comparison, 3 days
Size S · Needs operator: no after LX-28
- Daily job compares names, expiry and scope between shadow output and legacy output (fingerprints only).
- Acceptance: report file per day; three consecutive days with matching scope and expiry or a written explanation for every difference; zero guard failures; no values in any report.

### LX-30 · On-machine restart survival and 24 h worker soak
Size M · Needs operator: **yes**, a Chrome restart window (one Allow prompt for the legacy daemon, announced first).
- Quit and relaunch Chrome; verify the extension reconnects with no prompt; run a 24 hour soak with periodic refreshes and one forced worker reload.
- Acceptance: reconnect time recorded; zero lost cycles or each loss explained; tabs closed; nothing left behind.

### LX-31 · Live sign-in flow through the Latch extension
Size M · Needs operator: **yes**, presence and an OK on one named non-production target.
- Run `refresh.run` end to end on a real provider flow; record whether tier 0 completes it and whether the chooser needed tier 1 or 2.
- Acceptance: outcome written to the plan; `needs_human` path exercised at least once safely; no credentials typed; guard blocked a deliberately wrong expectation.

### LX-32 · Independent security review
Size M · Needs operator: **yes**, a reviewer (a second agent and a person).
- Give the reviewer the threat model, the checklist and the abuse tests; collect findings.
- Acceptance: every finding is fixed or recorded as accepted risk with an owner; reviewer's sign-off recorded.

### LX-33 · Canary cutover of one target and rollback drill
Size M · Needs operator: **yes**, explicit approval in their own words, recorded with the date. Installing or testing is not approval.
- Move one low-risk target to the Latch extension; run seven days; rehearse rollback once.
- Acceptance: gate G3 items all true; no consumer-visible gap; rollback was a config change and took under five minutes.

### LX-34 · Web Store private listing package
Size M · Needs operator: **yes**, a developer account and the submission click.
- Prepare store assets, single-purpose statement, privacy policy text, permission justifications, and a reproducible build artifact.
- Acceptance: package builds from a tag; permission justifications match the manifest; nothing submitted without approval.

### LX-35 · Policy-install and infobar experiment
Size M · Needs operator: **yes**, a decision on whether a managed-browser state is acceptable (preferably on a scratch profile or spare machine).
- Test whether a forced install hides the infobar and what else changes (managed banner, removal blocked, non-managed Mac behavior).
- Acceptance: written result and a recommendation; fully reversible, with the undo steps verified.

### LX-36 · Full cutover and retirement hold
Size S · Needs operator: **yes**, explicit approval.
- Move the remaining targets, keep the legacy daemon configured but idle for the hold period.
- Acceptance: gate G4 items true; legacy files kept at least a further week.

### LX-37 · Release as an opt-in kit version
Size S · Needs operator: **yes**, publish approval.
- Version bump, changelog, release notes with the honest-limits section, template update if the skill changed.
- Acceptance: tests green; leak scan clean; the release is a draft until approved.
