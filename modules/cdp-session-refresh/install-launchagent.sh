#!/bin/bash
# Opt-in LaunchAgent for the CDP session-refresh daemon.
# Not used by the heal installer. A default heal install does not load this job.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="${HOME:?}"
LABEL="com.latch.mac-toolchain.cdp-session-refresh"
DEST="$HOME_DIR/Library/Application Support/Latch/cdp-session-refresh"
STATE="$DEST/state"
LAUNCH_DIR="$HOME_DIR/Library/LaunchAgents"
LOG_DIR="$HOME_DIR/Library/Logs"
PLIST_TMPL="$ROOT/com.latch.mac-toolchain.cdp-session-refresh.plist.tmpl"
PLIST_DST="$LAUNCH_DIR/${LABEL}.plist"

SKIP_LAUNCHD=0
if [[ "${INSTALL_SKIP_LAUNCHD:-0}" == "1" ]]; then
  SKIP_LAUNCHD=1
fi

if [[ "$(uname -s)" != "Darwin" && "$SKIP_LAUNCHD" != "1" ]]; then
  echo "This opt-in installer is macOS-only." >&2
  exit 1
fi

NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [[ -z "$NODE_BIN" || "$NODE_BIN" != /* || ! -x "$NODE_BIN" ]]; then
  echo "Set NODE_BIN to an absolute node executable." >&2
  exit 1
fi

if [[ ! -f "$PLIST_TMPL" || ! -f "$ROOT/src/daemon.js" ]]; then
  echo "CDP session-refresh module is incomplete." >&2
  exit 1
fi

umask 077
mkdir -p -m 700 "$DEST" "$STATE" "$LAUNCH_DIR" "$LOG_DIR"
cp "$ROOT/package.json" "$ROOT/config.example.json" "$DEST/"
rm -rf "$DEST/src"
cp -R "$ROOT/src" "$DEST/src"

PYTHON="${PYTHON:-python3}"
NEW_PLIST="$(mktemp "${LAUNCH_DIR}/${LABEL}.plist.new.XXXXXX")"
cleanup() {
  if [[ -n "${NEW_PLIST}" ]]; then
    rm -f "$NEW_PLIST"
  fi
  return 0
}
trap cleanup EXIT

"$PYTHON" - "$PLIST_TMPL" "$NEW_PLIST" "$HOME_DIR" "$NODE_BIN" <<'PY'
import plistlib, sys
source, target, home, node = sys.argv[1:]
def render(value):
    if isinstance(value, str):
        return value.replace("__HOME__", home).replace("__NODE__", node)
    if isinstance(value, list):
        return [render(item) for item in value]
    if isinstance(value, dict):
        return {key: render(item) for key, item in value.items()}
    return value
with open(source, "rb") as handle:
    data = render(plistlib.load(handle))
if data.get("Label") != "com.latch.mac-toolchain.cdp-session-refresh":
    sys.exit(1)
with open(target, "wb") as handle:
    plistlib.dump(data, handle)
PY

mv "$NEW_PLIST" "$PLIST_DST"
NEW_PLIST=""
chmod 600 "$PLIST_DST" "$DEST/package.json" "$DEST/config.example.json"

if [[ "$SKIP_LAUNCHD" == "1" ]]; then
  echo "Wrote ${LABEL} without loading it."
  exit 0
fi

UID_NUM="$(id -u)"
DOMAIN="gui/${UID_NUM}"
launchctl bootout "${DOMAIN}/${LABEL}" 2>/dev/null || true
if ! launchctl bootstrap "$DOMAIN" "$PLIST_DST"; then
  echo "launchctl bootstrap failed. Recovery: launchctl bootstrap ${DOMAIN} ${PLIST_DST}" >&2
  exit 1
fi
echo "Loaded ${LABEL}. Copy config.example.json to config.json and set mode 0600 before relying on it."
if [[ "${INSTALL_WITH_NPM:-0}" == "1" ]]; then
  npm install --omit=dev --ignore-scripts --prefix "$DEST"
else
  echo "Install Node dependencies from the installed module directory: npm install --omit=dev --ignore-scripts"
fi
