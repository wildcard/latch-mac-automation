import { chromium } from "playwright-core";
import { readToken } from "./token.js";

// Connects through the Playwright Extension. Playwright starts the Chrome binary with --profile-directory=<dir> and the
// extension's connect page; with a valid token the page does not ask the user. No remote-debugging port is involved.
// The token travels to Chrome as a query parameter, so it is briefly visible in the local process list.
export async function connectExtension(config, { log, timeout = 120000 } = {}) {
  const token = readToken({ service: config.keychainService, account: config.keychainAccount });
  log?.addSecret?.(token);
  return await chromium.connectOverCDP(`extension://chrome/${encodeURIComponent(config.chromeProfileDir)}`, {
    timeout,
    headers: {
      "x-playwright-extension-token": token,
      "x-playwright-extension-background": "true",
      "x-playwright-extension-tab-group-title": config.tabGroupTitle,
      "x-playwright-extension-client-name": "Latch",
      // Without this the client's blank tab stays behind in a grey group after every disconnect.
      "x-playwright-extension-close-tabs-on-disconnect": "true",
    },
  });
}
