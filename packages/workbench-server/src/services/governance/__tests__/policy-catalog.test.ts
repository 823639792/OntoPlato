import { describe, expect, it, vi } from "vitest";

const queryMock = vi.fn();
const channelAgentsMock = vi.fn();
vi.mock("../../product-panels/component-catalogue", () => ({
  readReleasedAuthorComponents: async () => new Map([["@ontomato/sdk:ObjectList", { label: "Object list" }]]),
}));
const listStoredProductsMock = vi.fn();

vi.mock("../../../infrastructure/postgres", () => ({
  getPostgresPool: () => ({ query: queryMock }),
  qualifiedTable: (name: string) => `public.${name}`,
}));

vi.mock("../../../infrastructure/product-storage-client", async original => ({
  ...(await original<typeof import("../../../infrastructure/product-storage-client")>()),
  listStoredProducts: (...args: unknown[]) => listStoredProductsMock(...args),
}));

vi.mock("../../assistant/store", () => ({
  assistantStore: {
    channelAgents: (...args: unknown[]) => channelAgentsMock(...args),
  },
}));

import { loadPolicyWorkbenchCatalog, readPolicyWorkbenchObjects } from "../policy-catalog";

function storedItem(kind: "PANEL" | "PROJECTION" | "COMPONENT", id: string, definition: Record<string, unknown>) {
  const now = new Date(0).toISOString();
  return {
    domainId: "d1",
    kind,
    id,
    ownerId: "",
    name: typeof definition.name === "string" ? definition.name : "",
    status: "ACTIVE",
    revision: 1,
    storageVersion: "1",
    createdAt: now,
    updatedAt: now,
    definition,
  };
}

describe("loadPolicyWorkbenchCatalog", () => {
  it("loads domain panels, projections, components, and all domain agents with localized labels", async () => {
    listStoredProductsMock.mockImplementation(async ({ kind }: { kind: string }) => {
      if (kind === "PANEL") {
        return {
          items: [
            storedItem("PANEL", "panel-b", { content: { messages: { "zh-CN": { "panel.name": "审批面板" }, en: { "panel.name": "Approval" } } } }),
            storedItem("PANEL", "panel-a", { name: "Alpha Panel", description: "First" }),
          ],
          total: 2,
          nextCursor: null,
        };
      }
      if (kind === "PROJECTION") {
        return {
          items: [
            storedItem("PROJECTION", "proj-1", { names: { "zh-CN": "订单投影", en: "Order Projection" }, description: "Orders" }),
          ],
          total: 1,
          nextCursor: null,
        };
      }
      if (kind === "COMPONENT") {
        return {
          items: [
            storedItem("COMPONENT", "domain-component:d1:badge", { name: "Status Badge", description: "Custom badge" }),
          ],
          total: 1,
          nextCursor: null,
        };
      }
      return { items: [], total: 0, nextCursor: null };
    });

    channelAgentsMock.mockResolvedValueOnce([
      { id: "agent-regular", kind: "regular", name: "Assistant", description: "Ask questions about your data" },
      { id: "agent-analysis", kind: "analysis", name: "Analyst", description: "Investigate questions and produce reports" },
      { id: "agent-gov", kind: "knowledge-governance", name: "Knowledge governance", description: "Review business knowledge with traceable evidence" },
      { id: "agent-builder", kind: "app-builder", name: "App builder", description: "Build and publish hosted applications" },
      { id: "agent-ops", kind: "ops-diagnosis", name: "Quality diagnosis", description: "Read evidence and diagnose faults" },
      { id: "agent-renamed-preset", kind: "regular", name: "学院助手", description: "定制描述" },
      { id: "agent-custom", kind: "custom", name: "Teaching Assistant", description: "" },
    ]);

    const catalog = await loadPolicyWorkbenchCatalog("d1", "zh-CN");
    expect(catalog.panels).toEqual([
      { id: "panel-a", label: "Alpha Panel", description: "First" },
      { id: "panel-b", label: "审批面板" },
    ]);
    expect(catalog.projections).toEqual([
      { id: "proj-1", label: "订单投影", description: "Orders" },
    ]);
    expect(catalog.components).toEqual([
      { id: "domain-component:d1:badge", label: "Status Badge", description: "Custom badge" },
    ]);
    expect(catalog.agents).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "agent-analysis", label: expect.any(String) }),
      { id: "agent-renamed-preset", label: "学院助手", description: "定制描述" },
      { id: "agent-custom", label: "Teaching Assistant" },
    ]));
    expect(catalog.agents.find(agent => agent.id === "agent-analysis")?.label).not.toBe("Analyst");
    expect(channelAgentsMock).toHaveBeenCalledWith("d1");
  });

  it("uses stored preset IDs and includes SDK components in the full catalogue", async () => {
    listStoredProductsMock.mockResolvedValue({ items: [], total: 0, nextCursor: null });
    channelAgentsMock.mockResolvedValueOnce([
      { id: "agent-regular", kind: "regular", name: "Assistant", description: "Ask questions about your data" },
    ]);

    const { catalog: enCatalog } = await readPolicyWorkbenchObjects("d1", "en", true);
    expect(enCatalog.agents).toEqual([
      { id: "agent-regular", label: "Assistant", description: "Ask questions about your data" },
    ]);

    channelAgentsMock.mockResolvedValueOnce([]);
    const { catalog: zhCatalog } = await readPolicyWorkbenchObjects("d1", "zh-CN", true);
    expect(zhCatalog.agents).toEqual([]);
    expect(zhCatalog.components).toContainEqual({ id: "@ontomato/sdk:ObjectList", label: "Object list" });
  });
});
