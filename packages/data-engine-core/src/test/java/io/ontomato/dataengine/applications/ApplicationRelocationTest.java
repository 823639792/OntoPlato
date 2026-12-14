package io.ontomato.dataengine.applications;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class ApplicationRelocationTest {

    @Test
    void relocatesTwoCopiesWithIndependentPageKeysPathsAndOwnedProductIds() {
        var uses = List.of(
                new ApplicationPanelUse("main", "main", "panel-src", "/inspection/main", null, Map.of("en", "Main")),
                new ApplicationPanelUse("detail", "inspection-detail", "panel-detail", "/inspection/items/detail", null, Map.of("en", "Detail")));
        var delivery = new ApplicationCatalog.Delivery(
                List.of("panel-src", "panel-detail", "shared-panel"),
                List.of("proj-src", "shared-proj"),
                List.of("@ontomato/sdk:ObjectList"),
                List.of(),
                List.of());

        var first = ApplicationRelocation.relocate(
                "app-first", "/inspection", uses, "panel-src", delivery,
                List.of("panel-src", "panel-detail"), List.of("proj-src"));
        var second = ApplicationRelocation.relocate(
                "app-second", "/inspection", uses, "panel-src", delivery,
                List.of("panel-src", "panel-detail"), List.of("proj-src"));

        assertEquals("/applications/app-first", first.entry().path());
        assertEquals("panels", first.entry().renderer());
        assertEquals(List.of(), first.initialOpenEntryIds());
        assertEquals("app-first:main", first.panelUses().get(0).pageKey());
        assertEquals("app-first:detail", first.panelUses().get(1).pageKey());
        assertEquals("app-second:main", second.panelUses().get(0).pageKey());
        assertEquals("app-second:detail", second.panelUses().get(1).pageKey());
        assertNotEquals(first.panelUses().get(0).pageKey(), second.panelUses().get(0).pageKey());

        assertEquals("/applications/app-first/main", first.panelUses().get(0).path());
        assertEquals("/applications/app-first/items/detail", first.panelUses().get(1).path());
        assertEquals("app-first-panel-1", first.panelUses().get(0).panelId());
        assertEquals("app-first-panel-2", first.panelUses().get(1).panelId());
        assertEquals("app-first-panel-1", first.framePanelId());
        assertEquals(List.of("app-first-panel-1", "app-first-panel-2", "shared-panel"), first.delivery().panels());
        assertEquals(List.of("app-first-projection-1", "shared-proj"), first.delivery().projections());
        assertEquals("/applications/app-first", first.pathMap().get("/inspection"));
        assertEquals("/applications/app-first/main", first.pathMap().get("/inspection/main"));
        assertEquals("app-first:main", first.pageKeyMap().get("main"));
    }

    @Test
    void copyRelocationKeepsExternalPanelIdsWhileReassigningPageKeysAndDeduplicatingPaths() {
        var uses = List.of(
                new ApplicationPanelUse("overview", "shared-page", "panel-existing", "/applications/app-src", null, Map.of("en", "Overview")),
                new ApplicationPanelUse("fallback", "other-page", "panel-existing", "/applications/app-src", null, Map.of("en", "Fallback")));

        var plan = ApplicationRelocation.relocate(
                "app-copy", "/applications/app-src", uses, "builtin-product-platform-frame", null, List.of(), List.of());

        assertEquals("panel-existing", plan.panelUses().get(0).panelId());
        assertEquals("builtin-product-platform-frame", plan.framePanelId());
        assertEquals("app-copy:overview", plan.panelUses().get(0).pageKey());
        assertEquals("app-copy:fallback", plan.panelUses().get(1).pageKey());
        assertEquals("/applications/app-copy", plan.panelUses().get(0).path());
        assertEquals("/applications/app-copy/fallback", plan.panelUses().get(1).path());
        assertTrue(plan.panelIdMap().isEmpty());
        assertTrue(plan.projectionIdMap().isEmpty());
    }
}
