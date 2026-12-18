import "./env";
import { installCrashDiagnostics } from "./crash-diagnostics";

// Install before loading server modules so startup failures are captured too.
installCrashDiagnostics({ file: process.env.WORKBENCH_CRASH_LOG || undefined });

const [{ createWorkbenchApp, startWorkbench }, { config }] = await Promise.all([
  import("@ontomato/workbench-server/http/create-app"),
  import("@ontomato/workbench-server/config/application"),
]);

const app = createWorkbenchApp();
await startWorkbench(app, config.port);
