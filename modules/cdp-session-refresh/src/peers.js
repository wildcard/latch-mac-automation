import { execFileSync as defaultExecFileSync } from "node:child_process";

function isChromeCommand(command) {
  return command === "Google Chrome" || command.startsWith("Google Chrome ");
}

// lsof -F pc prints one field per line: p<pid> then c<command>.
export function foreignCdpClients(lsofText, { selfPid } = {}) {
  const rows = [];
  let pid = null;
  let command = "";
  const flush = () => {
    if (pid == null) return;
    rows.push({ pid, command });
    pid = null;
    command = "";
  };
  for (const line of String(lsofText || "").split(/\n/)) {
    if (!line) continue;
    const kind = line[0];
    const value = line.slice(1);
    if (kind === "p") {
      flush();
      const parsed = Number(value);
      pid = Number.isInteger(parsed) ? parsed : null;
      command = "";
    } else if (kind === "c") {
      command = value;
    }
  }
  flush();
  return rows.filter((row) => {
    if (row.pid == null) return false;
    if (selfPid != null && row.pid === selfPid) return false;
    if (isChromeCommand(row.command)) return false;
    return true;
  });
}

export function listForeignCdpClients({ port, selfPid = process.pid, execFileSync = defaultExecFileSync, lsofBin } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw Object.assign(new Error("cdp port refused"), { code: "EINVAL" });
  }
  const bin = lsofBin || process.env.LSOF_BIN || "lsof";
  const args = ["-nP", "+c", "0", "-F", "pc", `-iTCP:${port}`, "-sTCP:ESTABLISHED"];
  let stdout = "";
  try {
    stdout = execFileSync(bin, args, { encoding: "utf8" });
  } catch (err) {
    const output = err && err.stdout ? String(err.stdout) : "";
    if (err && err.status === 1) return foreignCdpClients(output, { selfPid });
    throw Object.assign(new Error("lsof failed"), { code: "EPEER" });
  }
  return foreignCdpClients(String(stdout || ""), { selfPid });
}

function main() {
  const index = process.argv.indexOf("--port");
  const port = index === -1 ? NaN : Number(process.argv[index + 1]);
  let clients;
  try {
    clients = listForeignCdpClients({ port, selfPid: process.pid });
  } catch (err) {
    process.stderr.write(`cdp-session-refresh: ${err.code || "EPEER"}\n`);
    process.exit(1);
  }
  if (clients.length > 0) {
    const pids = clients.map((client) => client.pid).join(",");
    process.stderr.write(`cdp-session-refresh: another client is connected; stop pid ${pids}\n`);
    process.exit(2);
  }
}

if (process.argv[1] && process.argv.includes("--port")) main();
