# Latch Mac toolchain — specification

**Toolchain:** 1.8.0. **Heal core:** `mac-local-exec-self-heal` **1.6.0** (contract first written for 1.3.0, 2026-10-02). Heal behavior below is unchanged in 1.7.0 and 1.8.0.
**Date:** 2026-10-12 for the heal contract. Toolchain sections belong to the 1.7.0 draft.

## Contract

A LaunchAgent on the Mac restores **Grok Bot desktop process and on-Mac readiness signals** (a dune-reliability heartbeat younger than `HEARTBEAT_STALE_SEC`, or `bootOutcome=ready`).

It does **not** observe cloud `ListMachines.connected`. Since 1.5.0 it observes one Mac-local proxy for the S-NEW-D helper-exit signature (helper count, below); `cloudConnectObservable` stays `false`. It does **not** wake a sleeping Mac, open a lid, or repair WAN, VPN, or sign-in.

After a healable drop, the next ticks either:

- record `status=healed` and `readiness=ready`, or
- record `heal_incomplete` / `heal_failed` with `escalateHint`

They must not record `healed` just because a pid exists.

## Readiness (S7)

After `open -ga "Grok Bot"` (or the dry-run equivalent in tests), poll for up to `READINESS_WAIT_SEC` (default 75, target window 60–90s).

`healed` only if the process is alive **and** (`heartbeatAgeSec` is finite and **under** `HEARTBEAT_STALE_SEC` **or** `bootOutcome==ready`).

Otherwise:

- process alive but signals not ready → `heal_failed` is wrong; write `heal_incomplete`, `readiness=incomplete`
- process never appears → `heal_failed`, `readiness=failed`

Both set `action=relaunch` so the cooldown clock starts.

## Current safety gates

Default installation is observe-only with helper healing off. Active recovery
requires explicit installation policy, observation continuity and all restart
controls. See [the current maintenance packet](1.6.0/MAINTENANCE-CANDIDATE.md).
A recorded intentional Grok quit overrides local/operator/beacon triggers.
A confirmed absent Grok process can recover without a crash report, but an
unknown process identity remains observe-only. Hold/disable controls skip beacon
polling. Controls are
rechecked before app actions and during waits, retaining any spent attempt.

## Detection priority

1. Disable file → `disabled` (no relaunch; a request file is left in place; no beacon poll)
2. App bundle missing → `error` / `app_missing`
3. Unless an intentional quit was observed, `grok-bot-local-exec-heal.request` exists → `operator_request` (overrides local health, bypasses cooldown, file removed when relaunch starts)
4. Process not alive → `process_down`
5. Process up but no heartbeat file → `ok` / `process_up_no_heartbeat_file` (no relaunch)
6. Heartbeat age > `HEARTBEAT_STALE_SEC` → `heartbeat_stale_<sec>s`
7. `bootOutcome` present and not `ready` → `boot_outcome_<token>`. `<token>` keeps only letters, digits, `-`, and `_` (anything else becomes `_`) and is capped at 32 characters, so a raw outcome cannot land unbounded in the reason, the log, or a snapshot.
8. If `HEAL_ON_STUCK_SESSION=1` (default): pid unchanged and `heartbeatAtMs` unchanged for ≥ `STUCK_SEC` (default 120) → `heartbeat_frozen`
9. **Helper count below expected for ≥ `HELPER_MISSING_SEC` (1.5.0)** → `helper_missing`: relaunch when `HEAL_ON_HELPER_MISSING=1` (explicit active opt-in; the maintenance candidate requires a one-use PID-bound idle lease); `=0` is **log-only** (`status=observe`, `readiness=helper_missing_observe`, no relaunch)
10. Beacon heal-request (only polled when no local heal is needed, incl. in log-only `observe`) → `beacon_request` (bypasses cooldown)
11. Else → `ok` / `healthy`

Cooldown (`COOLDOWN_SEC`, default 300) suppresses another relaunch except `operator_request` and `beacon_request`. `helper_missing` **respects** cooldown.

One beacon relaunch per window: a second `beacon_request` inside `BEACON_RELAUNCH_WINDOW_SEC` → `beacon_suppressed`. The gate is elapsed time. At exactly `BEACON_RELAUNCH_WINDOW_SEC`, and after it, the next request is honored and still passes the restart guard. For `helper_missing`, the expected count becomes a floor after a relaunch (or across a pid change while a missing interval is already open). A `beacon_request`, `operator_request`, `heartbeat_stale_*`, or `process_down` relaunch keeps that same floor when a helper-short interval is open; a relaunch while the count meets the expected level clears it. While the live count is still short the kit stays `helper_suppressed`, including after `HELPER_RELAUNCH_WINDOW_SEC` (3600), and it does not store the lower count. A later outage can relaunch only after the count has met that floor and the window has elapsed. Both suppressed states escalate instead of looping.

