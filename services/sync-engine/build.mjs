import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildStamp,
  docker,
  imageBuildArgs,
  imageCacheArgs,
  imageLabels,
  parseOptions,
  readRevision,
  sourceIdentity,
  stagingDirectory,
} from "../../scripts/build-support.mjs";

const EXCLUDED_DIRS = new Set([
  ".git",
  ".pytest_cache",
  "__pycache__",
  "storage",
]);

function copyTree(source, destination) {
  cpSync(source, destination, {
    recursive: true,
    filter(src) {
      const name = src.split(/[\\/]/).pop();
      return !EXCLUDED_DIRS.has(name) && !name.endsWith(".pyc");
    },
  });
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = parseOptions(process.argv.slice(2), { "--arch": "value" });
const arch = args["--arch"];
const version = readRevision(readFileSync(join(root, "pom.xml"), "utf8"));
const stamp = buildStamp(version, sourceIdentity(root));
const context = stagingDirectory(root, "sync-engine", arch);

copyTree(join(root, "services/sync-engine/backend"), join(context, "backend"));

mkdirSync(join(context, "tools"), { recursive: true });
cpSync(join(root, "scripts/apt-install.sh"), join(context, "tools/apt-install.sh"));
for (const name of ["LICENSE", "NOTICE"]) {
  cpSync(join(root, name), join(context, name));
}

const dockerfile = join(root, "services/sync-engine/backend/Dockerfile");
docker([
  "buildx",
  "build",
  "--provenance=false",
  "--platform",
  `linux/${arch}`,
  "--load",
  ...imageCacheArgs(),
  ...imageBuildArgs(),
  ...imageLabels("ontoplato-sync-engine", version, stamp),
  "-t",
  `ontoplato-sync-engine:${stamp}-${arch}`,
  "-t",
  `ontoplato-sync-engine:deploy-${arch}`,
  "-f",
  dockerfile,
  context,
]);
