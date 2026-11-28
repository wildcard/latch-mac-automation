import {
  CONNECT_TIMEOUT_MS,
  DIALOG_POLL_MS,
  POST_ALLOW_SETTLE_MS,
} from "./constants.js";
import { clickAllowDialog, inspectDialog } from "./dialog-runner.js";

function delay(ms, gate) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    const finish = () => {
      clearTimeout(timer);
      resolve(true);
    };
    gate.done = finish;
  });
}

async function attemptConnect(options, lastAttemptAtMs) {
  const timeoutMs = options.timeoutMs ?? CONNECT_TIMEOUT_MS;
  const pollMs = options.pollMs ?? DIALOG_POLL_MS;
  const now = () => (typeof options.nowMs === "function" ? options.nowMs() : Date.now());
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const gate = { done: null };
  let settled = false;
  let clicked = false;
  let attemptAt = lastAttemptAtMs;

  let connected;
  try {
    connected = options.connect(options.endpoint, { timeout: timeoutMs });
  } catch (error) {
    connected = Promise.reject(error);
  }
  const pending = Promise.resolve(connected).then(
    (browser) => ({ ok: true, browser }),
    (error) => ({ ok: false, error }),
  );
  const raced = Promise.race([
    pending,
    delay(timeoutMs, gate).then(() => ({ ok: false, timeout: true })),
  ]);

  const poll = (async () => {
    if (options.autoAllow !== true) return;
    while (!settled) {
      const stamp = now();
      let decision;
      if (options.recover) {
        decision = await options.recover({ nowMs: stamp, lastAttemptAtMs: attemptAt });
      } else {
        decision = await inspectDialog({
          nowMs: stamp,
          lastAttemptAtMs: attemptAt,
          execFileImpl: options.execFileImpl,
          minIntervalMs: options.minIntervalMs,
        });
        if (!settled && decision.click) {
          decision = await clickAllowDialog({ execFileImpl: options.execFileImpl });
        }
      }
      if (decision && decision.reason === "title_mismatch" && typeof options.log === "function") {
        options.log("dialog_title_mismatch", { title: decision.title || "" });
      }
      if (decision && (decision.attempted || decision.click)) {
        attemptAt = stamp;
        if (typeof options.rememberAttempt === "function") options.rememberAttempt(stamp);
      }
      if (decision && decision.click) clicked = true;
      if (settled) return;
      await sleep(pollMs);
    }
  })();

  let result;
  try {
    result = await raced;
  } finally {
    settled = true;
    if (gate.done) gate.done();
  }
  await Promise.race([poll, sleep(0)]);
  if (result.ok) return { browser: result.browser, clicked, lastAttemptAtMs: attemptAt };
  return { browser: null, clicked, lastAttemptAtMs: attemptAt, error: result.error || null };
}

// Probe and click while connectOverCDP is still pending. One later connect is
// allowed only after a click, and only after a short settle.
export async function connectWithDialog(options) {
  const settleMs = options.settleMs ?? POST_ALLOW_SETTLE_MS;
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let lastAttemptAtMs = options.lastAttemptAtMs ?? null;
  const first = await attemptConnect(options, lastAttemptAtMs);
  lastAttemptAtMs = first.lastAttemptAtMs;
  if (first.browser) return { browser: first.browser, lastAttemptAtMs };
  if (first.clicked) {
    await sleep(settleMs);
    const second = await attemptConnect({ ...options, autoAllow: options.autoAllow === true }, lastAttemptAtMs);
    if (second.browser) return { browser: second.browser, lastAttemptAtMs: second.lastAttemptAtMs };
  }
  const error = first.error;
  const code = error && error.code ? error.code : "ECONNECT";
  throw Object.assign(new Error("cdp connect failed"), { code });
}
