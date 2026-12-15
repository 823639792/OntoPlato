package io.ontomato.dataengine.service.sys;

import java.util.LinkedHashSet;
import java.util.Set;

import io.ontomato.dataengine.service.sys.OrganizationSvc.UserOrganizationAuthorization;

/** The effective roles and their sources for one user in one domain. */
public record RoleResolution(
        Set<String> effectiveRoleIds,
        Set<String> directRoleIds,
        Set<String> implicitRoleIds,
        UserOrganizationAuthorization organizationAuthorization,
        boolean administrator) {
    public RoleResolution {
        effectiveRoleIds = Set.copyOf(effectiveRoleIds);
        directRoleIds = Set.copyOf(directRoleIds);
        implicitRoleIds = Set.copyOf(implicitRoleIds);
    }

    /** Direct and implicit domain-member roles reach every membership root; organization grants only their own contexts. */
    public Set<String> rootsForRole(String roleId) {
        var roots = new LinkedHashSet<>(organizationAuthorization.grantRootsByRole().getOrDefault(roleId, Set.of()));
        if (directRoleIds.contains(roleId) || implicitRoleIds.contains(roleId)) {
            roots.addAll(organizationAuthorization.membershipRoots());
        }
        return roots;
    }
}
