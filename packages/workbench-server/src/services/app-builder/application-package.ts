import { createHash } from "node:crypto";
import AdmZip from "adm-zip";
import { z } from "zod";
import type { ApplicationRelocationPlan } from "@ontomato/contracts/application-catalogue";
import { createPlatformErrorBody } from "@ontomato/contracts/error-body";
import { workspaceFileSchema, WORKSPACE_FILE_BYTES, WORKSPACE_TOTAL_BYTES, type WorkspaceFile } from "@ontomato/contracts/workspaces";
import { extractPanelReferenceEdges, extractProjectionReferenceEdges, type ReferenceTargetKind } from "@ontomato/contracts/product-reference-edges";
import { isApplicationAssetSourcePath } from "@ontomato/contracts/application-assets";
import { tForLocale } from "../../i18n";
import { HttpError } from "../../utils/errors";
import { decodeWorkspaceFileBytes } from "../application-assets/validate";
import { parseApplicationSource, serializeApplicationSource, isManagedApplicationSourcePath, detectConflictMarkers, type ParsedApplicationSource } from "./source-codec";

const manifestPath = "ontoplato-package.json";
const fileEntry = z.object({ path: workspaceFileSchema.shape.path, sha256: z.string().regex(/^[a-f0-9]{64}$/), size: z.number().int().nonnegative() }).strict();
const dependencySchema = z.object({ kind: z.string(), id: z.string() }).strict();
const packageManifest = z.object({
  format: z.literal("ontoplato-application"), version: z.literal(1),
  name: z.string().min(1).max(200),
  sdk: z.object({ version: z.string(), executionContext: z.number(), hostTransport: z.number(), messageBridge: z.number() }).strict(),
  files: z.array(fileEntry).min(1).max(2000),
  dependencies: z.array(dependencySchema),
}).strict();
export type PackageSdk = z.infer<typeof packageManifest>["sdk"];
export type PackageSource = Extract<ParsedApplicationSource, { kind: "panel-app" }>;
export interface PackageDependency { kind: ReferenceTargetKind; id: string }
export interface InspectedApplicationPackage { manifest: z.infer<typeof packageManifest>; files: WorkspaceFile[]; source: PackageSource; dependencies: PackageDependency[] }
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const managed = (name: string) => isManagedApplicationSourcePath(name) || isApplicationAssetSourcePath(name);

function packageRefusal(
  locale: string | undefined,
  code: string,
  key: string,
  params?: Record<string, string | number>,
  detail?: string,
): never {
  const message = tForLocale(locale, `panels.appBuilder.${key}`, params);
  throw new HttpError(400, message, code, params, {
    localized: true,
    ...(params && Object.keys(params).length > 0 ? { params } : {}),
    ...(detail ? { technicalDetail: detail } : {}),
    problem: createPlatformErrorBody({
      code,
      message,
      ...(params && Object.keys(params).length > 0 ? { params } : {}),
      ...(detail ? { detail } : {}),
    }),
  });
}

export function packageDependencies(source: PackageSource): PackageDependency[] {
  const included = new Set([...source.panels.map(row => `PANEL:${row.id}`), ...source.projections.map(row => `PROJECTION:${row.id}`)]);
  const dependencies = new Map<string, PackageDependency>();
  const add = (kind: ReferenceTargetKind, id: string) => {
    if (!included.has(`${kind}:${id}`)) dependencies.set(`${kind}:${id}`, { kind, id });
  };
  for (const id of source.application.delivery?.packages ?? []) add("COMPONENT", id);
  if (source.application.framePanelId) add("PANEL", source.application.framePanelId);
  for (const use of source.application.panelUses) {
    if ("panelId" in use) add("PANEL", use.panelId);
    if (use.defaultAgent) add("AGENT", use.defaultAgent.kind === "id" ? use.defaultAgent.id : `preset:${use.defaultAgent.agentKind}`);
  }
  for (const panel of source.panels) for (const edge of extractPanelReferenceEdges(panel.input)) add(edge.targetKind, edge.targetId);
  for (const projection of source.projections) for (const edge of extractProjectionReferenceEdges(projection.input)) add(edge.targetKind, edge.targetId);
  for (const id of source.application.delivery?.panels ?? []) add("PANEL", id);
  for (const id of source.application.delivery?.projections ?? []) add("PROJECTION", id);
  for (const id of source.application.delivery?.agents ?? []) add("AGENT", id);
  for (const skill of source.application.delivery?.skills ?? []) add("SKILL", typeof skill === "string" ? skill : JSON.stringify(skill));
  return [...dependencies.values()].sort((a, b) => `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`));
}

