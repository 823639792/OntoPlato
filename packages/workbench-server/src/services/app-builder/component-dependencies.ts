import { appsSdkComponentDatum } from "@ontomato/contracts/apps-sdk";
import type { ComponentDeclaration } from "@ontomato/contracts/component-declaration";
import {
  componentPackageRefSchema,
  parseComponentPackageRef,
  parseComponentReference,
} from "@ontomato/contracts/component-reference";
import { domainPackageResolveResponseSchema } from "@ontomato/contracts/domain-component-packages";
import { createPlatformErrorBody } from "@ontomato/contracts/error-body";
import { JAVA_COMPONENT_PACKAGE_PATHS, javaPackageResolveRequestSchema } from "@ontomato/contracts/java-component-packages";
import { directReadDeclaration } from "@ontomato/contracts/panel-projection";
import { PANEL_RESULT_FROM_BINDING, panelComponentAcceptsResult } from "@ontomato/contracts/panel-read-results";
import { panelReadResultIdSchema } from "@ontomato/contracts/panel-operations";
import type { ProductPanelInput, ProductProjectionInput } from "@ontomato/contracts/product-panels";
import type { WorkspaceFile } from "@ontomato/contracts/workspaces";
import { config } from "../../config/application";
import { environment } from "../../config/environment";
import { tForLocale } from "../../i18n";
import {
  storedRecordToCurrentProductRow,
  type CurrentProductRow,
} from "../../infrastructure/product-current";
import { listStoredProducts } from "../../infrastructure/product-storage-client";
import type { AssistantCredentials } from "../../platform/agent-runtime/runtime";
import { BackendResponseError, backendPost, buildBackendHeaders } from "../../utils/backend-client";
import { HttpError } from "../../utils/errors";
import type { AssistantOwner } from "../assistant/store";
import { listComponentPackages } from "../component-packages/store";
import { domainComponentRecord, findDomainComponent } from "../domain-components/store";
import { readObjectRanges } from "../product-governance/authorization";
import { definitionVisibleInRange, type DefinitionVisibilityRange } from "../product-panels/access";
import { readPanelComponentCatalogue } from "../product-panels/component-catalogue";
import {
  findUnconfirmedImportReferences,
  type ComponentDependencySource,
  type PackageSource,
} from "./application-package";
import { APPLICATION_SOURCE_FILE, PANELS_SOURCE_DIR, PROJECTIONS_SOURCE_DIR } from "./source-codec";

export interface ComponentWiringIssue {
  reason:
    | "notProjectable"
    | "dataRequired"
    | "dataUnknown"
    | "dataResultUndeclared"
    | "dataResultMismatch"
    | "directSlotDataForbidden"
    | "directSlotSdkForbidden";
  field?: string;
  detail: string;
}

export interface AvailableComponentCandidate {
  componentId: string;
  source: ComponentDependencySource;
  label: string;
  packageRef?: string;
  group?: string;
  declaration: ComponentDeclaration;
}

export type ComponentAvailability =
  | { status: "available"; source: ComponentDependencySource; label: string; declaration: ComponentDeclaration; packageRef?: string }
  | { status: "missing"; source: ComponentDependencySource }
  | { status: "forbidden"; source: ComponentDependencySource };

export type PackageAvailability =
  | { status: "available"; source: "platform-package" | "domain-package" }
  | { status: "missing"; source: "platform-package" | "domain-package" }
  | { status: "forbidden"; source: "platform-package" | "domain-package" };

export interface OperatorComponentContext {
  preloadDomainPackages?(componentIds: readonly string[]): Promise<void>;
  resolveComponent(componentId: string): Promise<ComponentAvailability>;
  resolvePackage(packageRef: string): Promise<PackageAvailability>;
  listAvailableComponents(): Promise<AvailableComponentCandidate[]>;
}

