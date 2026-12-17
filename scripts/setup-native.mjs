// Prepare the project-owned Windows development toolchain under .build.
// Downloads are optional and always land in the repository; PostgreSQL binaries are intentionally
// supplied by the developer because EDB archive URLs change per release and pgvector must be a
// trusted, version-matched build. Nothing is installed as a Windows service or machine-wide setting.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync,
} from "node:fs";
import { createWriteStream } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  ensureDatabases,
  initializePostgresCluster,
  localExecutable,
  missingTools,
  nativeDefaults,
  nativeEnvironment,
  nativePaths,
  pgvectorInstalled,
  postgresClusterExists,
  startPostgres,
  toolVersion,
} from "./native-tools.mjs";

const NODE_DIST = "https://nodejs.org/dist/latest-v24.x";
const GIT_RELEASE = "https://api.github.com/repos/git-for-windows/git/releases/latest";
const UV_ZIP = "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip";
const JDK_ZIP = "https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jdk/hotspot/normal/eclipse";

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

function flag(name) {
  return process.argv.includes(name);
}

function log(message) {
  process.stdout.write(`[native-setup] ${message}\n`);
}

export async function download(url, destination, expectedSha256) {
  mkdirSync(dirname(destination), { recursive: true });
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`Download failed ${response.status} ${response.statusText}: ${url}`);
  const temporary = `${destination}.partial`;
  await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary));
  if (expectedSha256) {
    const actual = createHash("sha256").update(readFileSync(temporary)).digest("hex");
    if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
      rmSync(temporary, { force: true });
      throw new Error(`SHA256 mismatch for ${url}: expected ${expectedSha256}, got ${actual}`);
    }
  }
  renameSync(temporary, destination);
  return destination;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true, stdio: "pipe", ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed: ${(result.stderr || result.stdout || "").trim()}`);
  }
  return result.stdout ?? "";
}

export function extractArchive(archive, destination, platform = process.platform) {
  mkdirSync(destination, { recursive: true });
  if (archive.toLowerCase().endsWith(".zip")) {
    try {
      run("tar", ["-xf", archive, "-C", destination]);
    } catch {
      run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        `Expand-Archive -LiteralPath '${archive.replaceAll("'", "''")}' -DestinationPath '${destination.replaceAll("'", "''")}' -Force`]);
    }
  } else if (platform === "win32") {
    run(archive, ["-y", `-o${destination}`]);
  } else {
    throw new Error(`Unsupported archive format: ${archive}`);
  }
}

/** Archives usually contain one versioned top-level directory; flatten it for stable paths. */
export function normalizeSingleDirectory(directory) {
  const entries = readdirSync(directory, { withFileTypes: true });
  if (entries.length !== 1 || !entries[0].isDirectory()) return false;
  const nested = join(directory, entries[0].name);
  for (const child of readdirSync(nested)) renameSync(join(nested, child), join(directory, child));
  rmSync(nested, { recursive: true, force: true });
  return true;
}

function flattenOneLevel(directory) {
  while (normalizeSingleDirectory(directory)) {
    // Node, JDK, PostgreSQL and Git archives each add one version directory in practice.
  }
}

async function ensureNode(paths) {
  if (localExecutable(paths.nodeExe)) {
    const version = toolVersion(paths.nodeExe, ["-v"]);
    if (version?.startsWith(`v${nativeDefaults.nodeMajor}.`)) return;
  }
  log(`downloading Node ${nativeDefaults.nodeMajor}...`);
  const sums = await (await fetch(`${NODE_DIST}/SHASUMS256.txt`)).text();
  const artifact = sums.split(/\r?\n/u).find((line) => /win-x64\.zip$/u.test(line));
  if (!artifact) throw new Error("Could not find a Windows x64 Node archive");
  const [sha, filename] = artifact.trim().split(/\s+/u);
  const archive = join(paths.cache, "archives", filename);
  await download(`${NODE_DIST}/${filename}`, archive, sha);
  rmSync(paths.nodeDirectory, { recursive: true, force: true });
  extractArchive(archive, paths.nodeDirectory);
  flattenOneLevel(paths.nodeDirectory);
}

async function ensurePnpm(paths, environment) {
  if (localExecutable(paths.pnpmEntry)) {
    const version = toolVersion(paths.nodeExe, [paths.pnpmEntry, "--version"], environment);
    if (version?.startsWith("9.")) return;
  }
  const npmCli = join(paths.nodeDirectory, "node_modules", "npm", "bin", "npm-cli.js");
  if (!localExecutable(npmCli)) throw new Error(`Node's npm is missing at ${npmCli}`);
  log("installing pnpm 9 into the project...");
  run(paths.nodeExe, [
    npmCli, "install", "--prefix", paths.pnpmDirectory,
    "--cache", join(paths.cache, "npm"), "--no-audit", "--no-fund", "pnpm@9",
  ], { env: environment, stdio: "inherit" });
}