## Helper-count observer (1.5.0, S-NEW-D helper-exit signature)

Background: [Prove D FAIL 2026-10-07](1.5.0/PROVE-D-FAIL-2026-10-07.md). During a real S-NEW-D, one of the two Grok Bot utility helpers of sub-type `node.mojom.NodeService` exited cleanly while the main process and its heartbeat stayed healthy; cloud `connected=false` lasted until the app respawned the helper ~50 min later.

Each tick (main pid alive, `HELPER_CHECK=1`):

- **Count** = direct children of the main pid whose `ps` comm basename starts with `HELPER_NAME` (default `Grok Bot Helper`), whose command starts with `$APP_PATH/Contents/` (a quoted path later in a shell command does not match), and whose `--utility-sub-type` is exactly `HELPER_SUBTYPE` (default `node.mojom.NodeService`). The GPU process is also named `Grok Bot Helper` on macOS; it is not counted because its subtype is not NodeService. Recorded as `helperCount` / `helperPids`.
- **Process names.** `exe` is the `ps` comm basename only when it is exactly `Grok Bot`, `Grok Bot Helper`, or `Grok Bot Helper` plus one of `(GPU)`, `(Renderer)`, `(Plugin)`, `(Alerts)`. Any other comm, including an argv[0] rewrite or any other suffix, is stored as `other`. The full command line is read only for processes inside the app path, and only `--type` / `--utility-sub-type` values matching `[A-Za-z0-9._-]` are kept. `type` is one of `utility`, `renderer`, `gpu-process`, `zygote`, `other`; anything else is `other`. Stored `subType` is one of `node.mojom.NodeService`, `network.mojom.NetworkService`, `storage.mojom.StorageService`, `audio.mojom.AudioService`, `video_capture.mojom.VideoCaptureService`, or null. The count still uses the raw subtype, so a custom `HELPER_SUBTYPE` still matches; only the stored field is filtered. Other apps’ argv (a curl `Authorization` header, a browser URL with a query secret) is not written.
- **Expected** = `HELPER_EXPECTED` when set (`helperExpectedSource=config`; this wins over a learned baseline), else the **learned baseline** (`learned`), else none (no detection). The template does not set `HELPER_EXPECTED`.
- **Learning:** one count per main pid, learned once. Over `HELPER_BASELINE_SEC` (600; values below 60 clamp to 60, non-numeric falls back to 600) the kit keeps the minimum positive count seen while that pid is locally healthy (heartbeat fresh, `bootOutcome` ready or absent, not frozen). The window starts at the first healthy sample and is not reset when the count changes. It also needs at least 3 healthy samples, so two samples across a sleep gap do not finish it. A higher count does not move the minimum, so a first scan that catches 3 helpers mid-launch or mid-update does not lock that high in; a steady 2 is what is learned. A lower count moves the minimum only after it appears on 2 consecutive healthy ticks, so one blip does not lock 1 in for the life of the pid. The tick that would complete the window does not learn while its count is still below that minimum. A learned baseline of 1 with `HELPER_EXPECTED` unset sets `helperBaselineLow` and, when no other hint is already set, a log-only hint to set `HELPER_EXPECTED=2`. That flag does not change status or relaunch. A count of 0 is never stored. An already-learned baseline is never raised and never lowered. Learning does not happen while a relaunch is in progress (the process is not locally healthy; that tick restarts the window and does not seed the minimum) or while the count is already below a prior expected count (`HELPER_EXPECTED` or an existing baseline), which is the grace period. A second helper that appears only after the baseline was learned does not raise it. The Oct 7 record shows both helpers present from app launch. A late second helper was observed on the live Mac: main up 1d10h57m, NodeService helpers up 1d10h57m and 4h29m, which looks like a respawn mid-life. `HELPER_EXPECTED=2` is the recommended setting for the live-baseline week. `helperNoneSeen` is set when the scan succeeds and the count is 0, so a renamed helper binary does not look like “nothing to learn” with no trace. That flag does not relaunch. Socket counts do not gate a relaunch.
- **Floor:** a `helper_missing` relaunch keeps the old expected count and points it at the new pid (`helperFloorPending`). The same carry happens on a `beacon_request`, `operator_request`, `heartbeat_stale_*`, or `process_down` relaunch when a helper-short interval is open (this tick, or the previous tick when this tick could not scan). A pid change while a missing interval is open, or while that floor is already pending, carries the effective expected count (`HELPER_EXPECTED` when set, otherwise the learned baseline). The floor clears only when the live count meets it. Until then the short count is not learned. That carry set is frozen for the log-only week: no further relaunch reasons, and socket counts do not gate a relaunch. Known limits, not changed this round: a carried floor does not expire on its own; a helper-scan exception is swallowed (the count becomes unknown and the error is not logged); baseline identity is the main pid alone, so a recycled pid can inherit the previous baseline; the ps shim reports bare comm names, matching `ps -o comm=`, and does not exercise a comm value that is a path.
- **Missing clock:** on the same pid, `helperMissingSinceMs` starts the first tick count < expected and keeps running. An external pid change that carries the floor restarts the clock, so the new process gets a fresh `HELPER_MISSING_SEC` of grace. The clock clears when the count recovers. At ≥ `HELPER_MISSING_SEC` (300; values below 1 clamp to 1, non-numeric falls back to 300) → `helper_missing`.
- **Unknown count** (`ps` failed / unreadable, or `HELPER_CHECK=0`) is never treated as missing.
- **Sockets (observe-only):** on every tick that has helper pids, not only snapshot ticks. With `HELPER_SOCKET_CHECK=1` (default), `/usr/sbin/lsof -nP -a -p <helper pids> -iTCP -sTCP:ESTABLISHED -Fpn` (absolute path, not `PATH`); per helper, the count of established connections whose remote port is `HELPER_SOCKET_PORT` (443) → `helperSockets` `{pid: n}`, also logged as `helper_sockets`. macOS `lsof` exits 1 with empty stderr when no pid has a matching socket; that is recorded as 0 for each helper pid. Exit 1 with stderr, or any other non-zero exit, leaves `helperSockets` null. Counts only: no addresses or hostnames. Never triggers a relaunch. The process table is `/bin/ps`, also absolute.

