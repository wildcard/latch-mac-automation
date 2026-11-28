import { chromium } from "playwright-core";
import { assertLoopbackCdpUrl } from "./endpoint.js";

// Attach to the already-running persistent Chrome. Do not launch or close it.
export async function connectPersistentChrome(url) {
  const endpoint = assertLoopbackCdpUrl(url);
  return chromium.connectOverCDP(endpoint);
}
