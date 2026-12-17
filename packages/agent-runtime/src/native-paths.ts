import { chmod } from "node:fs/promises";
import path from "node:path";

/** True when host commands should be translated from their production Linux locations. */
export function hostSandboxEnabled(environment = process.env) {
  return environment.AGENT_RUNTIME_SANDBOX === "host";
}

export function engineRoot(environment = process.env) {
  const configured = environment.ONTOMATO_ENGINE_ROOT;
  return configured ? path.resolve(configured) : undefined;
}

/** Production keeps its image paths; a project-owned development tree can override them. */
export function piProgram(environment = process.env) {
  const root = engineRoot(environment);
  return root
    ? path.join(root, "ontomato-pi", "import.mjs")
    : "/usr/local/lib/ontomato-pi/import.mjs";
}

/** Translate a production engine path to the project-owned staging tree when configured. */
export function hostEnginePath(value: string, environment = process.env) {
  if (value === "/usr/local/bin/node") return process.execPath;
  if (value === "/usr/local/bin/python3") return environment.AGENT_RUNTIME_PYTHON || "python";
  const root = engineRoot(environment);
  if (!root) return value;
  const prefix = "/usr/local/lib/";
  if (value.startsWith(prefix)) return path.join(root, value.slice(prefix.length));
  return value;
}

/** Git Bash accepts /c/... drive paths even when the child process receives Windows paths. */
export function toGitBashPath(value: string) {
  if (process.platform !== "win32") return value;
  const drive = /^([A-Za-z]):[\\/](.*)$/u.exec(value);
  if (drive) return `/${drive[1].toLowerCase()}/${drive[2].replaceAll("\\", "/")}`;
  if (value.startsWith("\\\\")) return `//${value.slice(2).replaceAll("\\", "/")}`;
  return value.replaceAll("\\", "/");
}

/** Windows maps chmod to the read-only bit; tightening modes can make later replacement fail. */
export async function chmodBestEffort(target: string, mode: number) {
  // On Windows there is no execute bit and clearing the write bit is the read-only attribute.
  // Read-only files are a poor fit for a developer workspace because the next replacement fails
  // with EPERM; keep them writable in the host sandbox.
  if (process.platform === "win32" && (mode & 0o222) === 0) return;
  try {
    await chmod(target, mode);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (process.platform === "win32" && ["EPERM", "EACCES", "ENOTSUP", "EINVAL"].includes(code ?? "")) return;
    throw error;
  }
}
