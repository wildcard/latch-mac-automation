# Rename plan for 1.7.0

The GitHub repository name is `latch-mac-automation`. The previous name redirects. This document does not retag history, cut a release, or move heal-core files.

## Chosen name

`latch-mac-automation`

The 1.7.0 proposal named the repository `latch-mac-toolchain`. That proposal is superseded.

The repository is the Mac-side toolkit a Mac automation assistant uses for Mac automation and for computer-use connectivity continuity.

Not chosen:

- `latch-mac-local-exec` — keeps the historical local-exec name and does not say the repository covers automation beyond the heal core.

## What 1.7.0 already changes in docs

README and SPEC titles describe the toolchain. Heal-core behavior stays on the 1.6.0 contract. `VERSION` and `KIT_VERSION` stay `1.6.0` because the heal script writes `kitVersion` into `last.json` on every tick. `TOOLCHAIN_VERSION` is `1.7.0`.

## Files that stay where they are

1.7.0 does not move the heal core. These paths stay valid in git and on an installed Mac:

| Piece | Current path |
|---|---|
| Watchdog | `grok-bot-local-exec-heal.sh` |
| Restart guard | `grok-bot-restart-guard.py` |
| Codex watch | `codex-watch.py` |
| Heal installer | `install.sh` |
| Heal LaunchAgent template | `com.latch.grok-bot-local-exec-heal.plist.tmpl` |
| Installed watchdog | `~/Library/Application Support/Latch/bin/grok-bot-local-exec-heal.sh` |
| Installed guard | `~/Library/Application Support/Latch/bin/grok-bot-restart-guard.py` |
| Installed Codex watch | `~/Library/Application Support/Latch/bin/codex-watch.py` |
| Heal label | `com.latch.grok-bot-local-exec-heal` |
| Heal plist | `~/Library/LaunchAgents/com.latch.grok-bot-local-exec-heal.plist` |
| Status file | `~/Library/Logs/GrokBotLocalExecHeal-last.json` |
| Heal log | `~/Library/Logs/GrokBotLocalExecHeal.log` |

A later change may move the heal sources under `modules/heal/` and leave compatibility symlinks at the old git paths. Installed copies keep the paths in the table until that migration, and those installed paths stay as symlinks to the new filenames afterward. Existing installs must keep working if they never take the migration.

New opt-in pieces, already in this draft, are separate from that move:

| Piece | Path |
|---|---|
| CDP session refresh | `modules/cdp-session-refresh/` |
| CDP LaunchAgent label | `com.latch.mac-toolchain.cdp-session-refresh` |
| CDP installer | `modules/cdp-session-refresh/install-launchagent.sh` |
| Permissions doctor | `modules/permissions-doctor/permissions-doctor.py` |

The CDP label may be loaded at the same time as the heal label. It is not a second heal agent.

## LaunchAgent label migration

`com.latch.grok-bot-local-exec-heal` keeps working. A future `com.latch.mac-toolchain.heal` is installed only by an explicit, reversible migration. Never load both heal labels.

Future migration, not part of 1.7.0:

1. Confirm the old label is the only loaded heal job.
2. `launchctl bootout` `gui/$UID/com.latch.grok-bot-local-exec-heal`. Move `~/Library/LaunchAgents/com.latch.grok-bot-local-exec-heal.plist` to `~/Library/Application Support/Latch/launchagent-backup/` and set the backup mode to `0600`. Run `launchctl disable gui/$UID/com.latch.grok-bot-local-exec-heal`. Leaving the plist in `~/Library/LaunchAgents` would load both heal labels at the next login.
3. Copy the old plist's `EnvironmentVariables` onto the new plist. Carry the policy keys (`RECOVERY_MODE`, `HEAL_ON_HELPER_MISSING`, `CODEX_REOPEN_POLICY`, and the other template keys) and the beacon settings (`BEACON_URL`, `BEACON_MACHINE_ID`, `BEACON_POLL_TOKEN_FILE`, and the other `BEACON_*` keys). Copy the keys. Never print the values.
4. Leave `~/Library/Application Support/Latch/grok-bot-restart.hold` where it is. Do not delete it. Leave quit markers where the heal script already reads them: `quitRequestedAtMs` on the app session files under the Grok support directory. Do not rewrite those files or the status file.
5. Confirm `launchctl print` for the old label fails because the job is not loaded.
6. Install the new plist for `com.latch.mac-toolchain.heal` and `launchctl bootstrap` it.
7. Confirm exactly one heal job is loaded.

Rollback:

1. `launchctl bootout` `com.latch.mac-toolchain.heal` and move its plist out of `~/Library/LaunchAgents`.
2. Move the backup plist back to `~/Library/LaunchAgents/com.latch.grok-bot-local-exec-heal.plist`.
3. `launchctl enable gui/$UID/com.latch.grok-bot-local-exec-heal`, then `launchctl bootstrap` the restored plist.
4. Confirm the new label is not loaded and the old label is. The hold file and the quit markers were not moved.

Stop if either bootout or bootstrap fails. Do not bootstrap the second label to "finish" a failed step.

The status file stays readable at `~/Library/Logs/GrokBotLocalExecHeal-last.json`. If a later layout moves the file, leave a symlink at that path. Readers of the old path keep working. Disable, request, and hold files stay on their current paths unless the same migration leaves symlinks behind.

## GitHub rename

Done. The repository name is `latch-mac-automation`.

- The repository page is served at the new name.
- The old web URL, `git clone`, and `git fetch` / `git pull` follow a redirect to the new name.
- Open pull requests stay with the repository.
- The redirect is removed if a new repository is created with the old name. Do not create a placeholder at the old name.
- Badges, mirrors, and clones outside this repository need their remote URLs updated. The redirect covers them until that happens, and it is not a substitute for updating those remotes.

This rename does not retag history or publish a new release.

## Ordered steps

1. Land the 1.7.0 draft: opt-in modules, toolchain docs, and this plan. Heal files stay where they are. Done.
2. Pick the repository name. Done. The name is `latch-mac-automation`. The proposal `latch-mac-toolchain` is superseded.
3. If the chosen name differs, a follow-up docs change updates the README and SPEC titles. Behavior stays the same.
4. Rename the GitHub repository. Done. No tag and no release were required for that rename.
5. Confirm the old URL redirects and that clone and fetch of the old URL still resolve to the new name. Done.
6. Update clones, bookmarks, and remotes that live outside this repository.
7. In a later change, move heal sources if desired and leave compatibility symlinks at the old git paths and the old installed paths.
8. Run the label migration above only in that later change, and only while a single heal job is loaded.
9. Keep `~/Library/Logs/GrokBotLocalExecHeal-last.json` as the status path, using a symlink if the real file moves.
10. Roll back with the bootout / bootstrap sequence above if the new heal label is not accepted. The CDP session-refresh job, if loaded, is a different label and is not part of the heal rollback.