function localizedDependencyRefusal(
  status: number,
  locale: string | undefined,
  code: string,
  key: string,
  params: Record<string, string | number>,
  detail?: string,
): never {
  const message = tForLocale(locale, `panels.appBuilder.${key}`, params);
  throw new HttpError(status, message, code, params, {
    localized: true,
    params,
    ...(detail ? { technicalDetail: detail } : {}),
    problem: createPlatformErrorBody({
      code,
      message,
      params,
      ...(detail ? { detail } : {}),
    }),
  });
}

function sourceLabel(locale: string | undefined, source: ComponentDependencySource): string {
  return tForLocale(locale, `panels.appBuilder.componentSource.${source}`);
}

/** Rejects any unconfirmed imported domain reference left in workspace source files (cannot be bypassed by deleting IMPORT.md). */
export function assertNoUnconfirmedImportReferences(files: readonly WorkspaceFile[], locale?: string): void {
  const unconfirmed = findUnconfirmedImportReferences(files);
  if (!unconfirmed.length) return;
  const first = unconfirmed[0]!;
  const detail = unconfirmed.map(item => `${item.location}: ${item.raw}`).join("; ");
  localizedDependencyRefusal(
    409,
    locale,
    "COMPONENT_DEPENDENCY_UNCONFIRMED",
    "componentDependencyUnconfirmed",
    {
      location: first.location,
      componentId: first.originalId,
      source: sourceLabel(locale, first.source),
      count: unconfirmed.length,
    },
    detail,
  );
}

/** Checks projection-to-component wiring compatibility using the same rules as projection validation. */
export function checkProjectionComponentCompatibility(
  projection: ProductProjectionInput,
  declaration: ComponentDeclaration,
): ComponentWiringIssue | null {
  const { data } = declaration;
  if (data === undefined) {
    return {
      reason: "notProjectable",
      detail: `Component '${declaration.componentId}' does not declare projection data`,
    };
  }
  for (const [name, spec] of Object.entries(data)) {
    if (spec.required && !Object.hasOwn(projection.data, name)) {
      return {
        reason: "dataRequired",
        field: `data.${name}`,
        detail: `Field 'data.${name}' is required by component '${declaration.componentId}'`,
      };
    }
  }
  for (const [name, read] of Object.entries(projection.data)) {
    const spec = appsSdkComponentDatum(data, name);
    if (!spec) {
      return {
        reason: "dataUnknown",
        field: `data.${name}`,
        detail: `Field 'data.${name}' is not declared by component '${declaration.componentId}'`,
      };
    }
    const readDecl = directReadDeclaration(projection, read);
    const result = readDecl?.result;
    if (!result || !panelReadResultIdSchema.safeParse(result).success) {
      return {
        reason: "dataResultUndeclared",
        field: `data.${name}`,
        detail: `Field 'data.${name}' has no declared result schema`,
      };
    }
    if (!panelComponentAcceptsResult(spec.results, result)) {
      const accepted = spec.results === PANEL_RESULT_FROM_BINDING ? "the actual binding result" : spec.results.join(", ");
      return {
        reason: "dataResultMismatch",
        field: `data.${name}`,
        detail: `Field 'data.${name}' returns '${result}'; component '${declaration.componentId}' accepts ${accepted}`,
      };
    }
  }
  return null;
}

/** Direct slot tags in `manifest.components` are only for presentation-only components that do not read business data. */
export function checkDirectSlotComponentCompatibility(
  componentId: string,
  declaration: ComponentDeclaration,
): ComponentWiringIssue | null {
  const ref = parseComponentReference(componentId);
  if (ref.source === "sdk") {
    return {
      reason: "directSlotSdkForbidden",
      detail: `SDK component '${componentId}' cannot be declared in manifest.components`,
    };
  }
  if (declaration.data !== undefined && Object.keys(declaration.data).length > 0) {
    return {
      reason: "directSlotDataForbidden",
      detail: `Component '${componentId}' declares projection data and must be placed via a projection, not manifest.components`,
    };
  }
  return null;
}

