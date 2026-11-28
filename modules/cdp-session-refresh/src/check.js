import fs from "node:fs";
import { loadChromium } from "./browser.js";
import { loadConfig } from "./config.js";
import { assertLoopbackCdpUrl, resolveCdpUrl } from "./endpoint.js";
import { inspectPidLock } from "./lock.js";
import { assertStateDir } from "./state-dir.js";

// Validate local files and the loopback endpoint. Do not connect to Chrome.
export function runDryRun(env = process.env, options = {}) {
  const errors = [];
  let config;
  try {
    config = loadConfig(env, options);
  } catch (err) {
    return { ok: false, errors: [err.code || "EINVAL"], endpoint: null };
  }
  try {
    assertStateDir(config.stateDir, options.uid);
  } catch (err) {
    errors.push(err.reason || "state_dir");
  }
  let endpoint = null;
  try {
    const st = fs.lstatSync(config.chromeActivePortFile);
    if (st.isSymbolicLink()) errors.push("port_symlink");
    else endpoint = resolveCdpUrl(config.chromeActivePortFile);
  } catch (err) {
    if (err.code === "ENOENT") endpoint = resolveCdpUrl(config.chromeActivePortFile);
    else errors.push("port_unreadable");
  }
  if (endpoint) {
    try {
      endpoint = assertLoopbackCdpUrl(endpoint);
    } catch {
      errors.push("endpoint");
      endpoint = null;
    }
  }
  const lock = inspectPidLock(config.paths.lockFile);
  if (!lock.ok) errors.push(lock.reason);
  const resolvePlaywright = options.loadChromium || loadChromium;
  try {
    resolvePlaywright();
  } catch (err) {
    errors.push(err.code || "EDEPEND");
  }
  return { ok: errors.length === 0, errors, endpoint };
}
