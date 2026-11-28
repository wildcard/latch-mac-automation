import test from "node:test";
import assert from "node:assert/strict";
import { foreignCdpClients, listForeignCdpClients } from "../src/peers.js";

const SAMPLE = [
  "p55",
  "cGoogle Chrome",
  "p56",
  "cGoogle Chrome Helper",
  "p4242",
  "cnode",
  "p77",
  "cnode",
].join("\n");

test("established Chrome listeners are ignored and other pids are refused", () => {
  const clients = foreignCdpClients(SAMPLE, { selfPid: 4242 });
  assert.deepEqual(clients.map((client) => client.pid), [77]);
});

test("listForeignCdpClients uses a stubbed lsof", () => {
  const calls = [];
  const clients = listForeignCdpClients({
    port: 9222,
    selfPid: 1,
    lsofBin: "lsof-stub",
    execFileSync(bin, args) {
      calls.push([bin, args]);
      return SAMPLE;
    },
  });
  assert.equal(calls[0][0], "lsof-stub");
  assert.ok(calls[0][1].includes("-sTCP:ESTABLISHED"));
  assert.ok(calls[0][1].includes("-iTCP:9222"));
  assert.deepEqual(clients.map((client) => client.pid), [4242, 77]);
  const empty = listForeignCdpClients({
    port: 9222,
    selfPid: 1,
    execFileSync() {
      const err = new Error("none");
      err.status = 1;
      err.stdout = "";
      throw err;
    },
  });
  assert.deepEqual(empty, []);
});
