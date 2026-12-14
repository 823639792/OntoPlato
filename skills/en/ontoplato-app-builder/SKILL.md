---
name: ontoplato-app-builder
description: Compose, check, preview, and publish panel applications with the OntoPlato SDK. Use when building a new panel application or moving an existing page into the product layer.
compatibility: Requires Node.js 24+. Inside the platform, host-injected URLs, credentials, and the mounted workspace are used automatically; outside the platform, configure ONTOMATO_URL with ONTOMATO_TK or ONTOMATO_API_KEY (or application.yml).
---

# App Builder

**Application IDs must start with `app-`; place application and entry paths under `/applications/<app-id>/`.**

## How an application is structured and what this skill owns

OntoPlato is an ontology-driven platform: business data, rules for computing and changing it, and who may do what are maintained by their own owners in the ontology. An application handles only presentation and interaction, composed as product-layer Vue panels that use owner-declared reads, MetricViews, and Actions through projections. Building an application therefore starts by decomposing the requirement across layers and completing the lower layers before assembling panels.

**Before building or modifying an application, read [Principles and Approach to Building Applications](references/methodology.md)**: it explains why the platform is designed this way, how to decompose requirements across layers, and how to reason through cases this skill does not explicitly cover. The clauses every page must follow are in [Product Layer Standard](references/standard.md).