Ship mode: **relaunch** (`HEAL_ON_HELPER_MISSING=1`, policy (a)). `=0` remains log-only. `HELPER_IDLE_REQUIRED=1` opts `helper_missing` into the idle-authorization gate. What `=1` does, and what it refuses to do, is below. This is not a substitute for a product status file: [1.5.0/PRODUCT-STATUS-FILE.md](1.5.0/PRODUCT-STATUS-FILE.md). Every relaunch also passes the restart guard.

### What `HEAL_ON_HELPER_MISSING=1` does

`=1` does not change detection. The same `helper_missing` signal, after the same grace, calls the existing quit + `open -ga "Grok Bot"` path and the readiness gate. It does not bypass cooldown. Guards:

- Count must stay below expected for ≥ `HELPER_MISSING_SEC` (300s, minimum 1). A dip that returns inside that window clears the clock and does not relaunch, snapshot, or observe. The 2026-10-07 gap was ~50 minutes.
- `ps` unreadable, `HELPER_CHECK=0`, or `helperNoneSeen` with no expected count is not “missing,” and the none-seen flag never relaunches by itself.
- Expected count is `HELPER_EXPECTED` when set. Otherwise it is learned once per pid, as the minimum positive count over `HELPER_BASELINE_SEC`, only while locally healthy, and not during the grace period. It never goes up or down after that. A pid change with no open missing interval drops the baseline. A pid change during a missing interval keeps it as a floor and restarts the missing clock.
- Single-flight lock. `COOLDOWN_SEC` (300) applies. If `helper_missing` is both inside that cooldown and still under the floor, the status is `helper_suppressed`, not `cooldown`.
- After a `helper_missing` relaunch, `helperFloorPending` stays set until the live count meets the old expected count. A beacon, operator, heartbeat-stale, or process-down relaunch sets that same floor when a helper-short interval is open. While it is still short the status is `helper_suppressed` (no second relaunch), even after `HELPER_RELAUNCH_WINDOW_SEC` (3600, minimum 1). The lower count is not stored. When the count has met the floor, a new drop can relaunch once that window has also elapsed.
- `.disable` wins. `operator_request` and `beacon_request` keep their existing precedence.
- Only direct children of the main pid, comm prefix `Grok Bot Helper`, argv0 under the app path, subtype `node.mojom.NodeService`. GPU, renderer, `NetworkService`, and another app’s helpers are not counted.

