#!/bin/bash
# Opt-in LaunchAgent for the CDP session-refresh daemon.
# Not used by the heal installer. A default heal install does not load this job.
# Loading requires INSTALL_LOAD=1 plus a mode-0600 config.json and playwright-core.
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
CONFIG_PATH="$DEST/config.json"

LOAD=0
if [[ "${INSTALL_LOAD:-0}" == "1" ]]; then
  LOAD=1
fi
SKIP_LAUNCHD=0
if [[ "${INSTALL_SKIP_LAUNCHD:-0}" == "1" ]]; then
  SKIP_LAUNCHD=1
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

STAGE=""
PREV=""
NEW_PLIST=""
cleanup() {
  if [[ -n "$PREV" && -d "$PREV/src" && ! -e "$DEST/src" ]]; then
    mv "$PREV/src" "$DEST/src" || true
  fi
  if [[ -n "$STAGE" ]]; then
    rm -rf "$STAGE"
  fi
  if [[ -n "$PREV" ]]; then
    rm -rf "$PREV"
  fi
  if [[ -n "$NEW_PLIST" && -f "$NEW_PLIST" ]]; then
    rm -f "$NEW_PLIST"
  fi
}
trap cleanup EXIT

STAGE="$(mktemp -d "${DEST}/.stage.XXXXXX")"
chmod 700 "$STAGE"
cp "$ROOT/package.json" "$ROOT/config.example.json" "$STAGE/"
cp -R "$ROOT/src" "$STAGE/src"
if [[ -e "$DEST/src" || -L "$DEST/src" ]]; then
  PREV="$(mktemp -d "${DEST}/.src-prev.XXXXXX")"
  chmod 700 "$PREV"
  mv "$DEST/src" "$PREV/src"
fi
mv "$STAGE/src" "$DEST/src"
if [[ -n "$PREV" ]]; then
  rm -rf "$PREV"
  PREV=""
fi
mv "$STAGE/package.json" "$DEST/package.json"
mv "$STAGE/config.example.json" "$DEST/config.example.json"
rm -rf "$STAGE"
STAGE=""
chmod 600 "$DEST/package.json" "$DEST/config.example.json"

if [[ "${INSTALL_WITH_NPM:-0}" == "1" ]]; then
  npm install --omit=dev --ignore-scripts --prefix "$DEST"
fi

PYTHON="${PYTHON:-python3}"
NEW_PLIST="$(mktemp "${LAUNCH_DIR}/${LABEL}.plist.new.XXXXXX")"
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
throttle = data.get("ThrottleInterval")
if not isinstance(throttle, int) or throttle < 60:
    sys.exit(1)
with open(target, "wb") as handle:
    plistlib.dump(data, handle)
PY

# Timestamped backups never replace an older .bak or .bak.<stamp> file.
backup_plist() {
  local stamp dest n
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  dest="${PLIST_DST}.bak.${stamp}"
  n=0
  while [[ -e "$dest" ]]; do
    n=$((n + 1))
    dest="${PLIST_DST}.bak.${stamp}.${n}"
  done
  mv "$PLIST_DST" "$dest"
  printf '%s\n' "$dest"
}

install_plist() {
  BACKUP_PATH=""
  if [[ -e "$PLIST_DST" ]]; then
    BACKUP_PATH="$(backup_plist)"
  fi
  mv "$NEW_PLIST" "$PLIST_DST"
  NEW_PLIST=""
  chmod 600 "$PLIST_DST"
}

if [[ "$LOAD" != "1" ]]; then
  if [[ -e "$PLIST_DST" ]]; then
    mv "$NEW_PLIST" "${PLIST_DST}.pending"
    NEW_PLIST=""
    chmod 600 "${PLIST_DST}.pending"
    echo "Existing plist left in place. Set INSTALL_LOAD=1 to bootout, back it up, and replace it."
  else
    install_plist
  fi
  echo "Copied the CDP session-refresh module. The job was not loaded."
  echo "Next: copy config.example.json to config.json, set that file to mode 0600, then run: npm install --omit=dev --ignore-scripts"
  echo "Load only after both exist: INSTALL_LOAD=1 $0"
  exit 0
fi

config_ready() {
  "$PYTHON" - "$CONFIG_PATH" <<'PY'
import os, stat, sys
path = sys.argv[1]
try:
    st = os.lstat(path)
except OSError:
    sys.exit(2)
if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
    sys.exit(2)
if stat.S_IMODE(st.st_mode) != 0o600 or st.st_uid != os.getuid():
    sys.exit(3)
PY
}

if ! config_ready; then
  echo "Refusing to load ${LABEL}: config.json must exist, be mode 0600, and be owned by this user." >&2
  exit 1
fi
if ! (cd "$DEST" && CDP_CONFIG="$CONFIG_PATH" "$NODE_BIN" --input-type=module -e 'import { loadConfig } from "./src/config.js"; loadConfig(process.env);'); then
  echo "Refusing to load ${LABEL}: config.json is not valid." >&2
  exit 1
fi
if [[ ! -f "$DEST/node_modules/playwright-core/package.json" ]]; then
  echo "Refusing to load ${LABEL}: node_modules/playwright-core is not installed." >&2
  exit 1
fi

PORT="$(cd "$DEST" && CDP_CONFIG="$CONFIG_PATH" "$NODE_BIN" --input-type=module -e '
import { loadConfig } from "./src/config.js";
import { resolveCdpUrl } from "./src/endpoint.js";
const url = resolveCdpUrl(loadConfig(process.env).chromeActivePortFile);
process.stdout.write(String(new URL(url).port));
')"
if ! "$NODE_BIN" "$DEST/src/peers.js" --port "$PORT"; then
  echo "Refusing to load ${LABEL}." >&2
  exit 1
fi

if [[ "$SKIP_LAUNCHD" != "1" && "$(uname -s)" != "Darwin" ]]; then
  echo "This opt-in installer loads the job on macOS only." >&2
  exit 1
fi

UID_NUM="$(id -u)"
DOMAIN="gui/${UID_NUM}"
BACKUP_PATH=""
if [[ "$SKIP_LAUNCHD" != "1" ]]; then
  launchctl bootout "${DOMAIN}/${LABEL}" 2>/dev/null || true
fi
install_plist
if [[ "$SKIP_LAUNCHD" == "1" ]]; then
  echo "Wrote ${LABEL} without loading it."
  exit 0
fi
if ! launchctl bootstrap "$DOMAIN" "$PLIST_DST"; then
  if [[ -n "$BACKUP_PATH" ]]; then
    echo "launchctl bootstrap failed. The previous plist is ${BACKUP_PATH}" >&2
  else
    echo "launchctl bootstrap failed." >&2
  fi
  exit 1
fi
echo "Loaded ${LABEL}."