async function ensureJdk(paths) {
  if (localExecutable(paths.javaExe)) {
    const version = toolVersion(paths.javaExe, ["-version"]);
    if (version?.includes("21")) return;
  }
  log("downloading Temurin JDK 21...");
  const archive = join(paths.cache, "archives", "jdk21-windows-x64.zip");
  if (!existsSync(archive) || statSync(archive).size === 0) {
    await download(JDK_ZIP, archive, process.env.ONTOMATO_JDK_SHA256);
  }
  rmSync(paths.jdkDirectory, { recursive: true, force: true });
  extractArchive(archive, paths.jdkDirectory);
  flattenOneLevel(paths.jdkDirectory);
}

async function ensureGit(paths) {
  if (localExecutable(paths.gitExe) && localExecutable(paths.bashExe)) return;
  log("downloading PortableGit...");
  const response = await fetch(GIT_RELEASE, { headers: { "User-Agent": "ontomato-native-setup" } });
  if (!response.ok) throw new Error(`GitHub release lookup failed: ${response.status}`);
  const release = await response.json();
  const asset = (release.assets ?? []).find((entry) => /^PortableGit-.*-64-bit\.7z\.exe$/u.test(entry.name));
  if (!asset) throw new Error("No PortableGit archive found in the latest Git for Windows release");
  const archive = join(paths.cache, "archives", asset.name);
  await download(asset.browser_download_url, archive);
  rmSync(paths.gitDirectory, { recursive: true, force: true });
  extractArchive(archive, paths.gitDirectory);
  flattenOneLevel(paths.gitDirectory);
}

async function ensureUv(paths) {
  if (localExecutable(paths.uvExe)) return;
  log("downloading uv...");
  const archive = join(paths.cache, "archives", "uv-windows-x64.zip");
  await download(UV_ZIP, archive);
  rmSync(paths.uvDirectory, { recursive: true, force: true });
  extractArchive(archive, paths.uvDirectory);
  flattenOneLevel(paths.uvDirectory);
}

async function ensurePython(paths, environment) {
  if (localExecutable(paths.venvPython)) {
    const version = toolVersion(paths.venvPython, ["--version"], environment);
    if (version?.startsWith("Python 3.10")) return;
  }
  if (!localExecutable(paths.uvExe)) throw new Error("uv is required to prepare Python 3.10");
  log("installing Python 3.10 with uv...");
  run(paths.uvExe, ["python", "install", nativeDefaults.pythonVersion], { env: environment, stdio: "inherit" });
  rmSync(paths.venvDirectory, { recursive: true, force: true });
  run(paths.uvExe, ["venv", "--python", nativeDefaults.pythonVersion, paths.venvDirectory], {
    env: environment, stdio: "inherit",
  });
  log("installing agent-runtime Python dependencies...");
  run(paths.uvExe, [
    "pip", "install", "--python", paths.venvPython,
    "-r", join(paths.root, "packages", "agent-runtime", "requirements-py310.txt"),
  ], { env: environment, stdio: "inherit" });
}