`=1` still misses a silent disconnect that does not drop a NodeService helper (the 2026-10-02 window). A kit installed in the middle of an outage can learn a short count after 600s of local health if `HELPER_EXPECTED` is unset. `cloudConnectObservable` stays `false` either way.

## Restart guard (1.6.0)

Before quit/`open` for Grok Bot, and before `open -g` for Codex, the heal script runs `grok-bot-restart-guard.py` from the kit bin directory. A missing regular file is `restart_guard_missing` and blocks that Grok relaunch (`status=restart_blocked`). A symlink is not executed. The guard prints one token and does not launch processes.

- **Ledger.** `grok-bot-restart-attempts.json`, mode `0600`, written with the new attempt before any quit or open. Shape `{"v":2,"attempts":{"grok":[...],"codex":[...]}}`. A legacy flat list is the grok key and is rewritten on the next allow. Keys match `[A-Za-z0-9_-]{1,32}`. Grok reasons share `grok`. Codex uses `codex`, so one key's cap does not spend the other.
- **Cap.** At most three attempts per key in a rolling 3600s. Backoff after n recent attempts is `min(1800, 300 * 2^(n-1))` seconds. The next attempt is `circuit_open`.
- **Hold.** `grok-bot-restart.hold`, including a symlink, returns `maintenance_hold` before the ledger is read and blocks every key.
- **Fail closed.** Wrong owner, group/world mode bits, a non-regular file, empty or oversized JSON, or any element that is not a finite timestamp `>= 0` and `<= now` (including bool, string, NaN, infinity, negative, and future) is `restart_guard_error`. The file is not rewritten. Old timestamps outside the hour are valid and drop out of the window only.
- **Idle opt-in.** `idle_required` is true only when the reason is `helper_missing` and `HELPER_IDLE_REQUIRED=1`. The lease is `grok-bot-restart-idle.json`, consumed on allow. Other reasons, including the default helper-loss path, do not read it.
- A blocked Grok relaunch does not consume `grok-bot-local-exec-heal.request`. The escalate hint is `Restart suppressed: <result>.`

## Codex keep-alive (1.6.0)

`codex-watch.py` decides. The heal script is the only thing that may run `open -g` with the configured, identity-checked app path, and only after the guard returns `allow` for key `codex`. The kit never quits or kills Codex.

- **Match.** Bundle directory `CODEX_APP_PATH` (default `/Applications/ChatGPT.app`). Info.plist must match `CODEX_BUNDLE_ID` (`com.openai.codex` or `com.openai.chat`). Main executable is exactly `ChatGPT`, or `Codex` for the Codex profile, inside that bundle. The exact path must match the process snapshot. Display name is not used. Helpers (`Codex (Service)`, `Codex (Renderer)`, `codex`, `node`), ChatGPT Classic, a `ChatGPT.localized` path, and a ChatGPT binary under Frameworks do not match.
- **Watch.** `CODEX_WATCH` empty: on if the bundle directory exists, otherwise `app_absent` and no reopen. `0`: `unwatched`, no scan. `1`: watch, and `app_absent` when the directory is missing. Any other value: `watch_invalid`, no reopen. Evaluated after the disable check and before the Grok Bot.app-missing exit, so Codex still runs when Grok Bot.app is absent. The global disable file records Codex `disabled` and does not reopen. A missing `codex-watch.py` is `watch_missing` and does not abort the Grok tick.
- **Policy.** `CODEX_REOPEN_POLICY=crash_only` (default, pinned in the plist template) reopens only when a regular, non-symlink `.ips` or `.crash` file contains the selected primary bundle id (not as a prefix of another id), a crash marker (`bug_type` 309 or `Crashed Thread:`), and the selected main-process name, with explicit event time and mtime newer than the last observed launch (`launchedAtMs`). No prior launch means no reopen (`crash_required`). `any_exit` and unsupported policies are `policy_invalid` in production. Legacy any-exit fixtures require test mode.
- **Blocks.** `codex.pause` (including a symlink), the global disable file, and `grok-bot-restart.hold` (via the guard) block a reopen. A stall of a running main process is not a reopen.
- **Readiness.** Main process up within `CODEX_READINESS_WAIT_SEC` (30). If `CODEX_WAL_FILE` is set and is a regular file, its mtime must be at least the open time minus 1s. A missing WAL file is optional success. A symlink WAL is not ready.
- **State.** `last.json` field `codex`: `watched`, `appPresent`, `policy`, `bundleId`, `status`, `running`, `pid`, `launchedAtMs`, `action`, `readiness`, `lastReopenAtMs`. The crash-report file name is not stored.

