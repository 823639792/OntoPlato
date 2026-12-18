// Content cache for generated development assets. It compares file metadata (path, size, modification
// time) under the build's inputs, so unchanged skill scripts and Apps SDK output are reused across
// dev:native / dev:server starts instead of being rebuilt on every start.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const CACHE_VERSION = 2;
const IGNORED_DIRECTORIES = new Set(["node_modules", ".git", "dist", "target", ".vite"]);

function describeEntry(root, absolute, lines) {
  let stats;
  try {
    stats = statSync(absolute, { bigint: true });
  } catch {
    return;
  }
  if (stats.isDirectory()) {
    let entries;
    try {
      entries = readdirSync(absolute, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (IGNORED_DIRECTORIES.has(entry.name)) continue;
      describeEntry(root, join(absolute, entry.name), lines);
    }
    return;
  }
  const name = relative(root, absolute).replaceAll("\\", "/");
  lines.push(`${name}\0${stats.size}\0${stats.mtimeNs}`);
}

/** Stable digest of the metadata of all files under the given root-relative inputs. */
export function fingerprintBuildInputs(root, inputs) {
  const lines = [];
  for (const input of inputs) describeEntry(root, join(root, input), lines);
  lines.sort();
  const hash = createHash("sha256");
  hash.update(`ontomato-dev-build-cache-${CACHE_VERSION}\n`);
  for (const line of lines) hash.update(`${line}\n`);
  return hash.digest("hex");
}

function stampPath(root, name) {
  return join(root, ".build", "dev-native", "build-cache", `${name}.json`);
}

/** True when the saved fingerprint matches and every required output still exists. */
export function buildOutputsReusable({ root, name, fingerprint, outputs }) {
  try {
    const path = stampPath(root, name);
    if (!existsSync(path)) return false;
    const saved = JSON.parse(readFileSync(path, "utf8"));
    if (saved?.version !== CACHE_VERSION || saved?.fingerprint !== fingerprint) return false;
    return outputs.every((output) => existsSync(join(root, output)));
  } catch {
    return false;
  }
}

/** Record the inputs that produced the outputs. Cache persistence is best effort. */
export function recordBuildOutputs({ root, name, fingerprint }) {
  try {
    const path = stampPath(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ version: CACHE_VERSION, fingerprint })}\n`);
  } catch {
    // A cache write failure must not fail the build itself.
  }
}

/** Drop a previous stamp before rebuilding so a failed attempt can never leave a reusable stamp behind. */
export function forgetBuildOutputs({ root, name }) {
  try {
    rmSync(stampPath(root, name), { force: true });
  } catch {
    // Cache persistence is best effort.
  }
}
