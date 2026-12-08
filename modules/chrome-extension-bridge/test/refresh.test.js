import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeConfig } from "../src/config.js";
import { refreshTarget } from "../src/refresh.js";

const example = JSON.parse(fs.readFileSync(new URL("../config.example.json", import.meta.url), "utf8"));
const mk = (extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ceb-r-"));
  const raw = JSON.parse(JSON.stringify(example));
  raw.STATE_DIR = dir;
  raw.TARGETS[0].VERIFY_URLS = [];
  Object.assign(raw.TARGETS[0], extra);
  const config = normalizeConfig(raw, { home: dir });
  return { dir, config, target: config.targets[0] };
};
const future = Math.floor(Date.now() / 1000) + 4 * 3600;
const c = (name, value, domain, extra = {}) => ({ name, value, domain, path: "/", expires: future, httpOnly: true, secure: true, sameSite: "Lax", ...extra });

function fakeContext(cookieSequence) {
  let i = 0;
  const closed = [];
  const routes = [];
  return {
    closed,
    routes,
    cookies: async () => cookieSequence[Math.min(i++, cookieSequence.length - 1)],
    newCDPSession: async () => { throw new Error("Target.attachToTarget refused"); },
    newPage: async () => ({
      route: async (matcher, handler) => { routes.push({ matcher, handler }); },
      goto: async () => {},
      url: () => "https://preview.example.com/",
      waitForTimeout: async () => {},
      close: async () => { closed.push(true); },
    }),
  };
}
const quiet = () => {};

test("fresh cookie (new value) in scope is exported; excluded-host cookies are not", async () => {
  const { target, config } = mk({ SAVE_SCOPE: "host" });
  const ctx = fakeContext([
    [c("session", "old", ".example.com")],
    [c("session", "old", ".example.com"), c("session", "NEW", ".example.com"), c("other", "o", "a.example.com"), c("session", "live", "x.live.example.com"), c("session", "evil", "evil.net")],
  ]);
  let guarded = 0;
  const r = await refreshTarget({ context: ctx, config, target, log: quiet, ensureProfile: async () => { guarded++; } });
  assert.ok(r.ok);
  assert.equal(guarded, 1);
  const saved = JSON.parse(fs.readFileSync(target.outputPath, "utf8"));
  assert.deepEqual(saved.origins, []);
  assert.deepEqual(saved.cookies.map((x) => x.domain).sort(), [".example.com", ".example.com", "a.example.com"]);
  assert.ok(!JSON.stringify(r.meta).includes("NEW"), "meta must not contain cookie values");
  assert.equal(fs.statSync(target.outputPath).mode & 0o777, 0o600);
  assert.equal(ctx.closed.length, 1);
});

test("SAVE_SCOPE named exports only the named cookies", async () => {
  const { target, config } = mk();
  const ctx = fakeContext([[], [c("session", "NEW", ".example.com"), c("other", "o", ".example.com")]]);
  const r = await refreshTarget({ context: ctx, config, target, log: quiet, ensureProfile: async () => {} });
  assert.ok(r.ok);
  assert.deepEqual(JSON.parse(fs.readFileSync(target.outputPath, "utf8")).cookies.map((x) => x.name), ["session"]);
});

test("profile guard failure blocks the write", async () => {
  const { target, config } = mk();
  const ctx = fakeContext([[], [c("session", "NEW", ".example.com")]]);
  await assert.rejects(refreshTarget({ context: ctx, config, target, log: quiet, ensureProfile: async () => { throw Object.assign(new Error("guard"), { code: "MISMATCH" }); } }), /guard/);
  assert.ok(!fs.existsSync(target.outputPath));
});

test("log lines never contain cookie values", async () => {
  const { target, config } = mk();
  const lines = [];
  const ctx = fakeContext([[], [c("session", "SUPERSECRETVALUE", ".example.com")]]);
  await refreshTarget({ context: ctx, config, target, log: (...a) => lines.push(a.join(" ")), ensureProfile: async () => {} });
  assert.ok(lines.length > 0);
  assert.ok(!lines.join("\n").includes("SUPERSECRETVALUE"));
});

test("cookie header strip: registered only for in-scope hosts, removes Cookie, keeps other headers", async () => {
  const { target, config } = mk();
  const ctx = fakeContext([[], [c("session", "NEW", ".example.com")]]);
  await refreshTarget({ context: ctx, config, target, log: quiet, ensureProfile: async () => {} });
  assert.equal(ctx.routes.length, 1);
  const { matcher, handler } = ctx.routes[0];
  assert.ok(matcher(new URL("https://preview.example.com/x")));
  assert.ok(!matcher(new URL("https://live.example.com/x")));
  assert.ok(!matcher(new URL("https://accounts.google.com/")));
  let sent;
  await handler({ request: () => ({ headers: () => ({ Cookie: "a=b", "user-agent": "ua" }) }), continue: async (o) => { sent = o; } });
  assert.deepEqual(sent.headers, { "user-agent": "ua" });
});

test("STRIP_COOKIE_HEADER false registers no route", async () => {
  const { target, config } = mk({ STRIP_COOKIE_HEADER: false });
  const ctx = fakeContext([[], [c("session", "NEW", ".example.com")]]);
  await refreshTarget({ context: ctx, config, target, log: quiet, ensureProfile: async () => {} });
  assert.equal(ctx.routes.length, 0);
});