Production supports crash-only. The watcher rechecks identity and process state before open and never claims cloud transport recovery from process presence. No private database is used as a default readiness path. Crash reads are bounded to 128 reports, at most 4 MiB each; overflow or denied access provides no proof.

## Diagnostics snapshot (1.5.0)

On every tick whose status is not `ok` or `disabled`, write `GrokBotLocalExecHeal-snap-<YYYYmmddTHHMMSS>-<ms>.json` next to `last.json` (or in `HEAL_SNAPSHOT_DIR`). The snapshot directory is mode `0700` (including when `HEAL_SNAPSHOT_DIR` is set) and each snapshot file is mode `0600`. Rate limit: one snapshot per status + reason class per `HEAL_SNAPSHOT_MIN_SEC` (900). The same class then waits twice as long each time, capped at 4 hours, so a long `observe` does not write every 15 minutes forever. An `ok` tick clears that backoff, so the next outage starts again at 900s. A changed class starts again at 900s. `heartbeat_stale_<seconds>s` is one class (`heartbeat_stale`), so the changing age does not defeat the limit. The stored reason text is unchanged. Pruned to the newest `HEAL_SNAPSHOT_KEEP` (20). When a tick is about to relaunch, a second file `...-before.json` (`phase=before_relaunch`) is written **before** quit/`open`, from the process tree captured at tick start, with the same modes.

Contents: decision fields, helper fields, `processTree` = main pid + direct children as `{pid, ppid, etime, exe, type, subType}`, plus allowlisted `desktopStatus` (`version`, `pid`, `appVersion`, `startedAtMs`, `signedIn`) and `dune` (`pid`, `heartbeatAtMs`, `bootOutcome`, `mainFaultSeen`, numeric `childDeaths`). `exe` is exactly `Grok Bot`, `Grok Bot Helper`, or `Grok Bot Helper` with suffix `(GPU)`, `(Renderer)`, `(Plugin)`, or `(Alerts)`; anything else is `other`. `type` is `utility`, `renderer`, `gpu-process`, `zygote`, or `other`. `subType` is kept only for processes inside the app path and only when it is one of the five service names (`NodeService`, `NetworkService`, `StorageService`, `AudioService`, `VideoCaptureService`); any other subtype is stored as null. The helper count still matches the raw subtype. Top-level `bootOutcome` goes through the same token filter as `dune.bootOutcome` (no spaces, slashes, or `@`). **No argv**, no user-data-dir path, no installId, no token. App logs are not tailed (no documented secret-free predicate). Socket counts are taken on every tick that has helper pids, including these snapshot ticks, and are counts on `HELPER_SOCKET_PORT` only. `last.json` records `lastSnapshot` (file name) plus the helper summary fields.

A heartbeat whose timestamp **keeps moving**, with age still under 180s, is **not** `heartbeat_frozen`. That pattern is S-NEW-D when the cloud link is nevertheless down. See the incident note.

## `last.json` (version 2)

Written every tick that gets the lock.