function sourceOf(files: WorkspaceFile[], locale?: string): PackageSource {
  if (detectConflictMarkers(files).length) {
    packageRefusal(locale, "APPLICATION_PACKAGE_CONFLICTS", "packageConflicts");
  }
  const source = parseApplicationSource(files, locale);
  if (source.kind !== "panel-app") {
    packageRefusal(locale, "APPLICATION_PACKAGE_INCOMPLETE_SOURCE", "packageIncompleteSource");
  }
  const app = source as PackageSource;
  const ids = [...app.panels.map(row => row.id), ...app.projections.map(row => row.id)];
  if (new Set(ids).size !== ids.length) {
    packageRefusal(locale, "APPLICATION_PACKAGE_DUPLICATE_IDS", "packageDuplicateIds");
  }
  return app;
}

export function createApplicationPackage(name: string, files: WorkspaceFile[], sdk: PackageSdk, locale?: string): Buffer {
  const selected = files.filter(file => managed(file.path));
  if (new Set(selected.map(file => file.path)).size !== selected.length) {
    packageRefusal(locale, "APPLICATION_PACKAGE_DUPLICATE_PATHS", "packageDuplicatePaths");
  }
  for (const file of selected) workspaceFileSchema.parse(file);
  const source = sourceOf(selected, locale);
  const archive = new AdmZip();
  let size = 0;
  const entries = selected.map(file => {
    const bytes = decodeWorkspaceFileBytes(file);
    size += bytes.length;
    if (bytes.length > WORKSPACE_FILE_BYTES) {
      packageRefusal(locale, "APPLICATION_PACKAGE_FILE_TOO_LARGE", "packageFileTooLarge");
    }
    if (size > WORKSPACE_TOTAL_BYTES) {
      packageRefusal(locale, "APPLICATION_PACKAGE_TOO_LARGE", "packageTooLarge");
    }
    archive.addFile(file.path, bytes);
    return { path: file.path, size: bytes.length, sha256: digest(bytes) };
  });
  const manifestBytes = Buffer.from(JSON.stringify(packageManifest.parse({ format: "ontoplato-application", version: 1, name, sdk, files: entries, dependencies: packageDependencies(source) }), null, 2));
  if (size + manifestBytes.length > WORKSPACE_TOTAL_BYTES) {
    packageRefusal(locale, "APPLICATION_PACKAGE_TOO_LARGE", "packageTooLarge");
  }
  archive.addFile(manifestPath, manifestBytes);
  const result = archive.toBuffer();
  if (result.length > WORKSPACE_TOTAL_BYTES) {
    packageRefusal(locale, "APPLICATION_PACKAGE_TOO_LARGE", "packageTooLarge");
  }
  return result;
}

export function inspectApplicationPackage(bytes: Buffer, sdk: PackageSdk, locale?: string): InspectedApplicationPackage {
  if (bytes.length > WORKSPACE_TOTAL_BYTES) {
    packageRefusal(locale, "APPLICATION_PACKAGE_TOO_LARGE", "packageTooLarge");
  }
  try {
    const zip = new AdmZip(bytes);
    const entries = zip.getEntries();
    if (entries.length > 2001) {
      packageRefusal(locale, "APPLICATION_PACKAGE_TOO_MANY_FILES", "packageTooManyFiles");
    }
    const seen = new Set<string>();
    let total = 0;
    for (const entry of entries) {
      if (entry.isDirectory || seen.has(entry.entryName)) {
        packageRefusal(locale, "APPLICATION_PACKAGE_DUPLICATE_PATHS", "packageDuplicatePaths");
      }
      if (entry.entryName !== manifestPath && !managed(entry.entryName)) {
        packageRefusal(locale, "APPLICATION_PACKAGE_UNSUPPORTED_FILE", "packageUnsupportedFile", { path: entry.entryName });
      }
      workspaceFileSchema.shape.path.parse(entry.entryName);
      if (entry.header.size > WORKSPACE_FILE_BYTES) {
        packageRefusal(locale, "APPLICATION_PACKAGE_FILE_TOO_LARGE", "packageFileTooLarge");
      }
      total += entry.header.size;
      if (total > WORKSPACE_TOTAL_BYTES) {
        packageRefusal(locale, "APPLICATION_PACKAGE_TOO_LARGE", "packageTooLarge");
      }
      if (((entry.attr >>> 16) & 0xf000) === 0xa000) {
        packageRefusal(locale, "APPLICATION_PACKAGE_SYMLINK_FORBIDDEN", "packageSymlinkForbidden");
      }
      seen.add(entry.entryName);
    }
    const manifestEntry = zip.getEntry(manifestPath);
    if (!manifestEntry) {
      packageRefusal(locale, "APPLICATION_PACKAGE_MANIFEST_MISSING", "packageManifestMissing");
    }
    const manifest = packageManifest.parse(JSON.parse(manifestEntry!.getData().toString("utf8")));
    for (const key of ["executionContext", "hostTransport", "messageBridge"] as const) {
      if (manifest.sdk[key] !== sdk[key]) {
        packageRefusal(locale, "APPLICATION_PACKAGE_INCOMPATIBLE_SDK", "packageIncompatibleSdk", { protocol: key });
      }
    }
    if (new Set(manifest.files.map(file => file.path)).size !== manifest.files.length || manifest.files.length + 1 !== entries.length) {
      packageRefusal(locale, "APPLICATION_PACKAGE_INVENTORY_MISMATCH", "packageInventoryMismatch");
    }
    const files: WorkspaceFile[] = manifest.files.map(file => {
      const entry = zip.getEntry(file.path);
      if (!entry || !managed(file.path)) {
        packageRefusal(locale, "APPLICATION_PACKAGE_UNSUPPORTED_FILE", "packageUnsupportedFile", { path: file.path });
      }
      const content = entry!.getData();
      if (content.length !== file.size || digest(content) !== file.sha256) {
        packageRefusal(locale, "APPLICATION_PACKAGE_CHECKSUM_MISMATCH", "packageChecksumMismatch", { path: file.path });
      }
      return { path: file.path, encoding: "base64", content: content.toString("base64") };
    });
    const source = sourceOf(files, locale);
    const dependencies = packageDependencies(source);
    if (JSON.stringify(manifest.dependencies) !== JSON.stringify(dependencies)) {
      packageRefusal(locale, "APPLICATION_PACKAGE_DEPENDENCIES_MISMATCH", "packageDependenciesMismatch");
    }
    return { manifest, files, source, dependencies };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    const rawDetail = error instanceof Error ? error.message : String(error);
    return packageRefusal(locale, "APPLICATION_PACKAGE_INVALID", "packageInvalid", undefined, rawDetail);
  }
}