async function resolveDomainPackagesFromStorage(
  domainId: string,
  componentIds: readonly string[],
  credentials: AssistantCredentials,
): Promise<Map<string, { declaration: ComponentDeclaration; packageRef: string; label: string }>> {
  const unique = [...new Set(componentIds)].sort();
  const resolved = new Map<string, { declaration: ComponentDeclaration; packageRef: string; label: string }>();
  if (!unique.length) return resolved;

  const serviceToken = environment.agentRuntime().queryServiceToken;
  if (!serviceToken) {
    throw new HttpError(503, "Product governance service credential is not configured", "PRODUCT_GOVERNANCE_UNAVAILABLE");
  }
  const url = `${config.dataQuery.baseUrl}${JAVA_COMPONENT_PACKAGE_PATHS.resolve}`;
  const headers = {
    ...buildBackendHeaders(credentials.token, undefined, credentials.locale, credentials.apiKey, credentials.headers),
    "Content-Type": "application/json",
    "X-Ontomato-Query-Service-Token": serviceToken,
  };

  for (let offset = 0; offset < unique.length; offset += 200) {
    const batch = unique.slice(offset, offset + 200);
    const body = javaPackageResolveRequestSchema.parse({ domainId, componentIds: batch });
    let text: string;
    try {
      const response = await backendPost("domain-component-package-resolve", url, body, { headers });
      text = response.text;
    } catch (error) {
      if (error instanceof BackendResponseError && (error.status === 404 || error.status === 403)) {
        // Callers already inspect storage presence and USE visibility; missing/forbidden items stay absent.
        continue;
      }
      throw error;
    }
    const parsed = domainPackageResolveResponseSchema.parse(JSON.parse(text));
    for (const pkg of parsed.packages) {
      const packageRef = `domain-package:${pkg.name}`;
      for (const component of pkg.components) {
        const fullId = `${packageRef}:${component.componentId.slice(pkg.name.length + 1)}`;
        resolved.set(fullId, { declaration: component, packageRef, label: component.componentId });
      }
    }
  }
  return resolved;
}

/**
 * Creates a request-scoped component resolver for the current operator in `owner.domainId`.
 * Separately distinguishes missing vs. forbidden (no USE grant) and never falls back from domain packages to platform packages.
 */