| Field | Meaning |
|---|---|
| `status` | `ok`, `observe` (log-only `helper_missing` when `HEAL_ON_HELPER_MISSING=0`), `disabled`, `error`, `cooldown`, `healed`, `heal_incomplete`, `heal_failed`, `beacon_suppressed`, `helper_suppressed`, `restart_blocked` (1.6.0 guard refusal) |
| `reason` | Why this tick decided what it decided |
| `action` | `none` or `relaunch` |
| `pid`, `heartbeatAgeSec`, `heartbeatAtMs`, `bootOutcome` | Local signals |
| `readiness` | `local_healthy`, `ready`, `incomplete`, `failed`, `disabled`, `cooldown`, `app_missing`, or the pre-heal class |
| `escalateHint` | Set on incomplete/failed/cooldown, on process-up without a heartbeat file, and on `ok` once `okStreakSinceMs` is at least `OK_HINT_SEC` (default 300) |
| `heartbeatFrozenSinceMs`, `heartbeatUnchangedForSec` | Frozen-timestamp clock |
| `okStreakSinceMs` | Continuous local-healthy streak for the same pid |
| `lastHealAtMs`, `lastHealIso` | Last relaunch attempt |
| `lastBeaconHealAtMs` | Last `beacon_request` relaunch (1.4.0) |
| `cloudConnectObservable` | Always `false` |
| `kitVersion` | `1.6.0` |
| `codex` | 1.6.0 keep-alive object. See Codex keep-alive. Absent only when the watcher did not run |
| `helperCount`, `helperPids` | NodeService helpers under the main pid at tick start (`null` = not scanned / unknown) |
| `helperExpected`, `helperExpectedSource` | Expected count and where it came from (`config` / `learned` / `null`) |
| `helperBaseline`, `helperBaselinePid`, `helperStableCount`, `helperStableSinceMs`, `helperHealthySamples` | Baseline bookkeeping. `helperStableCount` is the running minimum of positive counts in the open window; `helperStableSinceMs` is when that window started; `helperHealthySamples` is how many healthy ticks are in that window (learning needs at least 3). Learned once as that minimum. Never raised or lowered after that. `.disable`, `app_missing`, and a failed scan file keep the previous values |
| `helperBaselineLow` | `true` when the learned baseline is 1 and `HELPER_EXPECTED` is unset. Log and `escalateHint` only (the long-ok hint is left in place). Does not relaunch |
| `helperFloorPending` | Old expected count is a floor until the live count meets it |
| `helperNoneSeen` | Scan succeeded and no NodeService helper is a child of this pid. Does not relaunch. Its hint does not replace the long-ok S-NEW-D hint |
| `helperMissingSinceMs`, `helperMissingForSec` | Missing clock |
| `helperSockets` | `{pid: established count to HELPER_SOCKET_PORT}` on every tick that has helper pids. Exit 1 with empty stderr is 0 per pid. `null` if not scanned, if stderr is non-empty, or if the exit is any other non-zero. Not a heal trigger |
| `helperCheck`, `healOnHelperMissing` | Effective switches |
| `lastHelperHealAtMs` | Last `helper_missing` relaunch |
| `lastSnapshot`, `lastSnapshotAtMs`, `lastSnapshotStatus`, `lastSnapshotReason` | Newest diagnostics snapshot (file name only) |

The long-ok hint tells a person reading the file: local signals look healthy, cloud connect is invisible, restart the app or drop the request file on this Mac.

## Scenario matrix

| ID | In heal loop? | Required behavior |
|---|---|---|
| S1 process down | Yes | Relaunch, then readiness |
| S2 stale heartbeat | Yes | Relaunch |
| S3 boot not ready | Yes | Relaunch |
| S4 healthy | No-op | `ok` |
| S5 disable file | Skip | `disabled` |
| S6 cooldown | Skip | `cooldown` |
| S7 post-relaunch readiness | Yes | No premature `healed` |
| S8 sleep / lid | No | Do not claim healed |
| S9 / S-NEW-D cloud-only disconnect | Beacon / helper | Beacon POST by an agent ([agent loop](1.5.0/AGENT-LOOP.md)); human restart or request file |
| S-NEW-D helper-exit signature (1.5.0) | Yes, by default in 1.6.0 | `helper_missing` relaunches once, then stays `helper_suppressed` while the count is still short. `HEAL_ON_HELPER_MISSING=0` stays `observe` |
| Codex main process absent (1.6.0) | Yes, when the app is installed and watch is on | `crash_only` reopens only with a matching crash report newer than the last observed launch. `any_exit` reopens on absence. Pause, disable, and hold win. A running Codex is never killed |
| S10 intentional quit | Yes, by design | Relaunch unless disabled |
| Frozen timestamp | Yes | `heartbeat_frozen` |
| Operator request | Yes | `operator_request` |

## Agent loop (1.5.0)

The agent runbook in [1.5.0/AGENT-LOOP.md](1.5.0/AGENT-LOOP.md) is not kit behavior. Rule A (beacon POST after `connected=false` for ≥ 3 min) is the loop that failed open on 2026-10-07. Rule B (immediate relaunch when a user message arrives from a machine shown `connected=false`) is a **proposal pending the owner's decision**; it conflicts with the Prove D note that a mid-chat relaunch quits a session a person is using.

## macOS diagnostics gotchas

- The unified log can label Grok Bot processes under **another Electron app's name** (names resolve by binary UUID). Filter `log show` by **`processID`**, not process name.
- In zsh, `log` is a builtin: use **`/usr/bin/log`**.

## CDP session refresh (1.7.0, opt-in)

