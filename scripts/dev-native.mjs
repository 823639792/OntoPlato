// Native Windows development orchestrator. It replaces dev:up without Docker:
// project-owned PostgreSQL, Java, agent-runtime, Workbench, Vite and the local gateway run as
// ordinary child processes. State and logs stay under .build; database data stays under data/.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildWorkbenchPanels,
  buildWorkbenchSkills,
  configuration,
  waitForWorkbench,
} from "./dev-command.mjs";
import { runtimeEnvironment } from "./dev-runtime.mjs";
import {
  ensureDatabases,
  initializePostgresCluster,
  nativeDefaults,
  nativeEnvironment,
  nativePaths,
  pgvectorInstalled,
  postgresEnvironment,
  postgresRunning,
  startPostgres,
  stopPostgres,
} from "./native-tools.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WINDOWS = process.platform === "win32";
const PRODUCT = { root: ROOT, runtimeDatabase: "ontoplato" };
const active = new Set();
const defaultPorts = Object.freeze({ java: 18087, runtime: 3001, workbench: 3000, web: 5173, gateway: 8080 });

function nativePorts(environment = process.env) {
  return {
    java: Number(environment.NATIVE_JAVA_PORT || defaultPorts.java),
    runtime: Number(environment.NATIVE_RUNTIME_PORT || defaultPorts.runtime),
    workbench: Number(environment.NATIVE_WORKBENCH_PORT || defaultPorts.workbench),
    web: Number(environment.NATIVE_WEB_PORT || defaultPorts.web),
    gateway: Number(environment.NATIVE_GATEWAY_PORT || defaultPorts.gateway),
  };
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

function statePath(paths) {
  return paths.stateFile;
}

function readState(paths) {
  try {
    return JSON.parse(readFileSync(statePath(paths), "utf8"));
  } catch {
    return { processes: [] };
  }
}

function writeState(paths, processes) {
  mkdirSync(dirname(statePath(paths)), { recursive: true });
  writeFileSync(statePath(paths), JSON.stringify({ processes }, null, 2));
}

function removeState(paths) {
  rmSync(statePath(paths), { force: true });
}

export function nativeRuntimeEnvironment(inherited = process.env, root = ROOT) {
  const ports = nativePorts(inherited);
  const workbench = `http://127.0.0.1:${ports.workbench}`;
  const java = `http://127.0.0.1:${ports.java}`;
  const overrides = {
    ...inherited,
    NODE_ENV: "development",
    AGENT_RUNTIME_CALLBACK_URL: workbench,
    ONTOMATO_QUERY_CALLBACK_URL: java,
    AGENT_RUNTIME_SANDBOX: "host",
    SERVER_PORT: String(ports.java),
    AGENT_RUNTIME_PORT: String(ports.runtime),
    PORT: String(ports.workbench),
    WEB_PORT: String(ports.web),
    GATEWAY_PORT: String(ports.gateway),
  };
  const environment = runtimeEnvironment({ root, runtimeDatabase: "ontoplato" }, overrides);
  environment.POSTGRES_HOST = "127.0.0.1";
  environment.POSTGRES_PORT = nativeDefaults.postgresPort;
  environment.PGPORT = nativeDefaults.postgresPort;
  environment.POSTGRES_DB = "ontoplato";
  environment.DATA_ENGINE_DB = "ontoplato_engine";
  environment.DATA_QUERY_BASE_URL = java;
  environment.AGENT_CHANNEL_PROVIDERS = JSON.stringify([
    {
      id: "workbench", hostId: "workbench",
      url: `${workbench}/internal/agent-channel`,
      token: environment.ONTOMATO_QUERY_SERVICE_TOKEN,
    },
    {
      id: "ontology", hostId: "ontology",
      url: `${java}/platform/agent-channel`,
      token: environment.ONTOMATO_QUERY_SERVICE_TOKEN,
    },
  ]);
  return environment;
}

function resolveTool(cwd, name) {
  const require = createRequire(resolve(cwd, "package.json"));
  const manifestPath = require.resolve(`${name}/package.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const entry = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.[name];
  if (!entry) throw new Error(`Missing ${name} CLI; run pnpm install`);
  return resolve(dirname(manifestPath), entry);
}

function spawnLogged(name, paths, command, args, options) {
  mkdirSync(paths.logs, { recursive: true });
  const log = join(paths.logs, `${name}.log`);
  const fd = openSync(log, "a", 0o600);
  try {
    const child = spawn(command, args, {
      ...options,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    active.add(child);
    child.once("exit", () => active.delete(child));
    return { child, log };
  } finally {
    closeSync(fd);
  }
}

function spawnTool(name, paths, cwd, tool, args, env) {
  const entry = resolveTool(cwd, tool);
  return spawnLogged(name, paths, env.NODE || process.execPath, [entry, ...args], { cwd, env });
}

function killTree(pid) {
  if (!pid) return;
  if (WINDOWS) {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).unref();
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ }
  }
}

async function portOpen(port, host = "127.0.0.1", timeout = 500) {
  return new Promise((resolveOpen) => {
    const socket = connect({ port, host });
    const done = () => { socket.destroy(); resolveOpen(true); };
    socket.once("connect", done);
    socket.once("error", () => resolveOpen(false));
    socket.setTimeout(timeout, () => { socket.destroy(); resolveOpen(false); });
  });
}

async function waitForPort(port, label, timeout = 300_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await portOpen(port)) return;
    await sleep(200);
  }
  throw new Error(`${label} did not listen on 127.0.0.1:${port} within ${timeout / 1000}s`);
}

async function waitForHealth(url, label, timeout = 300_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(new URL("/health", url), { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch { /* still starting */ }
    await sleep(300);
  }
  throw new Error(`${label} did not become healthy at ${url}/health within ${timeout / 1000}s`);
}

function startJava(paths, env) {
  return spawnLogged("java", paths, env.NODE || process.execPath, [
    join(ROOT, "apps", "data-engine", "dev.mjs"),
    "-Dmaven.test.skip=true",
  ], { cwd: ROOT, env });
}

function startRuntime(paths, env) {
  return spawnTool("runtime", paths, join(ROOT, "apps", "agent-runtime"), "tsx", ["src/index.ts"], env);
}

function startWorkbench(paths, env) {
  const settings = configuration("server", PRODUCT, env);
  return spawnTool("workbench", paths, settings.cwd, settings.tool, settings.args, settings.env);
}

function startWeb(paths, env) {
  const settings = configuration("web", PRODUCT, env);
  return spawnTool("web", paths, settings.cwd, settings.tool, settings.args, settings.env);
}

async function preflight(paths, inherited) {
  const missing = [];
  const python = inherited.AGENT_RUNTIME_PYTHON || paths.venvPython;
  const engineRoot = inherited.ONTOMATO_ENGINE_ROOT || paths.enginesDirectory;
  const pi = join(engineRoot, "ontomato-pi", "import.mjs");
  for (const [name, file] of [
    ["Node 24", paths.nodeExe], ["JDK 21", paths.javaExe], ["PostgreSQL 18", paths.pgCtl],
    ["Python venv", python], ["pi engine", pi],
  ]) if (!existsSync(file)) missing.push(`${name}: ${file}`);
  if (missing.length) {
    throw new Error(`Native development tools are incomplete:\n${missing.join("\n")}\nRun pnpm dev:native:setup first.`);
  }
  if (!pgvectorInstalled(paths)) {
    throw new Error(
      `pgvector is missing from ${paths.postgresDirectory}. Place vector.dll in ${paths.pgLib} and ` +
      `vector.control plus vector--*.sql in ${paths.pgShare}, then retry.`,
    );
  }
  const databaseEnvironment = postgresEnvironment(paths, inherited);
  initializePostgresCluster(paths, databaseEnvironment);
  startPostgres(paths, databaseEnvironment);
  ensureDatabases(paths, databaseEnvironment);
}

async function up(paths, options) {
  const ports = nativePorts();
  const occupied = [];
  for (const [name, port] of [
    ["Java", ports.java], ["agent-runtime", ports.runtime], ["Workbench", ports.workbench],
    ["Vite", ports.web], ["gateway", ports.gateway],
  ]) {
    if (await portOpen(port)) occupied.push(`${name} (${port})`);
  }
  if (occupied.length) {
    throw new Error(`Ports are already in use: ${occupied.join(", ")}. Stop the existing dev processes first.`);
  }
  const baseEnvironment = nativeRuntimeEnvironment();
  process.stdout.write("[dev-native] checking native tools and PostgreSQL...\n");
  await preflight(paths, baseEnvironment);
  process.stdout.write("[dev-native] PostgreSQL ready\n");
  // Logs are append-only and a Java run can produce tens of megabytes per day; start each run fresh.
  try { rmSync(paths.logs, { recursive: true, force: true }); } catch { /* a leftover process may still hold a log open */ }
  const env = nativeEnvironment(paths.root, baseEnvironment);
  env.ONTOMATO_ENGINE_ROOT ||= paths.enginesDirectory;
  env.AGENT_RUNTIME_PYTHON ||= paths.venvPython;
  env.AGENT_RUNTIME_SANDBOX = "host";
  env.NODE = paths.nodeExe;
  env.NODE_ENV = "development";
  env.PORT = String(ports.workbench);
  env.SERVER_PORT = String(ports.java);
  env.AGENT_RUNTIME_PORT = String(ports.runtime);
  env.WORKBENCH_UPSTREAM = `http://127.0.0.1:${ports.workbench}`;
  env.WEB_UPSTREAM = `http://127.0.0.1:${ports.web}`;
  env.JAVA_UPSTREAM = `http://127.0.0.1:${ports.java}`;
  env.GATEWAY_HOST = "127.0.0.1";
  env.GATEWAY_PORT = String(ports.gateway);

  const state = [];
  try {
    process.stdout.write("[dev-native] starting Java data-engine...\n");
    const java = startJava(paths, env);
    state.push({ name: "java", pid: java.child.pid, log: java.log });
    await waitForHealth(`http://127.0.0.1:${ports.java}`, "Java data-engine", 600_000);

    if (!options.skipRuntime) {
      const runtime = startRuntime(paths, env);
      state.push({ name: "runtime", pid: runtime.child.pid, log: runtime.log });
      await waitForHealth(`http://127.0.0.1:${ports.runtime}`, "agent-runtime", 180_000);
    }

    buildWorkbenchSkills(ROOT);
    buildWorkbenchPanels(ROOT);
    const workbench = startWorkbench(paths, env);
    state.push({ name: "workbench", pid: workbench.child.pid, log: workbench.log });
    await waitForWorkbench(`http://127.0.0.1:${ports.workbench}`, 300_000);

    const web = startWeb(paths, env);
    state.push({ name: "web", pid: web.child.pid, log: web.log });
    await waitForPort(ports.web, "Vite");

    const gateway = spawnLogged("gateway", paths, env.NODE, [join(ROOT, "scripts", "dev-gateway.mjs")], {
      cwd: ROOT, env,
    });
    state.push({ name: "gateway", pid: gateway.child.pid, log: gateway.log });
    await waitForPort(ports.gateway, "Dev gateway");

    writeState(paths, state);
    process.stdout.write(`[dev-native] Browser: http://127.0.0.1:${ports.gateway}/\n`);
    process.stdout.write(`[dev-native] Logs: ${paths.logs}\n`);
    process.stdout.write("[dev-native] Press Ctrl-C to stop. Database data is retained.\n");
    await new Promise((done) => {
      const finish = () => done();
      process.once("SIGINT", finish);
      process.once("SIGTERM", finish);
    });
  } finally {
    await stopAll(paths, state);
  }
}

async function stopAll(paths, processes = readState(paths).processes) {
  for (const entry of processes) killTree(entry.pid);
  for (const child of active) killTree(child.pid);
  active.clear();
  try { stopPostgres(paths); } catch { /* keep the original failure visible */ }
  removeState(paths);
}

async function down(paths) {
  const state = readState(paths);
  for (const entry of state.processes || []) {
    process.stdout.write(`[dev-native] stopping ${entry.name} (${entry.pid})\n`);
    killTree(entry.pid);
  }
  try { stopPostgres(paths); } catch (error) {
    process.stdout.write(`[dev-native] PostgreSQL: ${error.message}\n`);
  }
  removeState(paths);
}

async function status(paths) {
  const state = readState(paths);
  if (!state.processes?.length) process.stdout.write("[dev-native] no processes recorded\n");
  else for (const entry of state.processes) process.stdout.write(`${entry.name}\t${entry.pid}\t${entry.log}\n`);
  const ports = nativePorts();
  for (const [name, port] of [["java", ports.java], ["runtime", ports.runtime], ["workbench", ports.workbench], ["web", ports.web], ["gateway", ports.gateway]]) {
    process.stdout.write(`[dev-native] ${name}: ${await portOpen(port) ? "listening" : "closed"} on 127.0.0.1:${port}\n`);
  }
  process.stdout.write(`[dev-native] PostgreSQL ${postgresRunning(paths) ? "running" : "stopped"}: ${paths.pgData}\n`);
}

function logs(paths, name) {
  if (name) {
    const file = join(paths.logs, `${name}.log`);
    if (!existsSync(file)) throw new Error(`No log for ${name}: ${file}`);
    process.stdout.write(readFileSync(file, "utf8"));
    return;
  }
  for (const file of ["java", "runtime", "workbench", "web", "gateway"]) {
    const pathname = join(paths.logs, `${file}.log`);
    if (existsSync(pathname)) process.stdout.write(`${file}: ${pathname}\n`);
  }
}

async function main() {
  const paths = nativePaths(ROOT);
  const command = process.argv[2] && !process.argv[2].startsWith("-") ? process.argv[2] : "up";
  const options = { skipRuntime: process.argv.includes("--skip-runtime") };
  if (command === "up") await up(paths, options);
  else if (command === "down") await down(paths);
  else if (command === "status") await status(paths);
  else if (command === "logs") logs(paths, process.argv[3]);
  else if (command === "setup") {
    const { spawnSync } = await import("node:child_process");
    const result = spawnSync(process.execPath, [join(ROOT, "scripts", "setup-native.mjs"), "--download"], {
      cwd: ROOT, stdio: "inherit", env: nativeEnvironment(ROOT),
    });
    if (result.status !== 0) process.exitCode = result.status ?? 1;
  } else {
    throw new Error(`Unknown native development command: ${command}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`[dev-native] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
