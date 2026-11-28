import fs from "node:fs";
import path from "node:path";

const STALE_TEMP = /\.(?:tmp|claim)\.\d+\.[0-9a-f]+$/;

// Remove regular temp inodes left by a crashed writer. Skip symlinks.
export function cleanupStaleTemps(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  const removed = [];
  for (const name of names) {
    if (!STALE_TEMP.test(name)) continue;
    const full = path.join(dir, name);
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) continue;
    fs.unlinkSync(full);
    removed.push(name);
  }
  return removed;
}