`modules/cdp-session-refresh/` keeps one `chromium.connectOverCDP` client for the life of the process. It attaches to persistent Chrome on the loopback port from `CHROME_ACTIVE_PORT_FILE` (default `~/Library/Application Support/Google/Chrome/DevToolsActivePort`, first line is the port). If Chrome was started with a custom `--user-data-dir`, set `CHROME_ACTIVE_PORT_FILE` to `DevToolsActivePort` inside that profile. If that file is missing, unreadable, or a symlink, the daemon uses `http://127.0.0.1:9222`. It never launches a browser, never uses Safari, never uses a temporary profile, and never closes Chrome. It closes only tabs it opened.

Config comes from `CDP_CONFIG` and the environment. The shipped example uses `example.com`. Knobs: `STATE_DIR`, `STATE_FILE`, `TRIGGER_FILE` (`refresh.now`), `STATUS_FILE` (`daemon-status.json`), `CHROME_ACTIVE_PORT_FILE`, `TARGET_URL`, `VERIFY_URLS`, `COOKIE_DOMAIN`, `COOKIE_NAMES`, optional `SSO_PROVIDER_SELECTORS` and `ACCOUNT_IDENTIFIER`, `REFRESH_INTERVAL_MIN` (40), `NEAR_EXPIRY_MIN` (15), `MAX_STATE_BYTES` (131072). The user config file is opened with `O_NOFOLLOW` and refused when `(mode & 0o077) !== 0`. `STATE_DIR` must be a directory owned by the current uid, mode `0700`, and not a symlink.

`STATE_DIR` also holds `cdp-session-refresh.disable`, `cdp-session-refresh.hold` (including a symlink), and `cdp-session-refresh-backoff.json`. Disable and hold skip refresh. Failures use the heal-style backoff: 300s, doubling to 1800s, then `circuit_open` after three failures in a rolling hour. Successes do not spend that budget.

The daemon polls `refresh.now` every 5 seconds. A due refresh renames the trigger away and deletes the claimed name. A trigger inside 60 seconds of the last success stays on disk. The same 60 second floor applies to near-expiry. The interval uses `REFRESH_INTERVAL_MIN`. A forced refresh (trigger, interval, or near-expiry) deletes the prior target-domain cookies through CDP `Network.deleteCookies` before navigation and keeps only cookies whose value is not in that prior set. After navigation it polls until every `COOKIE_NAMES` entry has a fresh value, or the wait expires. Every `COOKIE_NAMES` entry must rotate to a new value on that refresh. A name that comes back with its previous value is not fresh, and the refresh fails with `ENOCOOKIE`. An empty or stale set is a failure with backoff and does not replace the state file. `clickFirstVisible` clicks the first visible match and skips hidden duplicates. `ACCOUNT_IDENTIFIER`, when set, must appear in the page text; it is not written to logs or status.

The storage export is `{cookies, origins: []}` and must be at most `MAX_STATE_BYTES`. The writer creates `name.tmp.<pid>.<rand>` with `O_CREAT|O_EXCL|O_NOFOLLOW` and mode `0600` before writing, fsyncs the file, renames, then fsyncs the directory. A symlink destination is refused. `daemon-status.json` uses the same write. Status holds `updatedAt`, `pid`, `result`, `reason`, `lastRefreshAt`, state `sizeBytes` / `isRegularFile` / `mode`, cookie name, domain, and expiry, and HTTP status codes. A consumed trigger adds `trigger.consumedAtMs` and `trigger.outcome` (`success`, `failed`, or `backoff`). Query strings are removed from verify URLs in status and logs. Raw cookie values are not logged and are not written to status. Verify requests go through the Playwright browser context so the session cookie jar is sent. They must return HTTP 200 or the state file is not published. `STATE_FILE`, `TRIGGER_FILE`, and `STATUS_FILE` must resolve inside `STATE_DIR`. The config file must be owned by the current uid.

One instance holds `daemon.lock`, created with `O_CREAT|O_EXCL|O_NOFOLLOW`. A live pid (`process.kill(pid, 0)`) refuses the second start. A dead pid, or an empty or corrupt lock older than a short grace period, is reclaimed by renaming that file to a unique name, checking again that the pid inside it is still dead, and creating the new lock only with `O_CREAT|O_EXCL|O_NOFOLLOW`. The new lock is never published with an overwriting rename. If the moved file still holds a live pid, it is linked back only when the lock path is absent. A fresh empty lock is left alone. A symlink lock is refused. The lock is removed on exit. Startup also refuses to connect when another process already has an established TCP connection to the CDP port. Chrome's own listener is ignored. The other pid is printed once and the process exits 0, so launchd does not restart it. That check is best-effort: a client can connect in the gap after it (TOCTOU).

