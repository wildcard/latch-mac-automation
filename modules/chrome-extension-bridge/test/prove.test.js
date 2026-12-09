import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const prove = fileURLToPath(new URL("../src/prove.js", import.meta.url));

test("prove.js refuses to run without a config and an absolute output dir, before any browser work", () => {
  for (const args of [[], ["--config", "c.json"], ["--config", "c.json", "--out", "relative"], ["--config", "c.json", "--out", "/tmp/x", "--interval-sec", "1"]]) {
    const r = spawnSync(process.execPath, [prove, ...args], { encoding: "utf8", env: { PATH: process.env.PATH } });
    assert.equal(r.status, 64, args.join(" "));
    assert.match(r.stderr, /usage: node src\/prove\.js/);
  }
});
