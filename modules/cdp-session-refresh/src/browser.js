import { createRequire } from "node:module";
import { CONNECT_TIMEOUT_MS } from "./constants.js";
import { assertLoopbackCdpUrl } from "./endpoint.js";

const require = createRequire(import.meta.url);

export function loadChromium() {
  let playwright;
  try {
    playwright = require("playwright-core");
  } catch {
    throw Object.assign(new Error("playwright-core is not installed"), { code: "EDEPEND" });
  }
  if (!playwright || !playwright.chromium || typeof playwright.chromium.connectOverCDP !== "function") {
    throw Object.assign(new Error("playwright-core is not installed"), { code: "EDEPEND" });
  }
  return playwright.chromium;
}

// Attach to the already-running persistent Chrome. Do not launch or close it.
export async function connectPersistentChrome(url, options = {}) {
  const endpoint = assertLoopbackCdpUrl(url);
  const chromium = options.chromium || loadChromium();
  const timeout = options.timeout ?? options.timeoutMs ?? CONNECT_TIMEOUT_MS;
  return chromium.connectOverCDP(endpoint, { timeout });
}
