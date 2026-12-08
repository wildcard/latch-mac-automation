import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_MAX_STATE_BYTES = 131072;
export const DEFAULT_REFRESH_INTERVAL_MIN = 40;
export const DEFAULT_NEAR_EXPIRY_MIN = 15;
export const DEFAULT_SSO_BUTTON_SELECTORS = [
  'button:has-text("Continue with Google")',
  'a:has-text("Continue with Google")',
  'button:has-text("Google")',
  'a:has-text("Google")',
];

const TOP_KEYS = new Set([
  "STATE_DIR",
  "TRIGGER_FILE",
  "STATUS_FILE",
  "WORK_EMAIL",
  "CHROME_PROFILE_DIR",
  "KEYCHAIN_SERVICE",
  "KEYCHAIN_ACCOUNT",
  "TAB_GROUP_TITLE",
  "LEGACY_LOCK_FILE",
  "SSO_PROVIDER_HOST_SUFFIXES",
  "SSO_BUTTON_SELECTORS",
  "REFRESH_INTERVAL_MIN",
  "NEAR_EXPIRY_MIN",
  "MAX_STATE_BYTES",
  "TARGETS",
]);
const TARGET_KEYS = new Set([
  "NAME",
  "SIGN_IN_URL",
  "COOKIE_HOST_SUFFIX",
  "EXCLUDE_HOST_SUFFIXES",
  "COOKIE_NAMES",
  "SAVE_SCOPE",
  "OUTPUT_PATH",
  "VERIFY_URLS",
  "STRIP_COOKIE_HEADER",
]);

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const PROFILE_RE = /^(Default|Profile [0-9]{1,3})$/;
const LABEL_RE = /^[A-Za-z0-9._-]{1,64}$/;

// Errors name the offending key only, never the value, so a config with a secret in it cannot leak through a log.
function bad(key, why = "invalid") {
  return Object.assign(new Error(`invalid config: ${key} ${why}`), { code: "ECONFIG" });
}

export function expandHome(value, home = os.homedir()) {
  if (typeof value !== "string" || value === "") throw bad("path");
  if (value === "~") return home;
  if (value.startsWith("~/")) return path.join(home, value.slice(2));
  if (value.startsWith("~")) throw bad("path", "uses ~user");
  return value;
}

export function isInside(dir, file) {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

// A host is in scope when it equals the suffix or is a subdomain of it, and is not under an excluded suffix.
export function hostInScope(host, suffix, excludes = []) {
  const h = String(host || "").toLowerCase().replace(/^\./, "");
  if (!h) return false;
  const under = (s) => h === s || h.endsWith(`.${s}`);
  return under(suffix) && !excludes.some(under);
}

export function readPrivateJson(file, { maxBytes = 65536, uid = typeof process.getuid === "function" ? process.getuid() : null } = {}) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch (err) {
    if (err.code === "ELOOP") throw Object.assign(new Error("config is a symlink"), { code: "ECONFIG" });
    if (err.code === "ENOENT") throw Object.assign(new Error("config file not found"), { code: "ECONFIG" });
    throw err;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw Object.assign(new Error("config is not a regular file"), { code: "ECONFIG" });
    if (uid != null && st.uid !== uid) throw Object.assign(new Error("config owned by another user"), { code: "ECONFIG" });
    if ((st.mode & 0o077) !== 0) throw Object.assign(new Error("config is group or world accessible (chmod 600)"), { code: "ECONFIG" });
    if (st.size > maxBytes) throw Object.assign(new Error("config too large"), { code: "ECONFIG" });
    try {
      return JSON.parse(fs.readFileSync(fd, "utf8"));
    } catch {
      throw Object.assign(new Error("config is not valid JSON"), { code: "ECONFIG" });
    }
  } finally {
    fs.closeSync(fd);
  }
}

function strArray(value, key, { allowEmpty = true } = {}) {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0) || value.some((v) => typeof v !== "string" || v === "")) throw bad(key);
  return [...value];
}