function ensurePiEngine(paths, environment) {
  if (localExecutable(paths.piProgram)) return;
  const stage = join(paths.root, "packages", "agent-runtime", "src", "adapters", "pi", "stage.mjs");
  if (!existsSync(stage)) throw new Error(`PI staging script is missing: ${stage}`);
  if (!existsSync(join(paths.root, "node_modules"))) {
    throw new Error("Project dependencies are missing; run pnpm install before pnpm dev:native:setup");
  }
  log("staging the PI engine into the project...");
  run(paths.nodeExe, [
    stage,
    paths.piEngineDirectory,
    join(paths.build, "licenses"),
    join(paths.build, "notices"),
  ], { env: environment, cwd: paths.root, stdio: "inherit" });
}

function ensurePostgres(paths) {
  if (localExecutable(paths.pgCtl)) return;
  const supplied = argument("--pg-zip", process.env.ONTOMATO_PG_ZIP);
  if (supplied) {
    if (!existsSync(supplied)) throw new Error(`PostgreSQL archive not found: ${supplied}`);
    log(`extracting PostgreSQL from ${supplied}...`);
    rmSync(paths.postgresDirectory, { recursive: true, force: true });
    extractArchive(supplied, paths.postgresDirectory);
    flattenOneLevel(paths.postgresDirectory);
    return;
  }
  throw new Error(
    "PostgreSQL 18 Windows binaries are missing. Download the EDB Windows x64 binaries ZIP for PostgreSQL 18 " +
    `and run setup again with --pg-zip <path>, or place the extracted files in ${paths.postgresDirectory}. ` +
    "Do not use the Windows installer if the environment must stay project-local.",
  );
}

function report(paths, environment) {
  const missing = missingTools(paths);
  log(`repository: ${paths.root}`);
  log(`tools: ${paths.tools}`);
  log(`venv: ${paths.venvDirectory}`);
  log(`pgdata: ${paths.pgData}`);
  for (const entry of missing) log(`MISSING ${entry.name}: ${entry.pathname}`);
  const node = localExecutable(paths.nodeExe) ? toolVersion(paths.nodeExe, ["-v"], environment) : "missing";
  const java = localExecutable(paths.javaExe) ? toolVersion(paths.javaExe, ["-version"], environment) : "missing";
  const python = localExecutable(paths.venvPython) ? toolVersion(paths.venvPython, ["--version"], environment) : "missing";
  log(`Node: ${node}; Java: ${java}; Python: ${python}`);
  log(`pgvector drop-in: ${pgvectorInstalled(paths) ? "present" : "missing (vector.dll + vector.control + vector--*.sql)"}`);
  return missing.length === 0;
}

async function main() {
  const paths = nativePaths(process.cwd());
  const environment = nativeEnvironment(paths.root);
  if (process.platform !== "win32" && !flag("--allow-non-windows")) {
    throw new Error("This native setup is intended for Windows. Use --allow-non-windows only for inspection.");
  }
  const checkOnly = flag("--check");
  if (!checkOnly) {
    await ensureNode(paths);
    await ensurePnpm(paths, environment);
    await ensureJdk(paths);
    await ensureGit(paths);
    await ensureUv(paths);
    ensurePostgres(paths);
    await ensurePython(paths, environment);
    ensurePiEngine(paths, environment);
  }
  const complete = report(paths, environment);
  if (!checkOnly && complete) {
    if (postgresClusterExists(paths)) {
      startPostgres(paths);
      ensureDatabases(paths);
      log("PostgreSQL databases are ready.");
    } else {
      initializePostgresCluster(paths);
      startPostgres(paths);
      ensureDatabases(paths);
      log("PostgreSQL cluster initialized and databases are ready.");
    }
  }
  if (!complete) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`[native-setup] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
