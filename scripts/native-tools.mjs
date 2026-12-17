// Local, project-owned development tool locations and environment.
// Nothing here installs software or mutates machine-wide settings: the native entries only prepend
// project paths to a child process environment, and every downloaded artifact lives under .build.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import path from "node:path";

export const nativeDefaults = Object.freeze({
  postgresUser: "ontoplato",
  postgresPassword: "ontoplato",
  postgresDatabase: "ontoplato",
  postgresEngineDatabase: "ontoplato_engine",
  postgresPort: "55432",
  nodeMajor: "24",
  javaMajor: "21",
  pythonVersion: "3.10",
});

export function nativePaths(root, platform = process.platform) {
  const repository = resolve(root);
  const build = join(repository, ".build");
  const tools = join(build, "tools");
  const nodeDirectory = join(tools, "node");
  const pnpmDirectory = join(tools, "pnpm");
  const jdkDirectory = join(tools, "jdk21");
  const gitDirectory = join(tools, "git");
  const postgresDirectory = join(tools, "postgresql");
  const pythonDirectory = join(tools, "python310");
  const enginesDirectory = join(tools, "engines");
  const data = join(repository, "data", "local-dev");
  const windows = platform === "win32";
  const executable = (directory, name) => join(directory, windows ? `${name}.exe` : name);
  const gitExe = [
    executable(join(gitDirectory, "cmd"), "git"),
    executable(join(gitDirectory, "bin"), "git"),
  ].find((candidate) => existsSync(candidate)) ?? executable(join(gitDirectory, "cmd"), "git");
  const bashExe = [
    executable(join(gitDirectory, "bin"), "bash"),
    executable(join(gitDirectory, "usr", "bin"), "bash"),
  ].find((candidate) => existsSync(candidate)) ?? executable(join(gitDirectory, "bin"), "bash");
  return {
    root: repository,
    build,
    tools,
    cache: join(build, "cache"),
    logs: join(build, "dev-native", "logs"),
    stateFile: join(build, "dev-native", "state.json"),
    data,
    pgData: join(data, "pgdata"),
    pgLog: join(data, "postgres.log"),
    nodeDirectory,
    nodeExe: executable(nodeDirectory, "node"),
    pnpmDirectory,
    pnpmEntry: join(pnpmDirectory, "node_modules", "pnpm", "bin", "pnpm.cjs"),
    jdkDirectory,
    javaHome: jdkDirectory,
    javaExe: executable(join(jdkDirectory, "bin"), "java"),
    gitDirectory,
    gitExe,
    bashExe,
    uvDirectory: join(tools, "uv"),
    uvExe: executable(join(tools, "uv"), "uv"),
    pythonDirectory,
    venvDirectory: join(build, "agent-runtime-venv"),
    venvPython: join(build, "agent-runtime-venv", windows ? "Scripts/python.exe" : "bin/python"),
    postgresDirectory,
    pgBin: join(postgresDirectory, "bin"),
    pgCtl: executable(join(postgresDirectory, "bin"), "pg_ctl"),
    initdb: executable(join(postgresDirectory, "bin"), "initdb"),
    psql: executable(join(postgresDirectory, "bin"), "psql"),
    pgIsReady: executable(join(postgresDirectory, "bin"), "pg_isready"),
    pgLib: join(postgresDirectory, "lib"),
    pgShare: join(postgresDirectory, "share", "extension"),
    enginesDirectory,
    piEngineDirectory: join(enginesDirectory, "ontomato-pi"),
    piProgram: join(enginesDirectory, "ontomato-pi", "import.mjs"),
  };
}

/** Return the key a Windows environment already uses for PATH, or the conventional name. */
function pathKey(environment, platform) {
  if (platform !== "win32") return "PATH";
  return Object.keys(environment).find((name) => name.toUpperCase() === "PATH") ?? "Path";
}

/** Prepend existing project directories without duplicating entries or touching the parent environment. */
function prependPath(environment, directories, platform = process.platform) {
  const key = pathKey(environment, platform);
  const current = environment[key];
  const entries = directories.filter((directory) => existsSync(directory));
  environment[key] = [...entries, ...(current ? current.split(path.delimiter) : [])]
    .filter((entry, index, values) => entry && values.indexOf(entry) === index)
    .join(path.delimiter);
}

/**
 * Environment for a project-owned development process. The caller decides which variables a
 * service receives; this function only makes local executables and caches discoverable.
 */