export async function createOperatorComponentContext(
  owner: AssistantOwner,
  credentials: AssistantCredentials,
): Promise<OperatorComponentContext> {
  const [sdkCatalogue, platformPackages, useRange] = await Promise.all([
    readPanelComponentCatalogue(),
    listComponentPackages(),
    readObjectRanges("COMPONENT", ["USE"], credentials).then(ranges => ranges.USE),
  ]);

  const platformByName = new Map(platformPackages.map(pkg => [pkg.name, pkg]));
  const platformMembers = new Map<string, { declaration: ComponentDeclaration; packageRef: string; label: string }>();
  for (const pkg of platformPackages) {
    for (const component of pkg.components) {
      platformMembers.set(component.componentId, {
        declaration: component,
        packageRef: pkg.name,
        label: component.componentId,
      });
    }
  }

  let allDomainComponentRowsPromise: Promise<CurrentProductRow[]> | undefined;
  const loadAllDomainComponentRows = () => {
    allDomainComponentRowsPromise ??= listStoredProducts({
      domainId: owner.domainId,
      allDomains: false,
      kind: "COMPONENT",
      includeDefinition: true,
    }).then(response => response.items.map(storedRecordToCurrentProductRow));
    return allDomainComponentRowsPromise;
  };

  const domainRowsCache = new Map<string, CurrentProductRow | null>();
  const domainPackageResolvedCache = new Map<string, { declaration: ComponentDeclaration; packageRef: string; label: string } | null>();

  async function findDomainComponentRow(componentId: string): Promise<CurrentProductRow | null> {
    if (!domainRowsCache.has(componentId)) {
      const row = await findDomainComponent(owner.domainId, componentId);
      domainRowsCache.set(componentId, row ?? null);
    }
    return domainRowsCache.get(componentId)!;
  }

  async function resolveDomainPackageMember(componentId: string) {
    if (!domainPackageResolvedCache.has(componentId)) {
      const map = await resolveDomainPackagesFromStorage(owner.domainId, [componentId], credentials);
      domainPackageResolvedCache.set(componentId, map.get(componentId) ?? null);
    }
    return domainPackageResolvedCache.get(componentId)!;
  }

  function visibleForOperator(row: Pick<CurrentProductRow, "id" | "domainId" | "ownerId">, range: DefinitionVisibilityRange): boolean {
    return definitionVisibleInRange(row, range, owner.domainId);
  }

  return {
    async preloadDomainPackages(componentIds: readonly string[]): Promise<void> {
      const domainIds = [...new Set(componentIds)].filter(id =>
        parseComponentReference(id).source === "domain-package" && !domainRowsCache.has(id),
      );
      if (!domainIds.length) return;
      const rows = await Promise.all(domainIds.map(id => findDomainComponent(owner.domainId, id)));
      const usableIds: string[] = [];
      for (const [index, id] of domainIds.entries()) {
        const row = rows[index] ?? null;
        domainRowsCache.set(id, row);
        if (row && visibleForOperator(row, useRange)) usableIds.push(id);
      }
      if (!usableIds.length) return;
      const resolved = await resolveDomainPackagesFromStorage(owner.domainId, usableIds, credentials);
      for (const id of usableIds) {
        domainPackageResolvedCache.set(id, resolved.get(id) ?? null);
      }
    },

    async resolveComponent(componentId: string): Promise<ComponentAvailability> {
      const ref = parseComponentReference(componentId);
      if (ref.source === "sdk") {
        const declaration = sdkCatalogue.components.get(componentId);
        if (!declaration) return { status: "missing", source: "sdk" };
        if (!visibleForOperator({ id: componentId, domainId: null, ownerId: null }, useRange)) {
          return { status: "forbidden", source: "sdk" };
        }
        return { status: "available", source: "sdk", label: declaration.componentId, declaration };
      }

      if (ref.source === "platform-package") {
        const member = platformMembers.get(componentId);
        if (!member) return { status: "missing", source: "platform-package" };
        if (!visibleForOperator({ id: componentId, domainId: null, ownerId: null }, useRange)) {
          return { status: "forbidden", source: "platform-package" };
        }
        return { status: "available", source: "platform-package", ...member };
      }

      if (ref.source === "domain-component") {
        const row = await findDomainComponentRow(componentId);
        if (!row) return { status: "missing", source: "domain-component" };
        if (!visibleForOperator(row, useRange)) return { status: "forbidden", source: "domain-component" };
        const record = domainComponentRecord(row, false);
        return { status: "available", source: "domain-component", label: record.name, declaration: record.declaration };
      }

      // Domain-owned component package member: never fall back to platform packages.
      const row = await findDomainComponentRow(componentId);
      if (!row) return { status: "missing", source: "domain-package" };
      if (!visibleForOperator(row, useRange)) return { status: "forbidden", source: "domain-package" };
      const resolved = await resolveDomainPackageMember(componentId);
      if (!resolved) return { status: "missing", source: "domain-package" };
      return { status: "available", source: "domain-package", ...resolved };
    },

    async resolvePackage(packageRef: string): Promise<PackageAvailability> {
      const parsed = parseComponentPackageRef(packageRef);
      if (parsed.scope === "platform") {
        const pkg = platformByName.get(parsed.name);
        if (!pkg) return { status: "missing", source: "platform-package" };
        const hasUsableMember = pkg.components.some(component =>
          visibleForOperator({ id: component.componentId, domainId: null, ownerId: null }, useRange),
        );
        return hasUsableMember
          ? { status: "available", source: "platform-package" }
          : { status: "forbidden", source: "platform-package" };
      }

      const prefix = `domain-package:${parsed.name}:`;
      const domainRows = (await loadAllDomainComponentRows()).filter(row => row.id.startsWith(prefix));
      if (!domainRows.length) return { status: "missing", source: "domain-package" };
      const usable = domainRows.some(row => visibleForOperator(row, useRange));
      return usable
        ? { status: "available", source: "domain-package" }
        : { status: "forbidden", source: "domain-package" };
    },

    async listAvailableComponents(): Promise<AvailableComponentCandidate[]> {
      const candidates: AvailableComponentCandidate[] = [];
      for (const [componentId, declaration] of sdkCatalogue.components) {
        if (!visibleForOperator({ id: componentId, domainId: null, ownerId: null }, useRange)) continue;
        candidates.push({
          componentId,
          source: "sdk",
          label: declaration.componentId,
          group: declaration.group,
          declaration,
        });
      }
      for (const [componentId, member] of platformMembers) {
        if (!visibleForOperator({ id: componentId, domainId: null, ownerId: null }, useRange)) continue;
        candidates.push({
          componentId,
          source: "platform-package",
          label: member.label,
          packageRef: member.packageRef,
          group: member.declaration.group,
          declaration: member.declaration,
        });
      }
      const domainRows = (await loadAllDomainComponentRows()).filter(row => visibleForOperator(row, useRange));
      const domainPackageIds: string[] = [];
      for (const row of domainRows) {
        const ref = parseComponentReference(row.id);
        if (ref.source === "domain-component") {
          const record = domainComponentRecord(row, false);
          candidates.push({
            componentId: row.id,
            source: "domain-component",
            label: record.name,
            group: record.declaration.group,
            declaration: record.declaration,
          });
        } else if (ref.source === "domain-package") {
          domainPackageIds.push(row.id);
        }
      }
      if (domainPackageIds.length) {
        const resolved = await resolveDomainPackagesFromStorage(owner.domainId, domainPackageIds, credentials);
        for (const id of domainPackageIds) {
          const item = resolved.get(id);
          if (!item) continue;
          domainPackageResolvedCache.set(id, item);
          candidates.push({
            componentId: id,
            source: "domain-package",
            label: item.label,
            packageRef: item.packageRef,
            group: item.declaration.group,
            declaration: item.declaration,
          });
        }
      }
      return candidates.sort((a, b) => a.componentId.localeCompare(b.componentId));
    },
  };
}

