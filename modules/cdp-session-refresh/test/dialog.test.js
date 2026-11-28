import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { decideDialogAction, dialogMatchesAllowPrompt, scrubWindowTitle } from "../src/dialog.js";
import { runDialogRecovery } from "../src/dialog-runner.js";
import { DIALOG_RETRY_MS } from "../src/constants.js";

const match = {
  processName: "Google Chrome",
  windowTitle: "",
  staticTexts: ["Google Chrome wants to allow remote debugging"],
  buttons: ["Don't Allow", "Allow"],
};

test("dialog matcher accepts an empty title or the Google Chrome title", () => {
  assert.equal(dialogMatchesAllowPrompt(match), true);
  assert.equal(dialogMatchesAllowPrompt({ ...match, windowTitle: "Google Chrome" }), true);
  assert.equal(dialogMatchesAllowPrompt({ ...match, staticTexts: ["Remote Debugging connection"] }), true);
});

test("dialog matcher rejects other processes, titles, text, and buttons", () => {
  assert.equal(dialogMatchesAllowPrompt({ ...match, processName: "Safari" }), false);
  assert.equal(dialogMatchesAllowPrompt({ ...match, windowTitle: "Save" }), false);
  assert.equal(dialogMatchesAllowPrompt({ ...match, staticTexts: ["Save password"] }), false);
  assert.equal(dialogMatchesAllowPrompt({ ...match, buttons: ["Don't Allow"] }), false);
});

test("a remote-debugging prompt with the wrong title is a title mismatch", () => {
  const titled = { ...match, windowTitle: "https://example.com/path secret window" };
  assert.equal(dialogMatchesAllowPrompt(titled), false);
  const decision = decideDialogAction({
    axTrusted: true,
    ui: titled,
    nowMs: 10_000,
    lastAttemptAtMs: null,
    minIntervalMs: 300,
  });
  assert.equal(decision.click, false);
  assert.equal(decision.reason, "title_mismatch");
  assert.equal(decision.title, "[url] secret window");
  assert.equal(decision.title.includes("https://"), false);
  assert.equal(decision.title.includes("example.com"), false);
  assert.equal(scrubWindowTitle("x".repeat(120)).length, 80);
  const probe = fs.readFileSync(new URL("../src/dialog.js", import.meta.url), "utf8");
  const probeScript = probe.slice(probe.indexOf("ALLOW_PROBE_SCRIPT"), probe.indexOf("ALLOW_CLICK_SCRIPT"));
  assert.match(probeScript, /title !== "" && title !== "Google Chrome"/);
});

test("dialog action fails closed without trust and rate-limits retries", () => {
  assert.deepEqual(decideDialogAction({ axTrusted: false, ui: match, nowMs: 10_000, lastAttemptAtMs: null, minIntervalMs: 300 }), {
    click: false,
    reason: "ax_untrusted",
  });
  assert.equal(decideDialogAction({
    axTrusted: true,
    ui: match,
    nowMs: 10_000,
    lastAttemptAtMs: 9_800,
    minIntervalMs: 300,
  }).reason, "rate_limited");
  const allowed = decideDialogAction({
    axTrusted: true,
    ui: match,
    nowMs: 10_000,
    lastAttemptAtMs: 9_000,
    minIntervalMs: 300,
  });
  assert.equal(allowed.click, true);
  assert.equal(allowed.button, "Allow");
  assert.equal(DIALOG_RETRY_MS, 300000);
});

test("recovery does not click when trust is missing or the retry is too soon", async () => {
  let calls = 0;
  const execFileImpl = () => { calls += 1; };
  const untrusted = await runDialogRecovery({
    probe: { axTrusted: false },
    execFileImpl,
    nowMs: 5_000,
  });
  assert.equal(untrusted.reason, "ax_untrusted");
  const limited = await runDialogRecovery({
    probe: {
      axTrusted: true,
      processName: "Google Chrome",
      windowTitle: "Google Chrome",
      remoteDebugging: true,
      buttons: ["Allow"],
    },
    execFileImpl,
    nowMs: 5_000,
    lastAttemptAtMs: 4_900,
    minIntervalMs: 300,
  });
  assert.equal(limited.reason, "rate_limited");
  assert.equal(calls, 0);
});

test("recovery clicks only through the guarded script", async () => {
  const scripts = [];
  const decision = await runDialogRecovery({
    probe: {
      axTrusted: true,
      processName: "Google Chrome",
      windowTitle: "",
      remoteDebugging: true,
      buttons: ["Allow"],
    },
    nowMs: 50_000,
    lastAttemptAtMs: 0,
    minIntervalMs: 300,
    execFileImpl(cmd, args, options, callback) {
      scripts.push(args[args.length - 1]);
      callback(null, "clicked\n");
    },
  });
  assert.equal(decision.click, true);
  assert.equal(scripts.length, 1);
  assert.match(scripts[0], /CLICK/);
  assert.match(scripts[0], /AXIsProcessTrusted/);
  assert.match(scripts[0], /Google Chrome/);
  assert.match(scripts[0], /remote debugging/);
  assert.match(scripts[0], /Allow/);
  const probe = fs.readFileSync(new URL("../src/dialog.js", import.meta.url), "utf8");
  assert.match(probe, /PROBE/);
});
