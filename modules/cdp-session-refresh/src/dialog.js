import { DIALOG_RETRY_MS } from "./constants.js";

export const ALLOW_PROBE_SCRIPT = `
// PROBE read-only. Does not click.
ObjC.import("ApplicationServices");
function run() {
  if (!$.AXIsProcessTrusted()) return JSON.stringify({ axTrusted: false });
  var found = { axTrusted: true, processName: "Google Chrome", windowTitle: "", remoteDebugging: false, titleMismatch: false, buttons: [] };
  var mismatchTitle = "";
  try {
    var se = Application("System Events");
    var chrome = se.processes.byName("Google Chrome");
    var windows = chrome.windows();
    for (var i = 0; i < windows.length; i++) {
      var win = windows[i];
      var title = "";
      try { title = String(win.title()); } catch (e0) { title = ""; }
      var texts = [];
      function take(list) {
        for (var j = 0; j < list.length; j++) {
          try { texts.push(String(list[j].value())); } catch (e1) {}
        }
      }
      try { take(win.staticTexts()); } catch (e2) {}
      try {
        var sheets = win.sheets();
        for (var s = 0; s < sheets.length; s++) take(sheets[s].staticTexts());
      } catch (e3) {}
      if (texts.join("\\n").toLowerCase().indexOf("remote debugging") === -1) continue;
      if (title !== "" && title !== "Google Chrome") {
        if (!mismatchTitle) mismatchTitle = title;
        continue;
      }
      var buttons = [];
      try {
        var sheetButtons = [];
        try {
          var sheets2 = win.sheets();
          for (var s2 = 0; s2 < sheets2.length; s2++) {
            var sb = sheets2[s2].buttons();
            for (var b = 0; b < sb.length; b++) sheetButtons.push(String(sb[b].name()));
          }
        } catch (e4) {}
        var wb = win.buttons();
        for (var c = 0; c < wb.length; c++) buttons.push(String(wb[c].name()));
        buttons = buttons.concat(sheetButtons);
      } catch (e5) {}
      found.windowTitle = title;
      found.remoteDebugging = true;
      found.titleMismatch = false;
      found.buttons = buttons;
      return JSON.stringify(found);
    }
    if (mismatchTitle) {
      found.windowTitle = mismatchTitle;
      found.remoteDebugging = true;
      found.titleMismatch = true;
      return JSON.stringify(found);
    }
  } catch (e6) {}
  return JSON.stringify(found);
}
`;

export const ALLOW_CLICK_SCRIPT = `
// CLICK only after the same checks. Fail closed when trust is absent.
ObjC.import("ApplicationServices");
function run() {
  if (!$.AXIsProcessTrusted()) return "untrusted";
  var se = Application("System Events");
  var chrome = se.processes.byName("Google Chrome");
  var windows = chrome.windows();
  for (var i = 0; i < windows.length; i++) {
    var win = windows[i];
    var title = "";
    try { title = String(win.title()); } catch (e0) { title = ""; }
    if (title !== "" && title !== "Google Chrome") continue;
    var texts = [];
    function take(list) {
      for (var j = 0; j < list.length; j++) {
        try { texts.push(String(list[j].value())); } catch (e1) {}
      }
    }
    try { take(win.staticTexts()); } catch (e2) {}
    var sheets = [];
    try { sheets = win.sheets(); } catch (e3) { sheets = []; }
    for (var s = 0; s < sheets.length; s++) {
      try { take(sheets[s].staticTexts()); } catch (e4) {}
    }
    if (texts.join("\\n").toLowerCase().indexOf("remote debugging") === -1) continue;
    try { win.buttons.byName("Allow").click(); return "clicked"; } catch (e5) {}
    for (var s2 = 0; s2 < sheets.length; s2++) {
      try { sheets[s2].buttons.byName("Allow").click(); return "clicked"; } catch (e6) {}
    }
  }
  return "no_match";
}
`;

export function scrubWindowTitle(title) {
  const clean = String(title || "")
    .replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/g, "[url]")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > 80 ? clean.slice(0, 80) : clean;
}

export function classifyDialog(ui) {
  if (!ui || ui.processName !== "Google Chrome") return { match: false, reason: "no_match" };
  const texts = Array.isArray(ui.staticTexts) ? ui.staticTexts : [];
  const remote = texts.join("\n").toLowerCase().includes("remote debugging");
  const title = ui.windowTitle == null ? "" : String(ui.windowTitle);
  const titleOk = title === "" || title === "Google Chrome";
  if (remote && !titleOk) {
    return { match: false, reason: "title_mismatch", title: scrubWindowTitle(title) };
  }
  const buttons = Array.isArray(ui.buttons) ? ui.buttons : [];
  if (!remote || !buttons.includes("Allow")) return { match: false, reason: "no_match" };
  return { match: true, reason: "allow" };
}

export function dialogMatchesAllowPrompt(ui) {
  return classifyDialog(ui).match === true;
}

export function decideDialogAction({ axTrusted, ui, nowMs, lastAttemptAtMs, minIntervalMs = DIALOG_RETRY_MS }) {
  if (axTrusted !== true) return { click: false, reason: "ax_untrusted" };
  const classified = classifyDialog(ui);
  if (!classified.match) {
    if (classified.reason === "title_mismatch") {
      return { click: false, reason: "title_mismatch", title: classified.title };
    }
    return { click: false, reason: "no_match" };
  }
  if (typeof lastAttemptAtMs === "number" && Number.isFinite(lastAttemptAtMs) && nowMs - lastAttemptAtMs < minIntervalMs) {
    return { click: false, reason: "rate_limited" };
  }
  return { click: true, reason: "allow", button: "Allow" };
}

export function uiFromProbe(probe) {
  if (!probe || probe.axTrusted !== true) return { axTrusted: false, ui: null };
  return {
    axTrusted: true,
    ui: {
      processName: probe.processName,
      windowTitle: probe.windowTitle == null ? "" : String(probe.windowTitle),
      staticTexts: probe.remoteDebugging ? ["remote debugging"] : [],
      buttons: Array.isArray(probe.buttons) ? probe.buttons.map((button) => String(button)) : [],
    },
  };
}
