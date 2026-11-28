const guarded = new WeakSet();

// Swallow EPIPE when launchd or a closed pipe drops stdout/stderr.
// A second call does not add another listener.
export function installEpipeGuards(stdout, stderr) {
  for (const stream of [stdout, stderr]) {
    if (!stream || guarded.has(stream)) continue;
    guarded.add(stream);
    stream.on("error", () => {});
  }
}
