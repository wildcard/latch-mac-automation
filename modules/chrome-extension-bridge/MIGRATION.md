# Migrating from a CDP daemon to the extension bridge

Use this when a daemon already refreshes a session through `chrome://inspect` remote debugging (for example [`../cdp-session-refresh`](../cdp-session-refresh) or a local variant) and you want to stop the per-connection prompt. Placeholders: `$STATE` is your `STATE_DIR`, `$CFG` your private config file, `$NODE` your Node binary, `$OLD_LOCK` the old daemon's lock file.

Only the connect, guard and `--once` dry-run steps have been run against a live Chrome. The cutover itself has not.

**Read before cutting over.** The old daemon refreshes early by deleting the session cookie. This bridge cannot. For a site that will not issue a new cookie while the old one is valid, cutover replaces refresh-before-expiry with refresh-after-expiry, so consumers see a short window of expired cookies each cycle. Test with `--once --no-click` first.

## 0. Before you touch the old daemon
1. Complete [Setup](README.md#setup) steps 1 to 7. Step 6 (`--check`) and step 7 (smoke test) do not stop the old daemon.
2. The smoke test must print exactly `profile=<dir>`, `email=<WORK_EMAIL>`, `matches_work_email=true`. If not, stop.
3. Set `LEGACY_LOCK_FILE` to `$OLD_LOCK` in `$CFG` so the new daemon refuses to run beside the old one.

## 1. Cut over
1. Stop the old daemon. If a LaunchAgent restarts it (`KeepAlive`), unload that job first.
2. Start the new one: `cd modules/chrome-extension-bridge && nohup $NODE src/daemon.js --config $CFG >> $STATE/daemon.log 2>&1 &`
3. Trigger a refresh: create `$STATE/refresh.now`. Expected log lines in order: `CONNECTING_EXTENSION`, `CONNECTED`, `PROFILE_GUARD_OK`, `REFRESH_OK` for every target.
4. Check each output file is mode `-rw-------` and at most 131072 bytes, and that `$STATE/status.json` has a new `updatedAt`.
5. Only after every target reports `REFRESH_OK`: in the profile open `chrome://inspect/#remote-debugging`, turn remote debugging off, and confirm nothing listens on the debugging port.
6. Keep the old daemon's files for at least a week.

Failure messages:

| Message | Meaning |
|---|---|
| `TOKEN_MISSING` (exit 3) | No Keychain item. Redo Setup step 3. No retry loop |
| `PROFILE_GUARD_ABORT` (exit 2) | The profile holds another Google account. Nothing was exported |
| `PROFILE_GUARD_FAIL_CLOSED` | The account page could not be read. Nothing exported. Retried with backoff |
| `SESSION_ERR ... did not connect within` | Extension not installed in that profile, wrong token, or Chrome not running |
| `LOCK_EXIT legacy_daemon_running` | The old daemon is still alive |
| `REFRESH_FAILED_NO_COOKIES` | No cookie in `COOKIE_NAMES` came back with a new value. See the cookie-clearing limit in the README |

## 2. Roll back
1. Stop the new daemon (`kill $(cat $STATE/chrome-extension-bridge.lock)`).
2. Turn remote debugging back on in `chrome://inspect/#remote-debugging` if you turned it off. Chrome may ask once on the next connection.
3. Start the old daemon the way you did before and confirm it refreshes.
4. Optionally remove the extension from the profile and `security delete-generic-password -s latch-pw-ext-token -a latch`.

The output files have the same `{cookies, origins: []}` shape in both daemons. Point each target's `OUTPUT_PATH` at the file your consumers already read, so nothing needs migrating either way. The new daemon writes its own `status.json`, whose format differs from the old one.