export function nativeEnvironment(root, inherited = process.env, platform = process.platform) {
  const paths = nativePaths(root, platform);
  const environment = { ...inherited };
  const windows = platform === "win32";
  prependPath(environment, [
    join(paths.nodeDirectory, windows ? "" : "bin"),
    join(paths.pnpmDirectory, "node_modules", ".bin"),
    paths.pgBin,
    join(paths.gitDirectory, "cmd"),
    join(paths.gitDirectory, "bin"),
    join(paths.gitDirectory, "usr", "bin"),
    join(paths.jdkDirectory, "bin"),
  ], platform);
  environment.JAVA_HOME = paths.jdkDirectory;
  environment.MAVEN_USER_HOME = join(paths.cache, "maven-home");
  // A separate variable instead of MAVEN_OPTS: the Maven launcher splits MAVEN_OPTS on whitespace,
  // so a checkout path containing spaces would corrupt the repository location.
  environment.MAVEN_REPO_LOCAL = join(paths.cache, "maven-repository");
  environment.PNPM_HOME = join(paths.tools, "pnpm-bin");
  environment.npm_config_cache = join(paths.cache, "npm");
  environment.npm_config_store_dir = join(paths.cache, "pnpm-store");
  environment.PIP_CACHE_DIR = join(paths.cache, "pip");
  environment.UV_CACHE_DIR = join(paths.cache, "uv");
  environment.UV_PYTHON_INSTALL_DIR = paths.pythonDirectory;
  environment.PGDATA = paths.pgData;
  environment.PGHOST = environment.PGHOST || "127.0.0.1";
  environment.PGPORT = environment.PGPORT || nativeDefaults.postgresPort;
  environment.ONTOMATO_ENGINE_ROOT = environment.ONTOMATO_ENGINE_ROOT || paths.enginesDirectory;
  environment.AGENT_RUNTIME_PYTHON = environment.AGENT_RUNTIME_PYTHON || paths.venvPython;
  // The Maven wrapper stores its downloaded distribution under MAVEN_USER_HOME; keep it local too.
  environment.M2_HOME = join(paths.cache, "maven-home");
  return environment;
}

/** True when a project-local executable exists; useful for preflight diagnostics. */
export function localExecutable(pathname) {
  try {
    return statSync(pathname).isFile();
  } catch {
    return false;
  }
}

export function toolVersion(executable, args = ["--version"], environment = process.env) {
  const result = spawnSync(executable, args, { encoding: "utf8", env: environment, windowsHide: true });
  if (result.error || result.status !== 0) return null;
  return (result.stdout || result.stderr || "").trim().split(/\r?\n/u)[0] || null;
}

export function missingTools(paths) {
  const required = [
    ["Node 24", paths.nodeExe],
    ["pnpm 9", paths.pnpmEntry],
    ["JDK 21", paths.javaExe],
    ["Git", paths.gitExe],
    ["Bash", paths.bashExe],
    ["uv", paths.uvExe],
    ["Python 3.10", paths.venvPython],
    ["PostgreSQL 18", paths.pgCtl],
  ];
  return required.filter(([, pathname]) => !localExecutable(pathname)).map(([name, pathname]) => ({ name, pathname }));
}

export function postgresEnvironment(paths, inherited = process.env) {
  return {
    ...nativeEnvironment(paths.root, inherited),
    PGDATA: paths.pgData,
    PGUSER: inherited.PGUSER || inherited.POSTGRES_USER || nativeDefaults.postgresUser,
    PGPASSWORD: inherited.PGPASSWORD || inherited.POSTGRES_PASSWORD || nativeDefaults.postgresPassword,
    PGDATABASE: "postgres",
  };
}

export function postgresClusterExists(paths) {
  return existsSync(join(paths.pgData, "PG_VERSION"));
}

export function postgresRunning(paths, environment = postgresEnvironment(paths)) {
  const result = spawnSync(paths.pgCtl, ["status", "-D", paths.pgData], {
    encoding: "utf8", env: environment, windowsHide: true,
  });
  return result.status === 0;
}

export function initializePostgresCluster(paths, environment = postgresEnvironment(paths)) {
  if (postgresClusterExists(paths)) return false;
  const user = environment.PGUSER || nativeDefaults.postgresUser;
  const password = environment.PGPASSWORD || nativeDefaults.postgresPassword;
  mkdirSync(paths.data, { recursive: true });
  const passwordFile = join(paths.build, "postgres-password");
  mkdirSync(paths.build, { recursive: true });
  writeFileSync(passwordFile, `${password}\n`, { mode: 0o600 });
  try {
    const result = spawnSync(paths.initdb, [
      "-D", paths.pgData,
      "-U", user,
      "-A", "scram-sha-256",
      "--pwfile", passwordFile,
      "--encoding", "UTF8",
      "--locale", "C",
    ], { encoding: "utf8", env: environment, windowsHide: true, stdio: "pipe" });
    if (result.status !== 0) {
      throw new Error(`initdb failed: ${(result.stderr || result.stdout || "").trim()}`);
    }
  } finally {
    rmSync(passwordFile, { force: true });
  }
  return true;
}

