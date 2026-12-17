import { mkdir, lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { codeLimitsSchema } from "@ontomato/contracts/agent-runtime-code";
import { createHostSessionSandboxFactory } from "../sandbox/host";
import type { RuntimeStore } from "../store";
import { workspaceDirectory } from "../workspaces";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("host session sandbox", () => {
  it("prepares real directories, mounts the project and starts a host process", async () => {
    const root = await mkdtemp(join(tmpdir(), "host-sandbox-"));
    roots.push(root);
    const scope = { hostId: "host", domainId: "domain" };
    const workspaceId = "workspace";
    const tree = join(workspaceDirectory(root, scope, workspaceId), "tree");
    await mkdir(tree, { recursive: true });
    const sessionDirectory = join(root, "sessions", "one");
    const factory = createHostSessionSandboxFactory({} as RuntimeStore, root);
    const sandbox = await factory({
      scope, sessionId: "session-one", sessionDirectory, workspaceId, skills: [],
      limits: codeLimitsSchema.parse({}),
      gatewayUrl: "http://127.0.0.1:4100",
      callback: { host: "127.0.0.1", port: 3000 },
    });

    expect(sandbox.directories.workspace).toBe(join(sessionDirectory, "workspace"));
    expect(sandbox.hostState).toBe(join(sessionDirectory, "native"));
    expect(sandbox.gatewayBaseUrl).toBe("http://127.0.0.1:4100/v1");
    expect(sandbox.callbackBaseUrl).toBe("http://127.0.0.1:3000");
    expect((await lstat(join(sessionDirectory, "workspace", "work"))).isSymbolicLink()).toBe(true);

    const engine = sandbox.spawn("/usr/local/bin/node", ["-e", "process.stdout.write('host-ok')"], {});
    let output = "";
    engine.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    expect(await engine.exited).toBe(0);
    expect(output).toBe("host-ok");
    await sandbox.stop();
    await expect(lstat(join(sessionDirectory, "workspace", "work"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
