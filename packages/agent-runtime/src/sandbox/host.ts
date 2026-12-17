// Development-only session process space. It deliberately has no UID switch, mount namespace,
// nsjail, egress relay or seccomp: the engine runs as the developer's user in project-owned
// directories. Production must keep using the sandbox implementation in ./launch.
import { spawn, type ChildProcess } from "node:child_process";
import { lstat, mkdir, readlink, rm, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough, type Duplex, type Readable, type Writable } from "node:stream";
import type { HarnessProcess, HarnessSandbox } from "../adapters/contract";
import { hostEnginePath } from "../native-paths";
import type { SessionEngineSandboxFactory } from "../session-engines";
import type { RuntimeStore } from "../store";
import { workspaceDirectory } from "../workspaces";
import type { OpenSessionSandbox } from "./launch";

async function exists(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function prepareWork(work: string, projectTree: string | undefined) {
  const existing = await exists(work);
  if (existing?.isSymbolicLink()) {
    const target = await readlink(work);
    if (projectTree && target === projectTree) return;
    await unlink(work);
  } else if (existing && projectTree) {
    // A session may have been opened before its project tree existed. The directory is
    // session-scoped scratch, so replacing it is safe in development.
    await rm(work, { recursive: true, force: true });
  }
  if (projectTree) {
    await rm(work, { recursive: true, force: true });
    await symlink(projectTree, work, process.platform === "win32" ? "junction" : "dir");
  } else {
    await mkdir(work, { recursive: true });
  }
}

function killTree(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore", windowsHide: true,
    }).unref();
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

export function createHostSessionSandboxFactory(
  _store: RuntimeStore,
  root: string,
): SessionEngineSandboxFactory {
  return async ({ scope, sessionDirectory, workspaceId, skills, gatewayUrl, callback }) => {
    const workspace = join(sessionDirectory, "workspace");
    const state = join(sessionDirectory, "native");
    const home = join(workspace, "home");
    const temporary = join(workspace, "tmp");
    const outputs = join(workspace, "outputs");
    const work = join(workspace, "work");
    await Promise.all([
      mkdir(workspace, { recursive: true }),
      mkdir(state, { recursive: true }),
      mkdir(home, { recursive: true }),
      mkdir(temporary, { recursive: true }),
      mkdir(outputs, { recursive: true }),
    ]);
    const projectTree = workspaceId
      ? join(workspaceDirectory(root, scope, workspaceId), "tree")
      : undefined;
    await prepareWork(work, projectTree);

    const directories = {
      workspace,
      state,
      skills: skills.map(({ name, directory }) => ({ name, directory })),
    };
    let child: ChildProcess | undefined;
    let killed = false;
    let stopped: Promise<void> | undefined;
    const gateway = gatewayUrl.replace(/\/+$/, "");

    return {
      directories,
      hostWorkspace: workspace,
      hostState: state,
      // Engines speak the OpenAI-compatible API under /v1; the lease URL is the bare origin.
      gatewayBaseUrl: gateway.endsWith("/v1") ? gateway : `${gateway}/v1`,
      callbackBaseUrl: `http://${callback.host}:${callback.port}`,
      spawn(command, args, env) {
        if (child || stopped) throw new Error("Open one engine per session sandbox");
        const windows = process.platform === "win32";
        const executable = hostEnginePath(command);
        const translated = args.map((arg) => hostEnginePath(arg));
        // Windows cannot pass an extra inherited descriptor, so this stream is a placeholder that is
        // not connected to the child. Only pi, which opens a loopback bridge instead, is supported
        // in the host sandbox; any engine that writes to fd 3 would hang silently.
        const channel = windows ? new PassThrough() : undefined;
        const execution = spawn(executable, translated, {
          cwd: workspace,
          env: {
            ...process.env,
            ...env,
            HOME: home,
            TEMP: temporary,
            TMP: temporary,
            PYTHONDONTWRITEBYTECODE: "1",
            OPENBLAS_NUM_THREADS: "1",
            OMP_NUM_THREADS: "1",
            ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          },
          stdio: windows
            ? ["pipe", "pipe", "pipe"]
            : ["pipe", "pipe", "pipe", "pipe"],
          windowsHide: true,
        });
        child = execution;
        const exited = new Promise<number | null>((resolve, reject) => {
          execution.once("error", reject);
          execution.once("close", (code) => resolve(killed || (code !== null && code < 0) ? null : code));
        });
        const handle: HarnessProcess = {
          stdin: execution.stdin as Writable,
          stdout: execution.stdout as Readable,
          stderr: execution.stderr as Readable,
          channel: (channel ?? execution.stdio[3]) as Duplex,
          exited,
          kill() {
            killed = true;
            killTree(execution);
          },
        };
        return handle;
      },
      stop() {
        return (stopped ??= (async () => {
          if (child) {
            killed = true;
            killTree(child);
            try { await new Promise<void>((resolve) => {
              if (child?.exitCode !== null) return resolve();
              child?.once("close", () => resolve());
              setTimeout(resolve, 10_000).unref();
            }); } catch { /* best effort for development */ }
          }
          const link = await exists(work);
          if (link?.isSymbolicLink()) await unlink(work).catch(() => {});
        })());
      },
    };
  };
}

export type HostSessionSandbox = HarnessSandbox & OpenSessionSandbox;