`chromium.connectOverCDP` has an explicit timeout. The Allow click is off unless `AUTO_ALLOW_DEBUG_DIALOG=1`. When it is on, the probe runs while that connect is still in flight. It fails closed when `AXIsProcessTrusted()` is false, rate-limits click retries to one per 300 seconds, and clicks Allow only when the process is Google Chrome, the window title is empty or `Google Chrome`, and sheet or dialog text contains `remote debugging`. A matching prompt with any other title returns `title_mismatch` and logs a truncated title with URLs removed. It does not click. After a click, a failed connect waits briefly and tries once more. The click goes through System Events. `--check` and `--dry-run` require `CDP_CONFIG` to name an existing file. If it is unset or missing they fail with `no_config` and do not use the example.com defaults. They also validate the state directory, port file, loopback endpoint, lock, that `playwright-core` resolves, and that no foreign established CDP client is connected. A foreign client fails with `peer:<pid>`. They exit without connecting.

LaunchAgent label `com.latch.mac-toolchain.cdp-session-refresh` is installed only by `modules/cdp-session-refresh/install-launchagent.sh`. The job is loaded only when `INSTALL_LOAD=1` and both a mode-`0600` `config.json` and `node_modules/playwright-core` exist. Otherwise nothing is loaded. An existing plist is moved to a timestamped `.bak.<stamp>` after `launchctl bootout` and before it is replaced. An older backup is not overwritten. `ThrottleInterval` is 60. A config or dependency failure exits 0 so `KeepAlive` `SuccessfulExit` false does not restart it. Stdout and stderr are files under `~/Library/Logs/`. `install.sh` does not load it. The module copy is staged and swapped, so a failed copy leaves the previous `src` in place. That previous directory is removed after the swap succeeds.

Stdout and stderr share one empty `error` listener so a closed pipe does not crash the process. Hold and disable rewrite `daemon-status.json` only when the result changes, and they keep the previous `lastRefreshAt` and cookie expiry metadata. A group-readable status or backoff file is replaced with a mode-`0600` file instead of wedging the loop. Stale `.tmp.*` files in the state directory are removed at startup.

## Permissions doctor (1.7.0, read-only)

`modules/permissions-doctor/permissions-doctor.py` reports permission names and probe results. It does not change settings. Full Disk Access is not required.

`sw_vers -productVersion` selects the set. Major version 27 and later: Device Control, Data Access, and Screen & System Audio Recording (these replace legacy Accessibility). Earlier majors: Accessibility and Screen Recording.

Probes:

- `AXIsProcessTrusted` through `osascript` / JavaScript for Automation.
- System Events reachability. System Events is the path for native dialogs. Direct Chrome AppleEvents may report 0 windows.
- `screencapture -x` into a temporary file that is always deleted. On a headless Mac (`/dev/console` owned by root, `loginwindow`, or unavailable) a failed capture is a note that recommends Playwright CDP screenshots. On a headed Mac running macOS 27 or later, that failure is a FAIL because Screen & System Audio Recording is not granted.

Human-readable text is the default. `--json` prints the same report. Full Disk Access is stated once. Playwright CDP is the browser and DOM path. `screencapture -x` is the visual-inspection path, with Playwright CDP screenshots as the fallback. The System Events probe can raise a one-time Automation consent prompt.

## Tests

- `tests/run-tests.sh` — fixture / dry-run. Default. Must not quit a live Grok Bot. Linux run of this draft: `passed=122 failed=0`. Bash 3.2 `bash -n` runs when `BASH32` or `/bin/bash` 3.x is available; otherwise that syntax check prints a notice and the case still passes.
- `python3 -m unittest discover -s . -p 'test_*.py'` — 69 tests on this draft, including the permissions doctor. Run the Python tests with `python3 -m unittest`, not pytest. Fake token files only. `BEACON_WRITER_TOKEN_FILE` is required and has no default path. Doctor tests stub `sw_vers`, `osascript`, and `screencapture`.
- `cd worker-beacon && npm test` — Worker unit tests (15 passed, 0 failed).
- `node --test modules/cdp-session-refresh/test/*.test.js` — CDP daemon tests with mocks. No Chrome and no network.
- `tests/live-process-down.sh` — retired intentional-quit proof; always refuses before app commands. A live crash/reconnection proof requires separate maintenance authorization.

## Out of scope

Second remote watchdog, sleep/network heal, and any claim that a healthy-looking Mac heartbeat (or a full helper count) proves the cloud link is up.
