import { hostSandboxEnabled } from "@ontomato/agent-runtime/native-paths";
import {
  createHostSessionSandboxFactory,
  createSessionEngineSandboxFactory,
} from "@ontomato/agent-runtime/sandbox";
import { startAgentRuntime } from "./application.js";

const requestedSandbox = process.env.AGENT_RUNTIME_SANDBOX;
const hostSandbox = hostSandboxEnabled();
if (hostSandbox) {
  process.stderr.write(
    "[agent-runtime] WARNING: AGENT_RUNTIME_SANDBOX=host disables the isolated sandbox " +
    "(no namespace, UID isolation, egress relay or seccomp). Use it for local development only.\n",
  );
} else if (requestedSandbox) {
  process.stderr.write(
    `[agent-runtime] WARNING: unknown AGENT_RUNTIME_SANDBOX=${requestedSandbox}; ` +
    "falling back to the isolated engine sandbox.\n",
  );
}
await startAgentRuntime(hostSandbox ? createHostSessionSandboxFactory : createSessionEngineSandboxFactory);
