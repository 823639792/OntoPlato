// Native Windows development orchestrator. It replaces dev:up without Docker:
// project-owned PostgreSQL, Java, agent-runtime, Workbench, Vite and the local gateway run as
// ordinary child processes. State and logs stay under .build; database data stays under data/.
import { spawn, spawnSync } from "node:child_process";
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
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 15_000 });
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

async function waitForPort(port, label, timeout = 300_000, shouldStop = () => false) {
  const deadline = Date.now() + timeout;
  while (!shouldStop() && Date.now() < deadline) {
    if (await portOpen(port)) return;
    await sleep(200);
  }
  if (shouldStop()) throw new Error(`${label} startup cancelled`);
  throw new Error(`${label} did not listen on 127.0.0.1:${port} within ${timeout / 1000}s`);
}

async function waitForHealth(url, label, timeout = 300_000, shouldStop = () => false) {
  const deadline = Date.now() + timeout;
  while (!shouldStop() && Date.now() < deadline) {
    try {
      const response = await fetch(new URL("/health", url), { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch { /* still starting */ }
    await sleep(300);
  }
  if (shouldStop()) throw new Error(`${label} startup cancelled`);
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

function appendNodeOption(value, option) {
  const current = typeof value === "string" ? value.trim() : "";
  if (current.split(/\s+/u).includes(option)) return current;
  return current ? `${current} ${option}` : option;
}

function workbenchCrashLog(paths) {
  return join(paths.root, ".build", "dev-native", "workbench-crash.log");
}

function startWorkbench(paths, env) {
  const settings = configuration("server", PRODUCT, env);
  return spawnTool("workbench", paths, settings.cwd, settings.tool, settings.args, {
    ...settings.env,
    // Print "Thrown at" frames for uncaught non-Error values as well.
    NODE_OPTIONS: appendNodeOption(settings.env.NODE_OPTIONS, "--trace-uncaught"),
    WORKBENCH_CRASH_LOG: workbenchCrashLog(paths),
  });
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

async function responds(url, timeout = 1500) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    await response.body?.cancel().catch(() => {});
    return response.ok;
  } catch {
    return false;
  }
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
  try { rmSync(workbenchCrashLog(paths), { force: true }); } catch { /* keep the previous crash log if it cannot be removed */ }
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

  const stopping = { value: false };
  const services = new Map();
  const stateSnapshot = () => [...services.values()]
    .filter((service) => service.child?.pid)
    .map((service) => ({ name: service.name, pid: service.child.pid, log: service.log }));
  const saveState = () => writeState(paths, stateSnapshot());

  function launch(service) {
    service.launchedAt = Date.now();
    const started = service.start();
    service.generation = (service.generation ?? 0) + 1;
    service.child = started.child;
    service.log = started.log;
    const child = started.child;
    child.once("exit", (code, signal) => {
      if (service.child !== child || stopping.value) return;
      fail(service, `exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})`);
    });
    saveState();
    return service.generation;
  }

  function scheduleRestart(service) {
    if (stopping.value || service.restartTimer) return;
    const delay = Math.min(1000 * 2 ** Math.min(service.attempts, 5), 30_000);
    service.attempts += 1;
    process.stdout.write(`[dev-native] restarting ${service.name} in ${delay}ms (log ${service.log})\n`);
    service.restartTimer = setTimeout(() => {
      service.restartTimer = null;
      if (stopping.value) return;
      try { launch(service); }
      catch (error) {
        process.stderr.write(`[dev-native] failed to start ${service.name}: ${error instanceof Error ? error.message : String(error)}\n`);
        scheduleRestart(service);
        return;
      }
      waitHealthy(service);
    }, delay);
  }

  function fail(service, reason) {
    if (stopping.value) return;
    const child = service.child;
    service.healthy = false;
    service.failures = 0;
    service.unhealthySince = null;
    service.child = null;
    service.generation = (service.generation ?? 0) + 1;
    process.stdout.write(`[dev-native] ${service.name} ${reason}; restarting\n`);
    if (child?.pid) killTree(child.pid);
    saveState();
    scheduleRestart(service);
  }

  function waitServiceReady(service, generation, timeout = service.timeout) {
    return service.ready(
      () => stopping.value || service.generation !== generation,
      timeout,
    );
  }

  function waitHealthy(service) {
    const generation = service.generation;
    void waitServiceReady(service, generation).then(() => {
      if (stopping.value || service.generation !== generation || !service.child) return;
      service.healthy = true;
      service.failures = 0;
      service.unhealthySince = null;
      service.attempts = 0;
      saveState();
      process.stdout.write(`[dev-native] ${service.name} is ready again (pid ${service.child.pid})\n`);
    }).catch(() => {
      if (stopping.value || service.generation !== generation) return;
      fail(service, `did not become ready within ${service.timeout / 1000}s`);
    });
  }

  function register(name, start, ready, check, timeout, grace = timeout, unhealthyGrace = 30_000) {
    const service = { name, start, ready, check, timeout, grace, unhealthyGrace, healthy: false, failures: 0, unhealthySince: null, attempts: 0, polling: false, restartTimer: null, child: null, log: null, generation: 0, launchedAt: 0 };
    services.set(name, service);
    return service;
  }

  async function waitForLaunchedChild(service, deadline) {
    while (!stopping.value && !service.child) {
      if (Date.now() >= deadline) {
        throw new Error(`${service.name} did not become ready within ${service.timeout / 1000}s`);
      }
      await sleep(100);
    }
    if (stopping.value) throw new Error(`${service.name} startup cancelled`);
  }

  async function startInitial(service) {
    const deadline = Date.now() + service.timeout;
    launch(service);
    for (;;) {
      const generation = service.generation;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`${service.name} did not become ready within ${service.timeout / 1000}s`);
      }
      try {
        await waitServiceReady(service, generation, remaining);
      } catch (error) {
        if (stopping.value) throw error;
        if (service.generation === generation) throw error;
        await waitForLaunchedChild(service, deadline);
        continue;
      }
      if (stopping.value) throw new Error(`${service.name} startup cancelled`);
      if (service.generation !== generation || !service.child) {
        await waitForLaunchedChild(service, deadline);
        continue;
      }
      service.healthy = true;
      service.failures = 0;
      service.unhealthySince = null;
      service.attempts = 0;
      saveState();
      return;
    }
  }

  const java = register(
    "java",
    () => startJava(paths, env),
    (shouldStop, timeout) => waitForHealth(`http://127.0.0.1:${ports.java}`, "Java data-engine", timeout, shouldStop),
    () => responds(`http://127.0.0.1:${ports.java}/health`),
    600_000,
  );
  const runtime = options.skipRuntime ? null : register(
    "runtime",
    () => startRuntime(paths, env),
    (shouldStop, timeout) => waitForHealth(`http://127.0.0.1:${ports.runtime}`, "agent-runtime", timeout, shouldStop),
    () => responds(`http://127.0.0.1:${ports.runtime}/health`),
    180_000,
  );
  const getWorkbench = () => register(
    "workbench",
    () => startWorkbench(paths, env),
    (shouldStop, timeout) => waitForWorkbench(`http://127.0.0.1:${ports.workbench}`, timeout, shouldStop),
    () => responds(`http://127.0.0.1:${ports.workbench}/api/health`),
    600_000,
    600_000,
    60_000,
  );
  const getWeb = () => register(
    "web",
    () => startWeb(paths, env),
    (shouldStop, timeout) => waitForPort(ports.web, "Vite", timeout, shouldStop),
    () => portOpen(ports.web),
    120_000,
  );
  const getGateway = () => register(
    "gateway",
    () => spawnLogged("gateway", paths, env.NODE, [join(ROOT, "scripts", "dev-gateway.mjs")], { cwd: ROOT, env }),
    (shouldStop, timeout) => waitForPort(ports.gateway, "Dev gateway", timeout, shouldStop),
    () => portOpen(ports.gateway),
    60_000,
  );

  const monitor = setInterval(() => {
    if (stopping.value) return;
    for (const service of services.values()) {
      if (!service.child || service.polling) continue;
      // A wrapper such as tsx watch can stay alive after its server child dies; start polling
      // even before first readiness once the service's startup grace has passed. Startup grace
      // defaults to the readiness timeout so a slow cold start is not killed by this monitor.
      if (!service.healthy && Date.now() - service.launchedAt < service.grace) continue;
      service.polling = true;
      const generation = service.generation;
      void service.check().then((ok) => {
        if (stopping.value || service.generation !== generation || !service.child) return;
        if (ok) {
          service.failures = 0;
          service.unhealthySince = null;
          return;
        }
        service.failures += 1;
        service.unhealthySince ??= Date.now();
        // Tolerate transient downtime such as a dev watcher reloading its server child.
        if (Date.now() - service.unhealthySince >= service.unhealthyGrace) {
          fail(service, `stopped responding to health checks for ${Math.round(service.unhealthyGrace / 1000)}s`);
        }
      }).catch(() => {}).finally(() => { service.polling = false; });
    }
  }, 2000);
  monitor.unref?.();

  const startedAt = Date.now();
  const secondsSince = (from = startedAt) => ((Date.now() - from) / 1000).toFixed(1);

  try {
    process.stdout.write("[dev-native] starting Java data-engine...\n");
    const javaStart = startInitial(java);
    // javaStart is awaited after the resource preparation; keep an early failure handled meanwhile.
    javaStart.catch(() => {});

    // Prepare generated Workbench resources while Java boots. Unchanged inputs are reused from
    // .build/dev-native/build-cache; the Apps SDK build is the slow part on a cold cache.
    const resourcesStarted = Date.now();
    process.stdout.write("[dev-native] preparing Workbench resources (skills, Apps SDK, built-in panels)...\n");
    const skillsBuilt = buildWorkbenchSkills(ROOT);
    const panelsBuilt = buildWorkbenchPanels(ROOT);
    process.stdout.write(
      `[dev-native] Workbench resources ${skillsBuilt || panelsBuilt ? "prepared" : "reused"} in ${secondsSince(resourcesStarted)}s\n`,
    );

    await javaStart;
    process.stdout.write(`[dev-native] Java data-engine ready in ${secondsSince()}s\n`);

    if (runtime) {
      process.stdout.write("[dev-native] starting agent-runtime...\n");
      await startInitial(runtime);
      process.stdout.write(`[dev-native] agent-runtime ready in ${secondsSince()}s\n`);
    }

    const workbench = getWorkbench();
    const web = getWeb();
    const gateway = getGateway();
    process.stdout.write("[dev-native] starting Workbench, Vite and gateway...\n");
    await Promise.all([
      startInitial(workbench),
      startInitial(web),
      startInitial(gateway),
    ]);
    process.stdout.write(`[dev-native] all services ready in ${secondsSince()}s\n`);

    saveState();
    process.stdout.write(`[dev-native] Browser: http://127.0.0.1:${ports.gateway}/\n`);
    process.stdout.write(`[dev-native] Logs: ${paths.logs}\n`);
    process.stdout.write("[dev-native] Press Ctrl-C to stop. Database data is retained.\n");
    await new Promise((done) => {
      const finish = () => done();
      process.once("SIGINT", finish);
      process.once("SIGTERM", finish);
    });
  } finally {
    stopping.value = true;
    if (monitor) clearInterval(monitor);
    for (const service of services.values()) {
      if (service.restartTimer) clearTimeout(service.restartTimer);
      service.restartTimer = null;
    }
    await stopAll(paths, stateSnapshot());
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