function suffixArray(value, key) {
  return strArray(value, key).map((s) => {
    const x = s.toLowerCase();
    if (!HOST_RE.test(x)) throw bad(key);
    return x;
  });
}

function httpsUrl(value, key) {
  let u;
  try { u = new URL(value); } catch { throw bad(key); }
  if (u.protocol !== "https:" || u.username || u.password) throw bad(key, "must be an https URL without credentials");
  return u;
}

export function normalizeConfig(raw, { home = os.homedir() } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad("config");
  for (const k of Object.keys(raw)) if (!TOP_KEYS.has(k)) throw bad(k, "is not a known key");

  const stateDir = expandHome(raw.STATE_DIR, home);
  if (!path.isAbsolute(stateDir)) throw bad("STATE_DIR", "must be absolute");
  if (typeof raw.WORK_EMAIL !== "string" || !EMAIL_RE.test(raw.WORK_EMAIL)) throw bad("WORK_EMAIL");
  if (typeof raw.CHROME_PROFILE_DIR !== "string" || !PROFILE_RE.test(raw.CHROME_PROFILE_DIR)) throw bad("CHROME_PROFILE_DIR", "must be Default or Profile N");
  if (typeof raw.KEYCHAIN_SERVICE !== "string" || !LABEL_RE.test(raw.KEYCHAIN_SERVICE)) throw bad("KEYCHAIN_SERVICE");
  const keychainAccount = raw.KEYCHAIN_ACCOUNT ?? "latch";
  if (typeof keychainAccount !== "string" || !LABEL_RE.test(keychainAccount)) throw bad("KEYCHAIN_ACCOUNT");
  const tabGroup = raw.TAB_GROUP_TITLE ?? "Latch";
  if (typeof tabGroup !== "string" || !LABEL_RE.test(tabGroup)) throw bad("TAB_GROUP_TITLE");

  const num = (key, dflt, min, max) => {
    const v = raw[key] ?? dflt;
    if (!Number.isFinite(v) || v < min || v > max) throw bad(key);
    return v;
  };

  const targetsRaw = raw.TARGETS;
  if (!Array.isArray(targetsRaw) || targetsRaw.length === 0 || targetsRaw.length > 8) throw bad("TARGETS");
  const names = new Set();
  const targets = targetsRaw.map((t, i) => {
    const k = `TARGETS[${i}]`;
    if (!t || typeof t !== "object" || Array.isArray(t)) throw bad(k);
    for (const key of Object.keys(t)) if (!TARGET_KEYS.has(key)) throw bad(`${k}.${key}`, "is not a known key");
    if (typeof t.NAME !== "string" || !LABEL_RE.test(t.NAME) || names.has(t.NAME)) throw bad(`${k}.NAME`);
    names.add(t.NAME);
    const suffix = String(t.COOKIE_HOST_SUFFIX || "").toLowerCase();
    if (!HOST_RE.test(suffix)) throw bad(`${k}.COOKIE_HOST_SUFFIX`);
    const excludes = suffixArray(t.EXCLUDE_HOST_SUFFIXES ?? [], `${k}.EXCLUDE_HOST_SUFFIXES`);
    const cookieNames = strArray(t.COOKIE_NAMES, `${k}.COOKIE_NAMES`, { allowEmpty: false });
    const scope = t.SAVE_SCOPE ?? "named";
    if (scope !== "named" && scope !== "host") throw bad(`${k}.SAVE_SCOPE`, 'must be "named" or "host"');
    const signIn = httpsUrl(t.SIGN_IN_URL, `${k}.SIGN_IN_URL`);
    // Cookies are only ever sent to hosts inside the cookie scope: refuse a sign-in or verify URL anywhere else.
    if (!hostInScope(signIn.hostname, suffix, excludes)) throw bad(`${k}.SIGN_IN_URL`, "host is outside COOKIE_HOST_SUFFIX");
    const verify = strArray(t.VERIFY_URLS ?? [], `${k}.VERIFY_URLS`).map((v) => {
      const u = httpsUrl(v, `${k}.VERIFY_URLS`);
      if (!hostInScope(u.hostname, suffix, excludes)) throw bad(`${k}.VERIFY_URLS`, "host is outside COOKIE_HOST_SUFFIX");
      return u.toString();
    });
    if (typeof t.OUTPUT_PATH !== "string" || t.OUTPUT_PATH === "") throw bad(`${k}.OUTPUT_PATH`);
    const expandedOut = t.OUTPUT_PATH.startsWith("~") ? expandHome(t.OUTPUT_PATH, home) : t.OUTPUT_PATH;
    const outPath = path.isAbsolute(expandedOut) ? expandedOut : path.join(stateDir, expandedOut);
    if (!isInside(stateDir, outPath)) throw bad(`${k}.OUTPUT_PATH`, "must be inside STATE_DIR");
    const strip = t.STRIP_COOKIE_HEADER ?? true;
    if (typeof strip !== "boolean") throw bad(`${k}.STRIP_COOKIE_HEADER`);
    return Object.freeze({
      stripCookieHeader: strip,
      name: t.NAME,
      signInUrl: signIn.toString(),
      cookieHostSuffix: suffix,
      excludeHostSuffixes: Object.freeze(excludes),
      cookieNames: Object.freeze(cookieNames),
      saveScope: scope,
      outputPath: outPath,
      verifyUrls: Object.freeze(verify),
    });
  });
  if (new Set(targets.map((t) => t.outputPath)).size !== targets.length) throw bad("TARGETS", "OUTPUT_PATH values must be distinct");

  const sso = Object.freeze(suffixArray(raw.SSO_PROVIDER_HOST_SUFFIXES ?? [], "SSO_PROVIDER_HOST_SUFFIXES"));
  const selectors = raw.SSO_BUTTON_SELECTORS ? strArray(raw.SSO_BUTTON_SELECTORS, "SSO_BUTTON_SELECTORS") : DEFAULT_SSO_BUTTON_SELECTORS;

  const resolveIn = (key, dflt) => {
    const v = raw[key] ?? dflt;
    const p = path.isAbsolute(v) ? v : path.join(stateDir, v);
    if (!isInside(stateDir, p)) throw bad(key, "must be inside STATE_DIR");
    return p;
  };

  return Object.freeze({
    stateDir,
    triggerFile: resolveIn("TRIGGER_FILE", "refresh.now"),
    statusFile: resolveIn("STATUS_FILE", "status.json"),
    lockFile: path.join(stateDir, "chrome-extension-bridge.lock"),
    legacyLockFile: raw.LEGACY_LOCK_FILE ? expandHome(raw.LEGACY_LOCK_FILE, home) : "",
    workEmail: raw.WORK_EMAIL,
    chromeProfileDir: raw.CHROME_PROFILE_DIR,
    keychainService: raw.KEYCHAIN_SERVICE,
    keychainAccount,
    tabGroupTitle: tabGroup,
    ssoProviderHostSuffixes: sso,
    ssoButtonSelectors: Object.freeze(selectors),
    refreshIntervalMin: num("REFRESH_INTERVAL_MIN", DEFAULT_REFRESH_INTERVAL_MIN, 5, 24 * 60),
    nearExpiryMin: num("NEAR_EXPIRY_MIN", DEFAULT_NEAR_EXPIRY_MIN, 1, 24 * 60),
    maxStateBytes: num("MAX_STATE_BYTES", DEFAULT_MAX_STATE_BYTES, 1024, DEFAULT_MAX_STATE_BYTES),
    targets: Object.freeze(targets),
  });
}

export function loadConfig(file, options) {
  return normalizeConfig(readPrivateJson(file), options);
}
