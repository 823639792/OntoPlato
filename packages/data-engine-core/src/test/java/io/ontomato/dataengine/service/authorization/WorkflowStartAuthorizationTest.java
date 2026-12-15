package io.ontomato.dataengine.service.authorization;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.alibaba.fastjson2.JSON;
import io.ontomato.dataengine.bean.workflow.Workflow;
import io.ontomato.dataengine.dao.WorkflowDao;
import io.ontomato.dataengine.service.sys.UserPermissionSvc;
import io.ontomato.dataengine.service.sys.impl.MemberCapabilityGrantLookup;
import io.ontomato.dataengine.service.sys.impl.MemberCapabilityGrantLookup.Admission;
import java.util.Map;
import org.junit.jupiter.api.Test;

class WorkflowStartAuthorizationTest {

  @Test
  void admitsByStartNodeStepGrantNotNodeOrderAndLocalizesRefusal() {
    var grants = mock(MemberCapabilityGrantLookup.class);
    var permissions = mock(UserPermissionSvc.class);
    var auth = new WorkflowStartAuthorization(grants, permissions);

    // startNode is node 2 (stepNo 2), not node 1.
    var definition = JSON.parseObject("""
        {
          "schema": "ontomato.workflow.v2",
          "startNode": "entry",
          "nodes": [
            {
              "id": "approve",
              "name": "Approve",
              "performer": "human",
              "capability": "action:a2",
              "authorization": { "roleCode": "approver", "scope": "all" }
            },
            {
              "id": "entry",
              "name": "Submit",
              "performer": "service",
              "capability": "action:a1",
              "authorization": { "roleCode": "submitter", "scope": "all" }
            }
          ],
          "transitions": [
            { "from": "entry", "to": "approve", "outcome": "completed", "priority": 0, "isDefault": true }
          ]
        }
        """);
    var wf = new Workflow();
    wf.setId("wf-order");
    wf.setName("Expense Claim");
    wf.setDomainId("d1");
    wf.setStatus(Workflow.STATUS_ACTIVE);
    wf.setVersion(3);
    wf.setCreatedBy("u-author");
    wf.setDefinition(definition);
    wf.setSteps(WorkflowDao.parseDefinitionSteps(definition));

    when(grants.stepAdmissions("u-member", "d1", "wf-order", 3)).thenReturn(Map.of(2, Admission.ALL));
    when(grants.stepAdmissions("u-author", "d1", "wf-order", 3)).thenReturn(Map.of(1, Admission.ALL));

    assertTrue(auth.decide("u-member", wf, "en").allowed());
    var refusedZh = auth.decide("u-author", wf, "zh-CN");
    assertFalse(refusedZh.allowed());
    assertEquals(WorkflowStartAuthorization.FORBIDDEN_CODE, refusedZh.code());
    assertTrue(refusedZh.reason().contains("Expense Claim"));
    assertTrue(refusedZh.reason().contains("submitter"));

    var refusedEn = auth.decide("u-author", wf, "en");
    assertFalse(refusedEn.allowed());
    assertTrue(refusedEn.reason().contains("Expense Claim"));
    assertTrue(refusedEn.reason().contains("submitter"));
  }

  @Test
  void skipsLeadingTimerNodeToFirstAuthorizingStep() {
    var grants = mock(MemberCapabilityGrantLookup.class);
    var permissions = mock(UserPermissionSvc.class);
    var auth = new WorkflowStartAuthorization(grants, permissions);

    var definition = JSON.parseObject("""
        {
          "schema": "ontomato.workflow.v2",
          "startNode": "delay",
          "nodes": [
            {
              "id": "delay",
              "name": "Wait",
              "performer": "service",
              "capability": "wait:timer",
              "wait": { "durationSeconds": 60 }
            },
            {
              "id": "run",
              "name": "Run",
              "performer": "service",
              "capability": "action:a1",
              "authorization": { "roleCode": "domain_member", "scope": "all" }
            }
          ],
          "transitions": [
            { "from": "delay", "to": "run", "outcome": "approved", "priority": 0, "isDefault": true }
          ]
        }
        """);
    var wf = new Workflow();
    wf.setId("wf-wait");
    wf.setName("Delayed Job");
    wf.setDomainId("d1");
    wf.setStatus(Workflow.STATUS_ACTIVE);
    wf.setVersion(1);
    wf.setDefinition(definition);
    wf.setSteps(WorkflowDao.parseDefinitionSteps(definition));

    when(grants.stepAdmissions("u-member", "d1", "wf-wait", 1)).thenReturn(Map.of(2, Admission.ALL));
    when(grants.stepAdmissions("u-denied", "d1", "wf-wait", 1)).thenReturn(Map.of());

    assertTrue(auth.allows("u-member", wf));
    var refused = auth.decide("u-denied", wf, "zh-CN");
    assertFalse(refused.allowed());
    assertTrue(refused.reason().contains("本域全员"));
  }
}