/**
 * Applies the owner-computed relocation plan (from Java `ApplicationRelocation`) to package source files,
 * rewriting embedded ID/route references in panel/projection definitions and setting private visibility defaults.
 */
export function applyPackageRelocation(
  source: PackageSource,
  appId: string,
  plan: ApplicationRelocationPlan,
): WorkspaceFile[] {
  const ids = new Map<string, string>([
    ...Object.entries(plan.panelIdMap),
    ...Object.entries(plan.projectionIdMap),
  ]);
  const paths = Object.entries(plan.pathMap).sort((a, b) => b[0].length - a[0].length);

  const rewriteString = (value: string): string => {
    if (ids.has(value)) return ids.get(value)!;
    for (const [before, after] of paths) {
      if (value === before || value.startsWith(`${before}?`) || value.startsWith(`${before}#`)) {
        return after + value.slice(before.length);
      }
    }
    return value;
  };
  const rewrite = (value: unknown): any => Array.isArray(value)
    ? value.map(rewrite)
    : value && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewrite(item)]))
      : typeof value === "string"
        ? rewriteString(value)
        : value;
  const rewriteCode = (value: string) => value.replace(/(["'`])([^"'`\n]+)\1/g, (match, quote: string, content: string) => {
    const next = rewriteString(content);
    return next === content ? match : `${quote}${next}${quote}`;
  });

  const relocatedUsesById = new Map(plan.panelUses.map(use => [use.id, use]));
  const application = {
    ...source.application,
    entry: plan.entry,
    initialOpenEntryIds: plan.initialOpenEntryIds,
    ...(plan.framePanelId ? { framePanelId: plan.framePanelId } : {}),
    ...(plan.delivery ? { delivery: plan.delivery } : {}),
    panelUses: source.application.panelUses.map(use => {
      const relocated = relocatedUsesById.get(use.id);
      if (!relocated) throw new Error(`Missing relocated entry '${use.id}' in relocation plan`);
      return {
        ...use,
        ...("inputs" in use && use.inputs !== undefined ? { inputs: rewrite(use.inputs) } : {}),
        pageKey: relocated.pageKey,
        path: relocated.path,
        ...("panelId" in relocated ? { panelId: relocated.panelId } : {}),
      };
    }),
  };

  const panels = source.panels.map(row => {
    const nextId = plan.panelIdMap[row.id];
    if (!nextId) throw new Error(`Missing relocated panel ID for '${row.id}' in relocation plan`);
    const input = rewrite(row.input);
    input.visibility = "private";
    for (const key of ["html", "module", "style"] as const) {
      if (input.content[key]) input.content[key] = rewriteCode(input.content[key]);
    }
    return { id: nextId, revision: 0, input };
  });
  const projections = source.projections.map(row => {
    const nextId = plan.projectionIdMap[row.id];
    if (!nextId) throw new Error(`Missing relocated projection ID for '${row.id}' in relocation plan`);
    return { id: nextId, revision: 0, input: { ...rewrite(row.input), visibility: "private" } };
  });

  return serializeApplicationSource({ kind: "panel", appId, application, panels, projections, assets: source.assets });
}