export function startPostgres(paths, environment = postgresEnvironment(paths)) {
  mkdirSync(paths.data, { recursive: true });
  mkdirSync(dirname(paths.pgLog), { recursive: true });
  if (postgresRunning(paths, environment)) return false;
  const result = spawnSync(paths.pgCtl, [
    "-D", paths.pgData,
    "-l", paths.pgLog,
    "-o", `-h 127.0.0.1 -p ${nativeDefaults.postgresPort}`,
    "-w", "start",
  ], { encoding: "utf8", env: environment, windowsHide: true, stdio: "ignore" });
  if (result.status !== 0) {
    throw new Error(`PostgreSQL failed to start (see ${paths.pgLog})`);
  }
  return true;
}

export function stopPostgres(paths, environment = postgresEnvironment(paths)) {
  if (!postgresClusterExists(paths) || !postgresRunning(paths, environment)) return false;
  const result = spawnSync(paths.pgCtl, ["-D", paths.pgData, "-m", "fast", "-w", "stop"], {
    encoding: "utf8", env: environment, windowsHide: true, stdio: "ignore",
  });
  if (result.status !== 0) {
    throw new Error(`PostgreSQL failed to stop (see ${paths.pgLog})`);
  }
  return true;
}

function psql(paths, database, sql, environment) {
  const result = spawnSync(paths.psql, ["-X", "-v", "ON_ERROR_STOP=1", "-d", database, "-tAc", sql], {
    encoding: "utf8", env: environment, windowsHide: true, stdio: "pipe",
  });
  if (result.status !== 0) {
    throw new Error(`psql failed on ${database}: ${(result.stderr || result.stdout || "").trim()}`);
  }
  return result.stdout.trim();
}

export function ensureDatabases(paths, environment = postgresEnvironment(paths)) {
  if (!postgresRunning(paths, environment)) throw new Error("PostgreSQL must be running before databases can be initialized");
  const owner = environment.PGUSER || nativeDefaults.postgresUser;
  for (const database of [nativeDefaults.postgresDatabase, nativeDefaults.postgresEngineDatabase]) {
    const exists = psql(paths, "postgres", `SELECT 1 FROM pg_database WHERE datname='${database.replaceAll("'", "''")}'`, environment);
    if (exists !== "1") {
      psql(paths, "postgres", `CREATE DATABASE "${database.replaceAll('"', '""')}" OWNER "${owner.replaceAll('"', '""')}"`, environment);
    }
  }
  try {
    psql(paths, nativeDefaults.postgresEngineDatabase, "CREATE EXTENSION IF NOT EXISTS vector", environment);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Connection and authentication failures are not extension problems; only a missing vector
    // extension deserves the drop-in instructions.
    if (!/vector|extension/iu.test(message)) throw error;
    throw new Error(
      `The pgvector extension is not available in ${nativeDefaults.postgresEngineDatabase}. ` +
      `Place vector.dll in ${paths.pgLib} and vector.control plus vector--*.sql in ${paths.pgShare}, then retry. ` +
      `Original error: ${message}`,
      { cause: error },
    );
  }
}

export function pgvectorInstalled(paths) {
  if (!existsSync(join(paths.pgShare, "vector.control"))) return false;
  try {
    return readdirSync(paths.pgLib).some((name) => /^vector\.(dll|so|dylib)$/u.test(name));
  } catch {
    return false;
  }
}

/** A small helper for tests and diagnostics: absolute command construction without a shell. */
export function nodeCommand(paths, entry, args = []) {
  if (!localExecutable(paths.nodeExe)) throw new Error(`Project Node 24 is missing at ${paths.nodeExe}; run pnpm dev:native:setup`);
  return { command: paths.nodeExe, args: [entry, ...args] };
}

export function pnpmCommand(paths, args = []) {
  if (!localExecutable(paths.pnpmEntry)) throw new Error(`Project pnpm is missing at ${paths.pnpmEntry}; run pnpm dev:native:setup`);
  return nodeCommand(paths, paths.pnpmEntry, args);
}

export function runCommand(command, args, options = {}) {
  return execFileSync(command, args, { encoding: "utf8", ...options });
}
