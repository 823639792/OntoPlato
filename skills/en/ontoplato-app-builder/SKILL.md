---
name: ontoplato-app-builder
description: Compose, check, preview, and publish panel applications with the OntoPlato SDK. Use when building a new panel application or moving an existing page into the product layer.
compatibility: Requires Node.js 24+. Inside the platform, host-injected URLs, credentials, and the mounted workspace are used automatically; outside the platform, configure ONTOMATO_URL with ONTOMATO_TK or ONTOMATO_API_KEY (or application.yml).
---

# App Builder

**Application IDs must start with `app-`; place application and entry paths under `/applications/<app-id>/`.**

## How an application is structured and what this skill owns

Applications get rewritten repeatedly, so anything that must not be lost — business data, metric definitions, business operations, and who may do what — never lives in the application. The platform separates them into four layers, each maintained by one owner and executed in one place. Dependencies point one way (Product → Capability → Fact, with Governance constraining all three): decompose top-down from what users need to accomplish, build bottom-up from the lowest layer, and add missing lower-layer items there instead of patching around them in a panel.

| Layer | Question it answers | What lives here |
| --- | --- | --- |
| Fact | What exists and what state is it in? | Business classes, properties, relations, and records; people, departments, and positions from the platform organization directory |
| Capability | How is it calculated, changed, or carried out? | MetricViews, Actions, workflows, task triggers, functions, and business knowledge |
| Governance | Who may use which capability and touch which data? | Roles, Action and MetricView grants, row/column data permissions, and per-step workflow grants |
| Product | How is it presented and operated? | Base components, projections, panels, applications, and agents |

Three boundaries: **Fact vs. Capability** separates data from logic; **Capability vs. Governance** asks whether it restricts *who* ("my tickets" is just a query input in Capability; "only see my workshop" is Governance); **Capability vs. Product** asks whether the value must match everywhere and withstand audit (yes → Capability; display preference only → Product). Platform objects (accounts, applications, entries, and definitions themselves) are exposed as `platform:*` types with built-in reads and management operations.

**Three questions of permissions — decide who may enter before publishing:**

1. **May this person enter this entry?** (decided by the platform application catalogue from entry grants): authors and co-authors can always enter every entry of their own application, and the open list decides only everyone else; for others, being in the menu or being a domain administrator does not grant entry — only entries listed in `initialOpenEntryIds` on first publication open to domain members (list non-menu detail pages too), and entries added later are granted in permission policies.
2. **May this person use this content?** (decided by the platform from use grants): MetricViews default to self-only on first publication; panels and projections have their own use grants.
3. **Which data may be read and which operation executed?** (decided per request by the owner for the caller's identity): Action execute rights must be granted to the roles using the page (`panel type` omits ungranted Actions); hiding a button never revokes permission.

This skill owns applications, entries, panels, projections, and domain components (`panel type` for capabilities, `sdk read` for components, [application source tree](GUIDE.md#application-source), `panel check`, preview, and publish). Lower layers and permissions belong to other skills:

| Area | Skill |
| --- | --- |
| Build ontology, mappings, and import business/test data | `ontoplato-model-builder` |
| Author Actions, MetricViews, and Functions | `ontoplato-capability-builder` (matching script commands in [GUIDE.md](GUIDE.md#discover-and-save-business-capabilities)) |
| Build and publish multi-step business workflows and triggers | `ontoplato-workflow-admin` |
| Set up organizations, roles, and entry, object, API, and row/column permissions | `ontoplato-permission` |
| Define agents | `ontoplato-agent-builder` |
| Data analysis and delegated retrieval | `ontoplato-analyst` |

## Preview, publishing, and synchronization

Inside the platform, each conversation commits its own source changes:

- **When to commit**: commit after finishing a complete change and passing checks such as `panel check`.
- **How to commit**: call `commit_files` with only the files you changed (created, modified, or deleted) and a clear commit message.
- **Commit and decide admission before publishing**: publishing includes only committed content; before first publication, configure `initialOpenEntryIds` and required capability grants per the three permission questions above and [Application source](GUIDE.md#application-source).

A full application (with `application.json`) is published only through Application Builder with the user's agreement: inside the platform the user clicks **Publish** or agrees in conversation for the agent to request it (confirmed by default, automatic in full-auto sessions); outside the platform run `panel register <app dir>`. Steps: [GUIDE.md Check, preview, and publish](GUIDE.md#check-preview-and-publish).

## Essential commands

Run all commands via `node <this-skill>/scripts/ontomato.mjs` (connection setup in [GUIDE.md](GUIDE.md#connection-and-workspace)):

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

`panel check` automatically catches structural errors, disallowed imports (only `vue` and `@ontomato/sdk/panel`; direct `fetch`/`XMLHttpRequest`/`EventSource`/`WebSocket` are rejected), third-party UI/CSS violations (`el-*`, `v-loading`, `--el-*`, `element-plus`, `:deep`/`::v-deep`), and declaration/binding mismatches. Passing `panel check` does not mean the standard is met: the authoritative page-authoring clauses and examples (reads/writes via projections and operations, no business calculations in panels, container-driven layout, no writes on open, public state declarations, and component reuse order) live in section 3 of the [Product Layer Standard](references/standard.md) and must be upheld by the author.

Read [Application design](references/application-design.md) before designing or polishing an application. For delegated retrieval, use `ontoplato-analyst` and follow [Agent delegation](GUIDE.md#agent-delegation).
