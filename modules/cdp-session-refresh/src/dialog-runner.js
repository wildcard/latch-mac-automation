import { execFile as defaultExecFile } from "node:child_process";
import { DIALOG_RETRY_MS } from "./constants.js";
import { ALLOW_CLICK_SCRIPT, ALLOW_PROBE_SCRIPT, decideDialogAction, uiFromProbe } from "./dialog.js";

function execText(execFileImpl, script) {
  return new Promise((resolve) => {
    execFileImpl("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { timeout: 15000 }, (err, stdout) => {
      if (err) {
        resolve({ ok: false, text: "" });
        return;
      }
      resolve({ ok: true, text: String(stdout || "").trim() });
    });
  });
}

async function loadProbe(options, execFileImpl) {
  if (options.probe) return options.probe;
  const ran = await execText(execFileImpl, ALLOW_PROBE_SCRIPT);
  if (!ran.ok || !ran.text) return null;
  try {
    return JSON.parse(ran.text);
  } catch {
    return null;
  }
}

export async function inspectDialog(options = {}) {
  const execFileImpl = options.execFileImpl || defaultExecFile;
  const minIntervalMs = options.minIntervalMs ?? DIALOG_RETRY_MS;
  const nowMs = options.nowMs ?? Date.now();
  const probe = await loadProbe(options, execFileImpl);
  if (!probe) return { click: false, reason: "ax_untrusted", attempted: false };
  const shaped = uiFromProbe(probe);
  const decision = decideDialogAction({
    axTrusted: shaped.axTrusted,
    ui: shaped.ui,
    nowMs,
    lastAttemptAtMs: options.lastAttemptAtMs,
    minIntervalMs,
  });
  return { ...decision, attempted: false };
}

export async function clickAllowDialog(options = {}) {
  const execFileImpl = options.execFileImpl || defaultExecFile;
  const clicked = await execText(execFileImpl, ALLOW_CLICK_SCRIPT);
  const text = clicked.ok ? clicked.text : "click_failed";
  return {
    click: text === "clicked",
    reason: text === "clicked" ? "allow" : (text || "click_failed"),
    attempted: true,
    button: "Allow",
  };
}

export async function runDialogRecovery(options = {}) {
  const decision = await inspectDialog(options);
  if (!decision.click) return decision;
  return clickAllowDialog(options);
}