export interface VerifyComponentDependenciesInput {
  application: PackageSource["application"];
  panels: readonly { id: string; input: ProductPanelInput }[];
  projections: readonly { id: string; input: ProductProjectionInput }[];
  rawFiles?: readonly WorkspaceFile[];
}

/**
 * Server-side re-verification used by both preview and publication:
 * verifies every referenced component and declared package for the current operator:
 * 1. Unconfirmed imported domain references (cannot be bypassed by deleting IMPORT.md)
 * 2. Presence in the exact declared source (never falls back from domain package to platform package)
 * 3. Operator COMPONENT:USE authorization
 * 4. Projection / direct-slot wiring compatibility
 */
export async function verifyApplicationComponentDependencies(
  owner: AssistantOwner,
  credentials: AssistantCredentials,
  input: VerifyComponentDependenciesInput,
  context?: OperatorComponentContext,
): Promise<void> {
  const locale = credentials.locale;
  if (input.rawFiles) {
    assertNoUnconfirmedImportReferences(input.rawFiles, locale);
  }
  const hasPackages = (input.application.delivery?.packages?.length ?? 0) > 0;
  const hasProjections = input.projections.length > 0;
  const hasDirectComponents = input.panels.some(panel => Object.keys(panel.input.manifest.components ?? {}).length > 0);
  if (!hasPackages && !hasProjections && !hasDirectComponents) return;

  const ctx = context ?? await createOperatorComponentContext(owner, credentials);

  const referencedComponentIds = [
    ...input.projections.map(({ input: projection }) => projection.componentId),
    ...input.panels.flatMap(({ input: panel }) => Object.values(panel.manifest.components ?? {})),
  ];
  await ctx.preloadDomainPackages?.(referencedComponentIds);

  for (const pkgRef of input.application.delivery?.packages ?? []) {
    const parsedRef = componentPackageRefSchema.safeParse(pkgRef);
    if (!parsedRef.success) {
      localizedDependencyRefusal(
        400,
        locale,
        "COMPONENT_DEPENDENCY_INCOMPATIBLE",
        "componentDependencyIncompatible",
        {
          location: `${APPLICATION_SOURCE_FILE}#delivery.packages`,
          componentId: pkgRef,
          reason: parsedRef.error.issues[0]?.message ?? "Invalid package reference",
        },
      );
    }
    const availability = await ctx.resolvePackage(parsedRef.data);
    if (availability.status === "missing") {
      localizedDependencyRefusal(
        404,
        locale,
        "COMPONENT_PACKAGE_NOT_FOUND",
        "componentPackageMissing",
        {
          location: `${APPLICATION_SOURCE_FILE}#delivery.packages`,
          packageRef: parsedRef.data,
          source: sourceLabel(locale, availability.source),
        },
      );
    }
    if (availability.status === "forbidden") {
      localizedDependencyRefusal(
        403,
        locale,
        "OBJECT_FORBIDDEN",
        "componentDependencyForbidden",
        {
          location: `${APPLICATION_SOURCE_FILE}#delivery.packages`,
          componentId: parsedRef.data,
          source: sourceLabel(locale, availability.source),
        },
      );
    }
  }

  for (const { id, input: projection } of input.projections) {
    const location = `${PROJECTIONS_SOURCE_DIR}/${id}.json`;
    const availability = await ctx.resolveComponent(projection.componentId);
    if (availability.status === "missing") {
      localizedDependencyRefusal(
        404,
        locale,
        "COMPONENT_UNAVAILABLE",
        "componentDependencyMissing",
        {
          location,
          componentId: projection.componentId,
          source: sourceLabel(locale, availability.source),
        },
      );
    }
    if (availability.status === "forbidden") {
      localizedDependencyRefusal(
        403,
        locale,
        "OBJECT_FORBIDDEN",
        "componentDependencyForbidden",
        {
          location,
          componentId: projection.componentId,
          source: sourceLabel(locale, availability.source),
        },
      );
    }
    const issue = checkProjectionComponentCompatibility(projection, availability.declaration);
    if (issue) {
      localizedDependencyRefusal(
        400,
        locale,
        "COMPONENT_DEPENDENCY_INCOMPATIBLE",
        "componentDependencyIncompatible",
        {
          location,
          componentId: projection.componentId,
          reason: issue.detail,
        },
        issue.detail,
      );
    }
  }

  for (const { id, input: panel } of input.panels) {
    for (const [tag, componentId] of Object.entries(panel.manifest.components ?? {})) {
      const location = `${PANELS_SOURCE_DIR}/${id}/panel.json#manifest.components.${tag}`;
      const availability = await ctx.resolveComponent(componentId);
      if (availability.status === "missing") {
        localizedDependencyRefusal(
          404,
          locale,
          "COMPONENT_UNAVAILABLE",
          "componentDependencyMissing",
          {
            location,
            componentId,
            source: sourceLabel(locale, availability.source),
          },
        );
      }
      if (availability.status === "forbidden") {
        localizedDependencyRefusal(
          403,
          locale,
          "OBJECT_FORBIDDEN",
          "componentDependencyForbidden",
          {
            location,
            componentId,
            source: sourceLabel(locale, availability.source),
          },
        );
      }
      const issue = checkDirectSlotComponentCompatibility(componentId, availability.declaration);
      if (issue) {
        localizedDependencyRefusal(
          400,
          locale,
          "COMPONENT_DEPENDENCY_INCOMPATIBLE",
          "componentDependencyIncompatible",
          {
            location,
            componentId,
            reason: issue.detail,
          },
          issue.detail,
        );
      }
    }
  }
}
