import fs from "node:fs";
import { loadChromium } from "./browser.js";
import { loadConfig } from "./config.js";
import { assertLoopbackCdpUrl, resolveCdpUrl } from "./endpoint.js";
import { inspectPidLock } from "./lock.js";
import { listForeignCdpClients } from "./peers.js";
import { assertStateDir } from "./state-dir.js";

function configMissing(configPath) {
  if (typeof configPath !== "string" || configPath.trim() === "") return true;
  try {
    fs.lstatSync(configPath);
    return false;
  } catch (err) {
    return err.code === "ENOENT";
  }
}

// Validate local files and the loopback endpoint. Do not connect to Chrome.
// A pass requires a real CDP_CONFIG file. Missing config does not use defaults.
export function runDryRun(env = process.env, options = {}) {
  if (configMissing(env && env.CDP_CONFIG)) {
    return { ok: false, errors: ["no_config"], endpoint: null };
  }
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
  if (endpoint) {
    try {
      const port = Number(new URL(endpoint).port);
      const list = options.listForeignCdpClients || listForeignCdpClients;
      const query = { port, selfPid: options.selfPid ?? process.pid };
      if (env.LSOF_BIN) query.lsofBin = env.LSOF_BIN;
      const clients = list(query);
      for (const client of clients) errors.push(`peer:${client.pid}`);
    } catch (err) {
      errors.push(err.code || "EPEER");
    }
  }
  const resolvePlaywright = options.loadChromium || loadChromium;
  try {
    resolvePlaywright();
  } catch (err) {
    errors.push(err.code || "EDEPEND");
  }
  return { ok: errors.length === 0, errors, endpoint };
}
