import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { nativeRuntimeEnvironment } from "./dev-native.mjs";
import {
  nativeEnvironment,
  nativePaths,
  pgvectorInstalled,
} from "./native-tools.mjs";

test("native environment keeps callbacks, tokens and engine paths on the host", (t) => {
  const root = mkdtempSync(join(tmpdir(), "native-runtime-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, ".env"), "POSTGRES_USER=fixture\nPOSTGRES_PASSWORD=private\n");
  const environment = nativeRuntimeEnvironment({}, root);
  assert.equal(environment.AGENT_RUNTIME_CALLBACK_URL, "http://127.0.0.1:3000");
  assert.equal(environment.ONTOMATO_QUERY_CALLBACK_URL, "http://127.0.0.1:18087");
  assert.equal(environment.AGENT_RUNTIME_SANDBOX, "host");
  assert.equal(environment.NODE_ENV, "development");
  for (const provider of JSON.parse(environment.AGENT_CHANNEL_PROVIDERS)) {
    assert.match(provider.url, /^http:\/\/127\.0\.0\.1:/u);
  }
});

test("project paths stay under .build and data and local environment is isolated", (t) => {
  const root = mkdtempSync(join(tmpdir(), "native-paths-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const paths = nativePaths(root);
  for (const pathname of [paths.tools, paths.cache, paths.pgData, paths.logs, paths.enginesDirectory]) {
    assert.equal(relative(root, pathname).startsWith(".."), false);
  }
  const environment = nativeEnvironment(root, { Path: "C:\\Windows" });
  assert.equal(environment.JAVA_HOME, paths.jdkDirectory);
  assert.equal(environment.PGDATA, paths.pgData);
  assert.equal(environment.ONTOMATO_ENGINE_ROOT, paths.enginesDirectory);
  assert.equal(environment.AGENT_RUNTIME_PYTHON, paths.venvPython);
  assert.match(environment.MAVEN_USER_HOME, /maven-home$/u);
});

test("detects a pgvector drop-in without requiring a system install", (t) => {
  const root = mkdtempSync(join(tmpdir(), "native-vector-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const paths = nativePaths(root);
  assert.equal(pgvectorInstalled(paths), false);
  mkdirSync(paths.pgLib, { recursive: true });
  mkdirSync(paths.pgShare, { recursive: true });
  writeFileSync(join(paths.pgShare, "vector.control"), "comment = 'vector'\n");
  assert.equal(pgvectorInstalled(paths), false);
  writeFileSync(join(paths.pgLib, "vector.dll"), "fixture");
  assert.equal(pgvectorInstalled(paths), true);
});
