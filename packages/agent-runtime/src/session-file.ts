import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { chmod, lstat, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { sessionFileDirectory } from "@ontomato/contracts/session-file";
import { RuntimeError } from "./errors";
import { chmodBestEffort } from "./native-paths";

async function ensureDirectory(directory: string, mode: number, unavailable: () => RuntimeError) {
  try {
    await mkdir(directory, { recursive: true, mode });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== "ENOTDIR" && code !== "EEXIST") throw error;
    throw unavailable();
  }
}

/** A directory a sandbox worker can read but neither placed nor can change: created by the host, owned by it, not group or world writable. */
export const isHostOwnedDirectory = (stat: Stats) => {
  if (!stat.isDirectory()) return false;
  const uid = process.getuid?.();
  if (uid !== undefined && stat.uid !== uid) return false;
  return process.platform === "win32" || (stat.mode & 0o022) === 0;
};

/**
 * Creates `<workspace>/<name>` as a host-owned directory. A sandbox worker can write in the workspace,
 * so anything it put at that name first (a link, a file, its own directory) is refused.
 */
export async function hostOwnedDirectory(workspace: string, name: string, code: string) {
  const unavailable = () => new RuntimeError(409, code, `The ${name} directory is unavailable`);
  await ensureDirectory(workspace, 0o700, unavailable);
  if (!(await lstat(workspace)).isDirectory()) throw unavailable();
  const directory = path.join(workspace, name);
  await ensureDirectory(directory, 0o755, unavailable);
  if (!isHostOwnedDirectory(await lstat(directory))) throw unavailable();
  await chmod(directory, 0o755);
  return directory;
}

export async function stageSessionFile(workspace: string, bytes: Buffer) {
  const directory = await hostOwnedDirectory(workspace, sessionFileDirectory, "SESSION_FILE_DIRECTORY_UNAVAILABLE");
  const name = randomUUID();
  const file = path.join(directory, name);
  await writeFile(file, bytes, { flag: "wx", mode: process.platform === "win32" ? 0o644 : 0o444 });
  await chmodBestEffort(file, 0o444);
  return { path: `${sessionFileDirectory}/${name}` };
}
