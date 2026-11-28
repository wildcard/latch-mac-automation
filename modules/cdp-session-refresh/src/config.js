import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_MAX_STATE_BYTES,
  DEFAULT_NEAR_EXPIRY_MIN,
  DEFAULT_REFRESH_INTERVAL_MIN,
  POLL_MS,
} from "./constants.js";

const FILE_KEYS = new Set([
  "STATE_DIR",
  "STATE_FILE",
  "TRIGGER_FILE",
  "STATUS_FILE",
  "CHROME_ACTIVE_PORT_FILE",
  "TARGET_URL",
  "VERIFY_URLS",
  "COOKIE_DOMAIN",
  "COOKIE_NAMES",
  "SSO_PROVIDER_SELECTORS",
  "ACCOUNT_IDENTIFIER",
  "REFRESH_INTERVAL_MIN",
  "NEAR_EXPIRY_MIN",
  "MAX_STATE_BYTES",
  "AUTO_ALLOW_DEBUG_DIALOG",
]);

function invalid() {
  return Object.assign(new Error("invalid config"), { code: "EINVAL" });
}

export function isInsideDir(dir, filePath) {
  const root = path.resolve(dir);
  const target = path.resolve(filePath);
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

export function readPrivateJson(filePath, maxBytes = 65536, options = {}) {
  let fd;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch (err) {
    if (err.code === "ENOENT") return { missing: true, value: null };
    if (err.code === "ELOOP") {
      throw Object.assign(new Error("symlink refused"), { code: "ELOOP" });
    }
    throw err;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw Object.assign(new Error("not a regular file"), { code: "EINVAL" });
    if (options.uid != null && st.uid !== options.uid) {
      throw Object.assign(new Error("config owner refused"), { code: "EPERM" });
    }
    if ((st.mode & 0o077) !== 0) {
      throw Object.assign(new Error("group or world accessible"), { code: "EPERM" });
    }
    if (st.size > maxBytes) throw Object.assign(new Error("file too large"), { code: "EFBIG" });
    const text = fs.readFileSync(fd, "utf8");
    if (text.trim() === "") return { missing: false, value: null };
    try {
      return { missing: false, value: JSON.parse(text) };
    } catch {
      throw Object.assign(new Error("invalid json"), { code: "EINVAL" });
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function readRepairableJson(filePath, maxBytes = 131072) {
  let fd;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch (err) {
    if (err.code === "ENOENT") return { missing: true, value: null, parsed: false, loose: false };
    if (err.code === "ELOOP") throw Object.assign(new Error("symlink refused"), { code: "ELOOP" });
    throw err;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw Object.assign(new Error("not a regular file"), { code: "EINVAL" });
    const uid = typeof process.getuid === "function" ? process.getuid() : st.uid;
    const loose = (st.mode & 0o077) !== 0 || st.uid !== uid;
    if (st.size > maxBytes) return { missing: false, value: null, parsed: false, loose: true };
    const text = fs.readFileSync(fd, "utf8");
    if (text.trim() === "") return { missing: false, value: null, parsed: false, loose };
    try {
      return { missing: false, value: JSON.parse(text), parsed: true, loose };
    } catch {
      return { missing: false, value: null, parsed: false, loose: true };
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function readConfigFile(filePath, options = {}) {
  const uid = Object.prototype.hasOwnProperty.call(options, "uid")
    ? options.uid
    : (typeof process.getuid === "function" ? process.getuid() : null);
  const loaded = readPrivateJson(filePath, 65536, { uid });
  if (loaded.missing) throw Object.assign(new Error("invalid config"), { code: "ENOENT" });
  const data = loaded.value;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw invalid();
  const out = {};
  for (const key of Object.keys(data)) {
    if (!FILE_KEYS.has(key)) throw invalid();
    out[key] = data[key];
  }
  return out;
}

function expandHome(value, home) {
  if (typeof value !== "string") throw invalid();
  if (value === "~") return home;
  if (value.startsWith("~/")) return path.join(home, value.slice(2));
  if (value.startsWith("~")) throw invalid();
  return value;
}

function httpsUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw invalid();
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw invalid();
  return parsed.toString();
}

function cookieDomain(value) {
  if (typeof value !== "string") throw invalid();
  const domain = value.trim().replace(/^\./, "").toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(domain) || domain.includes("..") || domain.startsWith("-") || domain.endsWith(".")) {
    throw invalid();
  }
  return domain;
}

function stringItem(value, max) {
  if (typeof value !== "string") throw invalid();
  const text = value.trim();
  if (text.length < 1 || text.length > max || /[\r\n]/.test(text)) throw invalid();
  return text;
}

function stringList(value, maxItems, maxItem) {
  let items;
  if (Array.isArray(value)) items = value;
  else if (typeof value === "string") items = value.trim() === "" ? [] : value.split(",").map((part) => part.trim()).filter(Boolean);
  else throw invalid();
  if (items.length > maxItems) throw invalid();
  return items.map((item) => stringItem(item, maxItem));
}

function cookieNames(value) {
  const names = stringList(value, 32, 128);
  for (const name of names) {
    if (/[\s;,]/.test(name)) throw invalid();
  }
  return names;
}

function flagValue(value) {
  if (value == null || value === "") return false;
  if (value === true || value === 1 || value === "1") return true;
  if (value === false || value === 0 || value === "0") return false;
  throw invalid();
}

function integerValue(value, fallback, min, max) {
  if (value == null || value === "") return fallback;
  const number = typeof value === "number" ? value : (/^\d+$/.test(String(value)) ? Number(value) : NaN);
  if (!Number.isInteger(number) || number < min || number > max) throw invalid();
  return number;
}

function pick(file, env, key) {
  if (env[key] != null && env[key] !== "") return env[key];
  if (file[key] != null && file[key] !== "") return file[key];
  return undefined;
}

export function loadConfig(env = process.env, options = {}) {
  const home = options.home || os.homedir();
  const file = env.CDP_CONFIG ? readConfigFile(env.CDP_CONFIG) : {};
  const stateDir = expandHome(pick(file, env, "STATE_DIR") || path.join(home, "Library/Application Support/Latch/cdp-session-refresh/state"), home);
  if (!path.isAbsolute(stateDir)) throw invalid();
  const paths = {
    stateDir,
    stateFile: expandHome(pick(file, env, "STATE_FILE") || path.join(stateDir, "storage-state.json"), home),
    triggerFile: expandHome(pick(file, env, "TRIGGER_FILE") || path.join(stateDir, "refresh.now"), home),
    statusFile: expandHome(pick(file, env, "STATUS_FILE") || path.join(stateDir, "daemon-status.json"), home),
    lockFile: path.join(stateDir, "daemon.lock"),
    disableFile: path.join(stateDir, "cdp-session-refresh.disable"),
    holdFile: path.join(stateDir, "cdp-session-refresh.hold"),
    backoffFile: path.join(stateDir, "cdp-session-refresh-backoff.json"),
  };
  for (const filePath of Object.values(paths)) {
    if (!path.isAbsolute(filePath)) throw invalid();
  }
  for (const key of ["stateFile", "triggerFile", "statusFile"]) {
    if (!isInsideDir(stateDir, paths[key])) throw invalid();
  }
  const accountRaw = pick(file, env, "ACCOUNT_IDENTIFIER");
  let accountIdentifier = "";
  if (accountRaw != null && String(accountRaw).trim() !== "") {
    accountIdentifier = stringItem(String(accountRaw), 200);
  }
  return {
    stateDir,
    paths,
    targetUrl: httpsUrl(pick(file, env, "TARGET_URL") || "https://example.com/"),
    verifyUrls: stringList(pick(file, env, "VERIFY_URLS") || "https://example.com/health", 8, 2048).map(httpsUrl),
    cookieDomain: cookieDomain(pick(file, env, "COOKIE_DOMAIN") || "example.com"),
    cookieNames: cookieNames(pick(file, env, "COOKIE_NAMES") || "session"),
    ssoProviderSelectors: stringList(pick(file, env, "SSO_PROVIDER_SELECTORS") || "", 8, 200),
    accountIdentifier,
    refreshIntervalMin: integerValue(pick(file, env, "REFRESH_INTERVAL_MIN"), DEFAULT_REFRESH_INTERVAL_MIN, 1, 1440),
    nearExpiryMin: integerValue(pick(file, env, "NEAR_EXPIRY_MIN"), DEFAULT_NEAR_EXPIRY_MIN, 1, 1440),
    maxStateBytes: integerValue(pick(file, env, "MAX_STATE_BYTES"), DEFAULT_MAX_STATE_BYTES, 1024, 1048576),
    chromeActivePortFile: expandHome(
      pick(file, env, "CHROME_ACTIVE_PORT_FILE") || path.join(home, "Library/Application Support/Google/Chrome/DevToolsActivePort"),
      home,
    ),
    pollMs: POLL_MS,
    autoAllowDebugDialog: flagValue(pick(file, env, "AUTO_ALLOW_DEBUG_DIALOG")),
  };
}
