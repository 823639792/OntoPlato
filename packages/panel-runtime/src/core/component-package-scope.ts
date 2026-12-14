import type { InjectionKey } from "vue";

/*
 * Ownership of a package member's overlays. The member's own elements sit under its scope root, but Element Plus and
 * the SDK teleport dialogs, drawers, popovers and messages into the panel host's overlay roots (or, when a component
 * does not use the panel context, the document body). Those elements are outside the member's DOM subtree, so the
 * package's scoped stylesheet cannot reach them by ancestry. While at least one package member is mounted, these
 * observers mark newly teleported overlay roots with the package scope of the interaction/focus that opened them.
 * The marker is only a style-ownership fact: it carries no credential, package object or component state, and it is
 * removed when the overlay itself is removed. Ambiguous programmatic openings are attributed only when one package
 * scope can own the overlay in that panel/document; otherwise the overlay stays unscoped rather than borrowing another
 * package's styles.
 */

/** Scope root attribute carrying the runtime token of one installed package release. */
export const COMPONENT_PACKAGE_SCOPE_ATTR = "data-component-package-scope";
/** Boundary attribute of the package member's own display-transparent root. */
export const COMPONENT_PACKAGE_ROOT_ATTR = "data-component-package-root";
/** The token a package component provides to its subtree. Kept for overlay integrations that can use Vue context. */
export const componentPackageScopeKey: InjectionKey<string> = Symbol("component-package-scope");

const overlaySelector = ".el-overlay, [role='dialog'], [class*='el-popper']";
const overlayRootSelector = "[data-panel-overlay-root][data-panel-instance]";
const panelHostSelector = (instance: string) =>
  `[data-panel-instance="${CSS.escape(instance)}"]:not([data-panel-overlay-root])`;
const interactionWindowMs = 500;

interface ScopeInteraction {
  readonly target: Element;
  readonly at: number;
}

const overlayRoots = new Set<HTMLElement>();
const activeScopeTokens = new Map<string, number>();
let interactions: ScopeInteraction[] = [];
let watchers = 0;
let observer: MutationObserver | null = null;
let listeners = 0;

function activeTokenIn(element: Element | null): string | undefined {
  const owner = element?.closest(`[${COMPONENT_PACKAGE_SCOPE_ATTR}]`);
  const token = owner?.getAttribute(COMPONENT_PACKAGE_SCOPE_ATTR) ?? undefined;
  return token && activeScopeTokens.has(token) ? token : undefined;
}

function rememberInteraction(target: EventTarget | null): void {
  if (!(target instanceof Element)) return;
  const now = Date.now();
  interactions = [...interactions.filter(({ at }) => now - at <= interactionWindowMs), { target, at: now }];
}

function interactionListener(event: Event): void {
  rememberInteraction(event.target);
}

function attachInteractionListeners(): void {
  if (listeners++ === 0) {
    document.addEventListener("pointerdown", interactionListener, true);
    document.addEventListener("keydown", interactionListener, true);
    document.addEventListener("focusin", interactionListener, true);
  }
}

function detachInteractionListeners(): void {
  if (--listeners > 0) return;
  listeners = 0;
  document.removeEventListener("pointerdown", interactionListener, true);
  document.removeEventListener("keydown", interactionListener, true);
  document.removeEventListener("focusin", interactionListener, true);
  interactions = [];
}

function overlayCandidate(element: Element): boolean {
  return element instanceof HTMLElement && element.matches(overlaySelector);
}

function panelTokensFor(element: HTMLElement): Set<string> {
  const overlayRoot = element.closest<HTMLElement>(overlayRootSelector);
  if (!overlayRoot?.dataset.panelInstance) return new Set();
  const panel = document.querySelector<HTMLElement>(panelHostSelector(overlayRoot.dataset.panelInstance));
  if (!panel) return new Set();
  return new Set([...panel.querySelectorAll(`[${COMPONENT_PACKAGE_SCOPE_ATTR}]`)]
    .map(owner => owner.getAttribute(COMPONENT_PACKAGE_SCOPE_ATTR)!)
    .filter(token => activeScopeTokens.has(token)));
}

/** Finds the one package scope that can own this overlay, or none when ownership would be a guess. */
function ownershipFor(element: HTMLElement): string | undefined {
  const now = Date.now();
  interactions = interactions.filter(({ at }) => now - at <= interactionWindowMs);
  for (const interaction of [...interactions].reverse()) {
    const token = activeTokenIn(interaction.target);
    if (token) return token;
  }
  const focused = activeTokenIn(document.activeElement);
  if (focused) return focused;

  const panelTokens = panelTokensFor(element);
  if (panelTokens.size === 1) return [...panelTokens][0];
  if (activeScopeTokens.size === 1) return [...activeScopeTokens.keys()][0];
  return undefined;
}

function markOverlay(element: HTMLElement): void {
  if (!overlayCandidate(element) || element.hasAttribute(COMPONENT_PACKAGE_SCOPE_ATTR)) return;
  const token = ownershipFor(element);
  if (token) element.setAttribute(COMPONENT_PACKAGE_SCOPE_ATTR, token);
}

function scanOverlays(root: ParentNode): void {
  if (root instanceof HTMLElement && overlayCandidate(root)) markOverlay(root);
  for (const element of root.querySelectorAll<HTMLElement>(overlaySelector)) markOverlay(element);
}

function scanAddedNodes(nodes: NodeList): void {
  for (const node of nodes) {
    if (node instanceof HTMLElement) scanOverlays(node);
  }
}

function observeOverlayRoot(root: HTMLElement): void {
  observer?.observe(root, { childList: true, subtree: true });
}

/** MutationObserver has no per-target unobserve, so retiring a panel overlay root rebuilds the small target set. */
function refreshOverlayObservations(): void {
  if (!observer) return;
  observer.disconnect();
  observer.observe(document.body, { childList: true });
  for (const root of overlayRoots) observeOverlayRoot(root);
}

function startTracking(): void {
  attachInteractionListeners();
  observer = new MutationObserver((records) => {
    for (const record of records) scanAddedNodes(record.addedNodes);
  });
  refreshOverlayObservations();
  scanOverlays(document.body);
  for (const root of overlayRoots) scanOverlays(root);
}

function stopTracking(): void {
  observer?.disconnect();
  observer = null;
  detachInteractionListeners();
}

/** Registers a host overlay root for ownership attribution. The host unregisters it when the panel's overlay root dies. */
export function registerComponentPackageOverlayRoot(root: HTMLElement): () => void {
  overlayRoots.add(root);
  if (observer) {
    observeOverlayRoot(root);
    scanOverlays(root);
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    overlayRoots.delete(root);
    refreshOverlayObservations();
  };
}

function retainScopeToken(token: string | undefined): () => void {
  if (!token) return () => undefined;
  activeScopeTokens.set(token, (activeScopeTokens.get(token) ?? 0) + 1);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const count = (activeScopeTokens.get(token) ?? 1) - 1;
    if (count > 0) activeScopeTokens.set(token, count);
    else activeScopeTokens.delete(token);
  };
}

/**
 * Keeps overlay attribution alive while package members exist. `token` is the package scope being mounted when known;
 * callers that only need the global watcher may omit it.
 */
export function retainComponentPackageScopeTracking(token?: string): () => void {
  watchers += 1;
  if (watchers === 1 && typeof document !== "undefined") startTracking();
  const releaseToken = retainScopeToken(token);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    releaseToken();
    watchers = Math.max(0, watchers - 1);
    if (watchers === 0) stopTracking();
  };
}
