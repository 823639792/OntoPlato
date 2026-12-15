import { createHash } from "node:crypto";
import {
  isApplicationAssetSourcePath,
  scanPanelContentAssetReferences,
  validateApplicationAssetBytes,
  validateApplicationSourceTotalSize,
  type ApplicationAssetManifest,
} from "@ontomato/contracts/application-assets";
import type { WorkspaceFile } from "@ontomato/contracts/workspaces";
import { tForLocale } from "../../i18n";
import { HttpError } from "../../utils/errors";
import type { ApplicationAssetRecord } from "./store";

export function decodeWorkspaceFileBytes(file: WorkspaceFile): Buffer {
  return file.encoding === "base64" ? Buffer.from(file.content, "base64") : Buffer.from(file.content, "utf8");
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Extracts and validates every `assets/**` file from a workspace source tree while enforcing
 * workspace single-file (8 MiB) and total-source (20 MiB) byte limits, allowed types, magic bytes,
 * and duplicate-path rejection.
 */
export function extractApplicationAssets(files: readonly WorkspaceFile[]): ApplicationAssetRecord[] {
  const decodedFiles: Array<{ file: WorkspaceFile; bytes: Buffer }> = [];
  const seenPaths = new Set<string>();
  for (const file of files) {
    if (seenPaths.has(file.path)) {
      throw new HttpError(400, `Duplicate file path '${file.path}' in application source`, "DUPLICATE_SOURCE_PATH", { path: file.path });
    }
    seenPaths.add(file.path);
    decodedFiles.push({ file, bytes: decodeWorkspaceFileBytes(file) });
  }

  const sizeCheck = validateApplicationSourceTotalSize(
    decodedFiles.map(({ file, bytes }) => ({ path: file.path, size: bytes.byteLength })),
  );
  if (!sizeCheck.ok) {
    throw new HttpError(400, sizeCheck.message, sizeCheck.code, sizeCheck.path ? { path: sizeCheck.path } : undefined);
  }

  const assets: ApplicationAssetRecord[] = [];
  for (const { file, bytes } of decodedFiles) {
    if (!isApplicationAssetSourcePath(file.path)) continue;
    const checked = validateApplicationAssetBytes(file.path, bytes);
    if (!checked.ok) {
      throw new HttpError(400, checked.message, checked.code, { path: file.path });
    }
    assets.push({
      path: checked.path,
      digest: sha256Hex(bytes),
      mime: checked.mime,
      size: checked.size,
      bytes,
    });
  }
  return assets.sort((a, b) => a.path.localeCompare(b.path));
}

export function manifestFromApplicationAssets(
  assets: readonly Pick<ApplicationAssetRecord, "path" | "digest" | "mime" | "size">[],
): ApplicationAssetManifest {
  const manifest: ApplicationAssetManifest = {};
  for (const asset of assets) {
    manifest[asset.path] = { digest: asset.digest, mime: asset.mime, size: asset.size };
  }
  return manifest;
}

export interface PanelAssetCheckTarget {
  fileLabelHtml: string;
  fileLabelStyle?: string;
  html: string;
  style?: string;
}

/**
 * Validates that every `app-asset:assets/<path>` literal referenced in the given panels' HTML or CSS
 * is syntactically valid, uses an allowed asset type, and exists in `availableAssetPaths`.
 */
export function assertPanelAssetReferencesExist(
  panels: readonly PanelAssetCheckTarget[],
  availableAssetPaths: ReadonlySet<string>,
  locale?: string,
): void {
  for (const panel of panels) {
    const { all } = scanPanelContentAssetReferences(
      { html: panel.html, ...(panel.style !== undefined && { style: panel.style }) },
      { html: panel.fileLabelHtml, ...(panel.fileLabelStyle !== undefined && { style: panel.fileLabelStyle }) },
    );
    for (const ref of all) {
      if (!ref.valid) {
        const detail = `${ref.file}:${ref.line}:${ref.column}: invalid asset reference '${ref.raw}': ${ref.reason}`;
        const params = { file: ref.file, reference: ref.raw };
        throw new HttpError(
          400,
          locale ? tForLocale(locale, "panels.appBuilder.assetReferenceInvalid", params) : detail,
          ref.code,
          { file: ref.file, line: ref.line, column: ref.column, reference: ref.raw },
          locale ? { localized: true, params, technicalDetail: detail } : { technicalDetail: detail },
        );
      }
      if (!availableAssetPaths.has(ref.assetPath)) {
        const detail = `${ref.file}:${ref.line}:${ref.column}: referenced asset '${ref.assetPath}' was not found in this application's assets/`;
        const params = { file: ref.file, assetPath: ref.assetPath };
        throw new HttpError(
          400,
          locale ? tForLocale(locale, "panels.appBuilder.assetMissing", params) : detail,
          "APPLICATION_ASSET_MISSING",
          { file: ref.file, line: ref.line, column: ref.column, assetPath: ref.assetPath },
          locale ? { localized: true, params, technicalDetail: detail } : { technicalDetail: detail },
        );
      }
    }
  }
}