This skill owns applications, entries, panels, projections, and domain components: inspect available reads and operations (`panel type`), pick components from the two-layer SDK catalogue (`sdk read docs/components.md` → `sdk read docs/components/<Name>.md`), write the [application source tree](GUIDE.md#application-source), run `panel check`, preview, and publish. Lower layers belong to other skills:

| Area | Skill |
| --- | --- |
| Build ontology, mappings, and import business/test data | `ontoplato-model-builder` |
| Author Actions, MetricViews, and Functions | `ontoplato-capability-builder` (this skill's matching script commands are in [GUIDE.md](GUIDE.md#discover-and-save-business-capabilities)) |
| Build and publish multi-step business workflows and triggers | `ontoplato-workflow-admin` |
| Set up organizations, roles, and entry, object, API, and row/column permissions | `ontoplato-permission` |
| Define agents | `ontoplato-agent-builder` |
| Data analysis and delegated retrieval | `ontoplato-analyst` |

## Preview, publishing, and synchronization

Inside the platform, each conversation commits its own source changes:

- **When to commit**: commit after finishing a complete change and passing checks such as `panel check`.
- **How to commit**: call `commit_files` with only the files you changed (created, modified, or deleted) and a clear commit message.
- **Commit before publishing**: publishing includes only committed content; uncommitted changes are not published.
- **Decide who may enter before publishing**: decide before first publication who may enter every entry (including detail pages excluded from the menu) and who may use the MetricViews and Actions each entry relies on; `initialOpenEntryIds` takes effect only on first publication. Syntax: [Application source](GUIDE.md#application-source); reasoning: [Three questions of permissions](references/methodology.md#three-questions-of-permissions).

A full application (with `application.json`) is published only through Application Builder and needs the user's agreement: inside the platform the user clicks the page's **Publish**, or the agent requests that operation after the user agrees in the conversation (confirmed in the conversation by default, without confirmation in full-auto sessions); outside the platform `panel register <app dir>` hands it to Application Builder to publish. Steps: [GUIDE.md Check, preview, and publish](GUIDE.md#check-preview-and-publish).

## Essential commands

Run all commands via `node <this-skill>/scripts/ontomato.mjs` (where `<this-skill>` is the directory containing this `SKILL.md`; connections adapt automatically between platform callbacks and external `ONTOMATO_URL` + `ONTOMATO_TK`/`ONTOMATO_API_KEY` or `application.yml`, see [GUIDE.md](GUIDE.md#connection-and-workspace)):

```text
sdk current                                                                # current SDK release info
sdk read docs/components.md                                                # grouped overview: one line per panel-usable component
sdk read docs/components/<Name>.md                                         # one component's full data, config, slots, and events
panel type <id> [--read <name>]                                            # object type reads, parameters, resultSchema, and operations
panel projections [--component <id>] [--object-type <typeId>] [--q <text>] # find reusable projections
panel scaffold <type> <new-dir>                                            # scaffold an application with catalog and detail panels
panel check <dir>                                                          # validate sources, declarations, CSS, and bindings
```

There is no `sdk list` or top-level `read ObjectType`. For `<sdk-*>` data-free UI primitives and `--sdk-*` theme tokens, read `sdk read docs/components/ui-primitives.md` and `sdk read docs/components/theme-tokens.md`. `sdk read docs/reference.md` is the full API reference — consult on demand.

## What you want to do → where to look

Pick the row for your task and read only the reference or component page you need:

| What you want to do | Where to look |
| --- | --- |
| Decompose a business requirement across ontology layers, decide where something belongs, or handle a case not listed below | [Principles and Approach to Building Applications](references/methodology.md) |
| Browse available panel components by purpose | `sdk read docs/components.md` (then `sdk read docs/components/<Name>.md`) |
| Find reusable projections by component or bound object type | `panel projections [--component <componentId>] [--object-type <typeId>] [--q <text>]` (filters full visible catalogue before paging) |
| Pick a starter page layout (catalog + detail, split editor, modal edit, app frame) | [Page templates](references/templates/README.md) · [Panel authoring guide](references/panel-authoring/guide.md) |
| Move an existing page into the product layer | [Migrate an existing page](references/migrate-existing-page.md) · [App decomposition](references/app-standard/guide.md) |
| Plan work surfaces and follow the platform visual language | [Application design](references/application-design.md) |
| Lay out a page, `<page-header>`, split panes, button roles, and container responsiveness | [Layout & page header](references/panel-authoring/recipes/layout-and-page-header.md) · `sdk read docs/components/PageHeader.md` · `TwoPaneLayout.md` |
| Use `<sdk-*>` dialogs, drawers, notifications, theme tokens, and CSS appearance overrides | [Controls & guardrails](references/panel-authoring/recipes/controls-and-guardrails.md) · `sdk read docs/components/ui-primitives.md` · `sdk read docs/components/theme-tokens.md` |
| Navigate between entries with flat named URL parameters and `deepLink` rules | [Flat URL parameters & deepLink](references/panel-authoring/recipes/url-parameters.md) |
| Decide between official defaults, CSS overrides, `config`, Vue slots, or a custom component | [Component vs. panel responsibility & reuse order](references/panel-authoring/recipes/component-vs-panel-responsibility.md) |
| Read projection outputs (`usePanelOutput`) or wire one member's output to another | [Projection outputs](references/panel-authoring/recipes/projection-outputs.md) |
| Show a list, table, card grid, tabs, or grouped draggable grid | `sdk read docs/components/ObjectList.md` · `sdk read docs/components/GroupedGrid.md` |
| Filter or sort a list by field/status, or bind read parameters & component events | [Bind read parameters & events](references/panel-authoring/recipes/bind-read-parameters-and-events.md) · `sdk read docs/components/ObjectList.md` |
| Customize table columns, row detail expansion, or per-row operations | [List slots & row operations](references/panel-authoring/recipes/list-slots-and-row-operations.md) · `sdk read docs/components/ObjectList.md` |
| Display an object header, summary fields, typed value, banner, or reference card | `sdk read docs/components/ObjectHeader.md` · `ObjectSummary.md` · `TypedValue.md` · `RecordTemplate.md` · `InfoBanner.md` · `ObjectRefCard.md` |
| Build a create or edit form with Save/Discard (`ObjectForm`, `usePanelFormDraft`) | [Save a form](references/panel-authoring/recipes/save-a-form.md) · `sdk read docs/components/ObjectForm.md` |
| Wire a customer `ObjectType` form to edit/create `Action`s (including targetless Actions) | [Customer ObjectType forms & Actions](references/panel-authoring/recipes/customer-object-forms-and-actions.md) · `sdk read docs/components/ObjectForm.md` |
| Trigger a business operation button, batch action, or file upload | [Invoke owner operations](references/panel-authoring/recipes/invoke-owner-operations.md) · `sdk read docs/components/OperationButton.md` · `FileUploadControl.md` |
| Embed dashboard charts, KPI cards, counts, or single-member refresh | [Offline check & SDK docs](references/panel-authoring/recipes/offline-check-and-sdk-docs.md) · `sdk read docs/components/MetricChart.md` · `MetricCard.md` · `ObjectCount.md` |
| Display an ontology or custom graph and link it to one-hop relations | [Graph & relations](references/panel-authoring/recipes/graph-and-relations.md) · `sdk read docs/components/InstanceGraph.md` · `RecordGraph.md` · `ObjectRelations.md` |
| Select a child record or browse files, text, and annotated code | [Child records](references/panel-authoring/recipes/child-records.md) · `sdk read docs/components/ObjectTree.md` · `ObjectTextReader.md` · `AnnotatedCode.md` |
| Place the official `AgentChat` or a conversation entry on a page; customize with CSS and slots | [Conversation entries](references/panel-authoring/recipes/conversation-entries.md) · `sdk read docs/components/ConversationEntry.md` · `sdk read docs/components/AgentChat.md` |
| Offer Download PDF or Create dashboard on report previews, or send a custom follow-up | Declare `downloadReportPdf` and `createReportDashboard` against `sessionTarget` on `AgentArtifactPreview`, or call `component.requestArtifactAction(message)` on the chat projection ref; omit `#artifact-actions` to keep host defaults · [Report preview & follow-up actions](references/panel-authoring/recipes/conversation-workbench.md#conversation-result-actions) |
| Compose a conversation workbench with agent/task navigation, `AgentPicker`, or artifact preview | [Conversation workbench](references/panel-authoring/recipes/conversation-workbench.md) · `sdk read docs/components/AgentArtifactPreview.md` |
| Handle narrow containers, availability gating, and compact slot projections | [Availability & narrow containers](references/panel-authoring/recipes/availability-and-narrow-containers.md) |
| Run `panel check` offline against an installed SDK release | [Offline check & SDK docs](references/panel-authoring/recipes/offline-check-and-sdk-docs.md) |
| Declare application entries, menu placement, and who may enter | [Application source](GUIDE.md#application-source) |
| Check, preview, and publish application source | [Check, preview, and publish](references/panel-authoring/recipes/register-and-open.md) · [Application source](GUIDE.md#application-source) |
| Understand the page context agents receive and verify that agents can operate the page | [Assistant context](references/panel-authoring/recipes/assistant-context.md) · [Runtime hooks](references/panel-authoring/RUNTIME.md) |
| Author customer Actions / MetricViews, full CLI contract, or management page recipes | [Technical guide](GUIDE.md) · [Management page recipes](references/management-pages.md) · [Product Layer Standard](references/standard.md) |

## What checks cannot catch, the author must uphold

`panel check` automatically catches structural errors, disallowed imports (only `vue` and `@ontomato/sdk/panel`; direct `fetch`/`XMLHttpRequest`/`EventSource`/`WebSocket` are rejected), third-party UI/CSS violations (`el-*`, `v-loading`, `--el-*`, `element-plus`, `:deep`/`::v-deep`), and declaration/binding mismatches. Passing `panel check` does not mean the standard is met: whether reads and writes go solely through projections and registered operations, whether business calculations and judgments stay in the capability layer, whether the panel works full-page, embedded, and beside a conversation, whether opening the page performs no writes, whether every state an agent needs to inspect or change is declared, and whether components follow the reuse order cannot be verified mechanically and must be upheld by the author under section 3 of the [Product Layer Standard](references/standard.md). For why each rule is shaped that way and how to reason through uncovered cases, see [Principles and Approach to Building Applications](references/methodology.md).

Read [Application design](references/application-design.md) before designing or polishing an application. For delegated retrieval, use `ontoplato-analyst` and follow [Agent delegation](GUIDE.md#agent-delegation).
