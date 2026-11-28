# Publish to GitHub

The published repository is `latch-mac-automation`. The previous name redirects. These steps are the original publish procedure with that name.

- GitHub account: personal login **`wildcard`** (`gh api user` on the box where this was packed).
- Repo name: **`latch-mac-automation`**
- Visibility: **public**
- License: MIT (`LICENSE`)

## Preflight

```bash
cd /workspace/latch-mac-automation
test ! -f com.latch.grok-bot-local-exec-heal.plist
./tests/run-tests.sh
gh auth status
```

`gh auth status` must show the `wildcard` account. Stop if it shows a different login. The machine-specific plist (a home-directory path) is not in this tree. Install uses `com.latch.grok-bot-local-exec-heal.plist.tmpl` (`__HOME__` placeholder).

## Create and push

```bash
cd /workspace/latch-mac-automation
git init
git add -A
git status
git commit -m "mac-local-exec-self-heal 1.3.0"
gh repo create latch-mac-automation --public --source=. --remote=origin --description "LaunchAgent that relaunches the Grok Bot Mac app when local readiness signals go stale. Does not see cloud connect state."
git push -u origin HEAD
```

Resulting URL: `https://github.com/wildcard/latch-mac-automation`

`gh repo create` does not push. `git push` is the step that publishes objects. If the name is taken, stop. Do not pass `--private`. Do not force-push.

```bash
gh repo view wildcard/latch-mac-automation --json name,visibility,url
```
