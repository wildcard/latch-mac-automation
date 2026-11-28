// Swallow EPIPE when launchd or a closed pipe drops stdout/stderr.
export function installEpipeGuards(stdout, stderr) {
  stdout.on("error", () => {});
  stderr.on("error", () => {});
}
