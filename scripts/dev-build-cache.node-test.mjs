import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildOutputsReusable,
  fingerprintBuildInputs,
  forgetBuildOutputs,
  recordBuildOutputs,
} from "./dev-build-cache.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "dev-build-cache-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.js"), "a");
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(join(root, "dist/out.js"), "built");
  return root;
}

test("fingerprints ignore generated and dependency directories", (t) => {
  const root = fixture(t);
  const before = fingerprintBuildInputs(root, ["src"]);
  mkdirSync(join(root, "src/node_modules/pkg"), { recursive: true });
  writeFileSync(join(root, "src/node_modules/pkg/index.js"), "dependency");
  mkdirSync(join(root, "src/dist"), { recursive: true });
  writeFileSync(join(root, "src/dist/generated.js"), "generated");
  assert.equal(fingerprintBuildInputs(root, ["src"]), before);
});

test("fingerprints change when an input is added, resized or modified later", (t) => {
  const root = fixture(t);
  const before = fingerprintBuildInputs(root, ["src"]);
  writeFileSync(join(root, "src/b.js"), "b");
  const added = fingerprintBuildInputs(root, ["src"]);
  assert.notEqual(added, before);

  const later = new Date(Date.now() + 5000);
  utimesSync(join(root, "src/a.js"), later, later);
  const touched = fingerprintBuildInputs(root, ["src"]);
  assert.notEqual(touched, added);

  writeFileSync(join(root, "src/a.js"), "changed-size");
  assert.notEqual(fingerprintBuildInputs(root, ["src"]), touched);
});

test("recorded outputs are reused only for the same inputs and present outputs", (t) => {
  const root = fixture(t);
  const fingerprint = fingerprintBuildInputs(root, ["src"]);
  const options = { root, name: "panels", fingerprint, outputs: ["dist/out.js"] };
  assert.equal(buildOutputsReusable(options), false);
  recordBuildOutputs({ root, name: "panels", fingerprint });
  assert.equal(buildOutputsReusable(options), true);
  assert.equal(buildOutputsReusable({ ...options, outputs: ["dist/missing.js"] }), false);
  assert.equal(buildOutputsReusable({ ...options, fingerprint: "other" }), false);
  rmSync(join(root, "dist/out.js"));
  assert.equal(buildOutputsReusable(options), false);
});

test("forgetting a stamp forces the next build to run", (t) => {
  const root = fixture(t);
  const fingerprint = fingerprintBuildInputs(root, ["src"]);
  const options = { root, name: "panels", fingerprint, outputs: ["dist/out.js"] };
  recordBuildOutputs({ root, name: "panels", fingerprint });
  assert.equal(buildOutputsReusable(options), true);
  forgetBuildOutputs({ root, name: "panels" });
  assert.equal(buildOutputsReusable(options), false);
  forgetBuildOutputs({ root, name: "missing" });
});

test("a corrupt cache stamp is ignored instead of failing the build", (t) => {
  const root = fixture(t);
  const fingerprint = fingerprintBuildInputs(root, ["src"]);
  mkdirSync(join(root, ".build/dev-native/build-cache"), { recursive: true });
  writeFileSync(join(root, ".build/dev-native/build-cache/panels.json"), "{not json");
  assert.equal(buildOutputsReusable({
    root, name: "panels", fingerprint, outputs: ["dist/out.js"],
  }), false);
});
