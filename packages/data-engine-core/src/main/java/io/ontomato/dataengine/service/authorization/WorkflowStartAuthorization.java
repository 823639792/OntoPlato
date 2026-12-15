package io.ontomato.dataengine.service.authorization;

import com.alibaba.fastjson2.JSONArray;
import com.alibaba.fastjson2.JSONObject;
import io.ontomato.dataengine.bean.workflow.Workflow;
import io.ontomato.dataengine.bean.workflow.WorkflowStep;
import io.ontomato.dataengine.dao.WorkflowDao;
import io.ontomato.dataengine.service.sys.UserPermissionSvc;
import io.ontomato.dataengine.service.sys.impl.MemberCapabilityGrantLookup;
import io.ontomato.dataengine.service.sys.impl.MemberCapabilityGrantLookup.Admission;
import io.ontomato.dataengine.service.sys.panel.GovernancePanelCopy;
import java.util.ArrayDeque;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Component;

/**
 * Single owner rule for who may start an active workflow, shared by manual runs and triggers.
 *
 * <p>Workflow objects carry only EDIT in the object permission vocabulary; starting a workflow
 * is admitted by the starting step's active grant ({@code workflow_step_grant}) evaluated through
 * the unified effective role expansion (including implicit {@code domain_member}).</p>
 */
@Component
public class WorkflowStartAuthorization {
    public static final String FORBIDDEN_CODE = "WORKFLOW_START_FORBIDDEN";
    private static final String CONTROL_ACTION = "wait:timer";

    public record Decision(boolean allowed, String code, String reason) {
        public static final Decision ALLOWED = new Decision(true, null, null);

        public static Decision denied(String code, String reason) {
            return new Decision(false, code, reason);
        }
    }

    private final MemberCapabilityGrantLookup stepGrants;
    private final UserPermissionSvc permissions;

    public WorkflowStartAuthorization(MemberCapabilityGrantLookup stepGrants, UserPermissionSvc permissions) {
        this.stepGrants = stepGrants;
        this.permissions = permissions;
    }

    public boolean allows(String userId, Workflow workflow) {
        return decide(userId, workflow, null).allowed();
    }

    public Decision decide(String userId, Workflow workflow, String locale) {
        if (userId == null || userId.isBlank() || workflow == null
                || !Workflow.STATUS_ACTIVE.equals(workflow.getStatus())
                || workflow.getDomainId() == null || workflow.getDomainId().isBlank()
                || workflow.getVersion() == null || workflow.getVersion() < 1) {
            return Decision.denied(FORBIDDEN_CODE, formatRefusal(workflow, null, locale));
        }
        WorkflowStep entryStep = startingStep(workflow);
        if (entryStep == null) {
            permissions.getEffectiveRoleIds(userId, workflow.getDomainId());
            return Decision.ALLOWED;
        }
        Admission admission = stepGrants
                .stepAdmissions(userId, workflow.getDomainId(), workflow.getId(), workflow.getVersion())
                .getOrDefault(entryStep.getStepNo(), Admission.DENIED);
        if (admission.admitted()) {
            return Decision.ALLOWED;
        }
        return Decision.denied(FORBIDDEN_CODE, formatRefusal(workflow, entryStep, locale));
    }

    static WorkflowStep startingStep(Workflow workflow) {
        List<WorkflowStep> steps = workflow.getSteps();
        if ((steps == null || steps.isEmpty()) && workflow.getDefinition() != null) {
            steps = WorkflowDao.parseDefinitionSteps(workflow.getDefinition());
        }
        if (steps == null || steps.isEmpty()) {
            return null;
        }
        JSONObject definition = workflow.getDefinition();
        String startNode = definition == null ? null : definition.getString("startNode");
        if (startNode != null && !startNode.isBlank()) {
            Map<String, WorkflowStep> byNodeId = new HashMap<>();
            for (WorkflowStep step : steps) {
                if (step.getNodeId() != null && !step.getNodeId().isBlank()) {
                    byNodeId.put(step.getNodeId(), step);
                }
            }
            WorkflowStep start = byNodeId.get(startNode.trim());
            if (start != null && !isControlStep(start)) {
                return start;
            }
            WorkflowStep reachable = firstNonControlReachable(startNode.trim(), definition, byNodeId);
            if (reachable != null) {
                return reachable;
            }
        }
        return steps.stream()
                .filter(step -> step.getStepNo() != null && !isControlStep(step))
                .min(Comparator.comparingInt(WorkflowStep::getStepNo))
                .orElse(null);
    }

    private static WorkflowStep firstNonControlReachable(
            String startNode, JSONObject definition, Map<String, WorkflowStep> byNodeId) {
        JSONArray transitions = definition.getJSONArray("transitions");
        if (transitions == null || transitions.isEmpty()) return null;
        var queue = new ArrayDeque<String>();
        Set<String> visited = new HashSet<>();
        queue.add(startNode);
        visited.add(startNode);
        while (!queue.isEmpty()) {
            String current = queue.poll();
            for (int i = 0; i < transitions.size(); i++) {
                JSONObject edge = transitions.getJSONObject(i);
                if (edge == null || !current.equals(edge.getString("from"))) continue;
                String next = edge.getString("to");
                if (next == null || next.isBlank() || !visited.add(next)) continue;
                WorkflowStep candidate = byNodeId.get(next);
                if (candidate != null && !isControlStep(candidate)) {
                    return candidate;
                }
                queue.add(next);
            }
        }
        return null;
    }

    private static boolean isControlStep(WorkflowStep step) {
        return CONTROL_ACTION.equals(step.getActionId());
    }

    private static String formatRefusal(Workflow workflow, WorkflowStep entryStep, String locale) {
        GovernancePanelCopy copy = GovernancePanelCopy.of(locale);
        String workflowName = workflow == null ? ""
                : workflow.getName() != null && !workflow.getName().isBlank() ? workflow.getName()
                : workflow.getId() != null ? workflow.getId() : "";
        String roleCode = entryStep == null ? null : entryStep.getRoleCode();
        if (roleCode != null && !roleCode.isBlank()) {
            String trimmed = roleCode.trim();
            String roleLabel = DomainMemberPolicy.ROLE_NAME.equalsIgnoreCase(trimmed)
                    ? DomainMemberPolicy.domainWideDisplayName(copy)
                    : trimmed;
            return copy.format("authorization.workflowStartForbiddenRole",
                    Map.of("workflow", workflowName, "role", roleLabel));
        }
        return copy.format("authorization.workflowStartForbidden", Map.of("workflow", workflowName));
    }
}
