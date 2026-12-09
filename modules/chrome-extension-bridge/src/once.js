import fs from "node:fs";
import path from "node:path";
import { makeProfileGuard } from "./account.js";
import { connectExtension } from "./connect.js";
import { acquireLock } from "./lock.js";
import { refreshTarget } from "./refresh.js";

// One-shot dry run. Writes each target's state to <outputDir>/dry-run-<target>.json (never to the configured OUTPUT_PATH or
// status file), prints a summary without cookie values, then deletes the files unless `keep` is set.
export async function runOnce(config, { outputDir, targetName = "", allowClick = true, keep = false }, log) {
  if (!outputDir || !path.isAbsolute(outputDir)) throw Object.assign(new Error("--once needs an absolute --output-dir"), { code: "EUSAGE" });
  const dir = path.resolve(outputDir);
  const real = new Set([...config.targets.map((t) => t.outputPath), config.statusFile, config.triggerFile].map((p) => path.resolve(p)));
  const targets = config.targets.filter((t) => !targetName || t.name === targetName);
  if (targets.length === 0) throw Object.assign(new Error("no matching target"), { code: "EUSAGE" });
  for (const t of targets) {
    if (real.has(path.join(dir, `dry-run-${t.name}.json`))) throw Object.assign(new Error("output dir would overwrite a live file"), { code: "EUSAGE" });
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = acquireLock(path.join(dir, "dry-run.lock"));
  if (!lock.ok) throw new Error(`dry run already active (${lock.reason})`);
  let browser = null;
  const results = [];
  try {
    browser = await connectExtension(config, { log, timeout: 120000 });
    const context = browser.contexts()[0];
    if (!context) throw new Error("no browser context");
    const ensureProfile = makeProfileGuard({ getContext: () => context, email: config.workEmail, log, onMismatch: (e) => { throw e; } });
    await ensureProfile();
    for (const target of targets) {
      const outputPath = path.join(dir, `dry-run-${target.name}.json`);
      const started = Date.now();
      let r;
      try {
        r = await refreshTarget({ context, config, target, log, ensureProfile, outputPath, allowClick, control: true });
      } catch (err) {
        r = { ok: false, error: err?.code || err?.message || "error" };
      }
      const summary = {
        target: target.name,
        ok: r.ok,
        error: r.ok ? undefined : r.error,
        seconds: Math.round((Date.now() - started) / 100) / 10,
        cookies: r.ok ? r.meta.cookies : undefined,
        file: r.ok ? { sizeBytes: r.meta.file.sizeBytes, mode: r.meta.file.mode } : undefined,
        verifyWithCookies: r.ok ? r.meta.statuses : undefined,
        verifyWithoutCookies: r.ok ? r.meta.controlStatuses : undefined,
      };
      results.push(summary);
      console.log("DRY_RUN_RESULT " + JSON.stringify(summary));
    }
  } finally {
    try { await browser?.close(); } catch {}
    if (!keep) for (const t of targets) { try { fs.unlinkSync(path.join(dir, `dry-run-${t.name}.json`)); } catch {} }
    lock.release();
  }
  results.ok = results.every((r) => r.ok);
  return results;
}
