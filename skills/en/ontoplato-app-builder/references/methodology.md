# Principles and Approach to Building Applications

This guide explains why OntoPlato is designed the way it is and how to decide where every piece of a business requirement belongs. The clauses a page author must follow are in section 3 of the [Product Layer Standard](standard.md), and commands, fields, and concrete syntax live in the recipes. This page does not repeat those clauses or recipes; it explains the reasoning behind them so you can work out the right approach whenever you hit a case that is not explicitly covered.

Read this once before building or modifying an application, and come back to it whenever you are unsure where something belongs.

## Starting point: applications get rewritten; business rules must not be lost

OntoPlato lets agents generate applications at scale and rewrite them at any time. One requirement follows directly from that: anything that must not disappear or drift when an application is rewritten does not belong in the application. If business data, how a number is calculated, how a task is carried out, or who is allowed to do what live inside a page's code, deleting or rewriting that page destroys them — and another page, a dashboard, or an agent's answer each writing its own copy will produce conflicting results.

So the platform splits a business problem into four layers. Each layer answers one question, is maintained by one owner, and runs in one place on the platform. Applications sit only at the top layer.

| Layer | Question it answers | Diagnostic question | What lives here |
| --- | --- | --- | --- |
| Fact | What exists, and what state is it in now? | If you removed this software, would it still exist in the business? | Classes, properties, relationships, and business records; people, departments, and positions (with the platform's organization directory as authority) |
| Capability | How is it calculated, changed, or carried out step by step? | Is it the same logic for everyone ("who is asking right now" can simply be an input)? | MetricViews (called metrics in the standard), Actions, workflows, task triggers, functions hosted inside MetricViews and Actions, and business knowledge |
| Governance | Who may use which capability and touch which data? | If you removed it, could someone do something they should not? | Roles, Action and MetricView grants, row/column data permissions, and per-step workflow grants |
| Product | How is it presented and operated? | If you deleted and rebuilt it, would any business meaning be lost? | Base components, projections, panels, applications, and agents |

Boundaries between adjacent layers are the easiest to blur:

- **Fact vs. Capability separates data from logic.** A repair ticket and its current status are facts; "what counts as overdue" and "how status transitions on dispatch" are capabilities.
- **Capability vs. Governance asks whether it restricts *who*.** An Action precondition saying "status must be pending dispatch" belongs to Capability; "the executor must be the workshop's shift leader" belongs to Governance. "My repair tickets" filtering by the current user simply treats "me" as a query input — removing it does not grant unauthorized access — so it still belongs to Capability; "reporters may only see tickets from their own workshop" restricts who can see what, so it belongs to Governance.
- **Capability vs. Product asks whether it carries business meaning.** "Count only this month" is a metric definition and belongs to Capability; "default the list to the last 30 days" is a display preference and belongs to Product. When unsure, ask: does this value need to match everywhere and stand up to audit? If yes, it belongs to Capability.

When one thing spans two layers, split it along the layer boundary: a workflow's step sequence and what each step does belong to Capability; who may execute each step belongs to Governance.

Three constraints follow, and every practice below derives from them:

- **Dependencies point in one direction.** Product references Capability; Capability acts on Fact; Governance may reference the other three layers. Never the reverse: no rules in Fact, no "who" in Capability, and no inline definitions or permission checks in Product.
- **Each layer runs in one place.** Facts are written only through data ingestion or Actions; capabilities run in the platform's query, Action, and workflow executors; permissions are decided solely by the platform's identity and authorization engine; pages are rendered by the platform's application runtime.
- **Consumers reference rather than copy.** When a page, dashboard, agent, or scheduled task needs a metric or an operation, it references the published MetricView or Action instead of saving a second copy of the code or query.

There is also a set of things decided by the platform rather than the business: accounts, applications, and entries, as well as the definitions of classes, Actions, MetricViews, workflows, roles, grants, and organizations themselves. The platform stores them in fixed schemas and exposes them as read-only platform objects (`platform:*` types): read them through built-in platform reads and change them through built-in management operations; the business ontology cannot alter their structure. When building management pages, those built-in reads and operations are what you bind.

## Why the application layer has five object types

The product layer has five object types: base components, projections, panels, applications, and agents (defined in standard §2.1). Splitting them this way gives each type a single job so pieces can be reused across contexts while remaining legible to both the platform and agents:

- **Base components handle only rendering and interaction, without knowing the business domain.** The same list component can list orders or equipment; keeping business meaning out of the component is what makes it reusable.
- **Projections bind a component to an ontology read, operation, or agent as an identified record.** The platform uses that binding to fetch data on the component's behalf, lets the owner authorize every request for the caller, and generates the page description that tells agents what the block shows and what actions it offers. Whether a block should be a projection depends on whether it connects to ontology data or operations — not on whether it will be reused. A conversation component pointing to an agent is also a projection.
- **Panels handle only composition, layout, and state wiring for a block of content.** They know nothing about paths, menu labels, or who may enter, so the same panel can be embedded in another panel or mounted in another application.
- **Applications are the unit of publication; their entries attach panels to paths and define menu labels and admission.** What people call a "page" is an entry using a panel. Mounting the same panel in two applications creates two entries, each with its own label and admission rules.
- **Agents sit alongside applications**, defining which capabilities they use and on whose behalf they run.

Panels are written in plain HTML, CSS, and Vue because both humans and agents already know them well — the fewer platform-specific idioms, the fewer mistakes. Every new application is assembled this way, and existing standalone pages are rebuilt as panels rather than bundled whole: the platform cannot see what a whole-page bundle reads or mutates, cannot generate a page description for it, and cannot let agents operate it or mount it beside a conversation or inside another panel.

The platform runs panel code directly without code review and does not enforce the practices below at runtime; `panel check` catches only structural issues and recognizable authoring errors. Owners still authorize every business request per caller, so a flawed panel generally cannot bypass permissions — instead, it breaks in other ways: agents cannot see it, numbers disagree, or it breaks as soon as it moves to another container. The sections below explain why each practice is shaped the way it is.

## Practices that follow from this

### Read through projections, write through registered operations

Panels read business data only through projections and change business data only by invoking registered operations on projections. There are three reasons:

- **Only the owner can authorize each request.** Whether data may be read or an operation executed is decided by its owner on every request for that caller's identity. Going through projections and registered operations ensures that check is never bypassed.
- **Declaring it makes it visible to the platform and agents.** The platform generates the page description from the panel declaration. Anything a panel script fetches and renders on its own is absent from the page description — agents cannot read it or tell what the user is looking at — and any write a script fires directly cannot be invoked by agents through the page or guarded by platform confirmation.
- **Platform guarantees cover only what is declared.** Distinguishing loading, empty, error, and forbidden states, re-reading affected lists and MetricViews after a write, and preserving unsaved edits all work off declarations. Bypassing declarations forces the panel to re-implement all of them, and its version will drift from platform behavior.

Updating the UI or navigating after an operation must rely strictly on that operation's returned outcome. A change in a list does not prove an operation succeeded: the list may not have re-read yet, the record may be filtered out, or someone else may have changed it. Only the owner knows which new object was created, so the owner returns its identity in the outcome.

Buttons that only handle local page interaction (toggling a dialog, switching tabs, going back, discarding a draft) do not change business data; write them directly in the panel without registering a projection.

For concrete syntax: standard §3.1 rules 2 and 3; [Invoke owner operations](panel-authoring/recipes/invoke-owner-operations.md), [Save a form](panel-authoring/recipes/save-a-form.md).

### No business calculations or judgments in panels or components

A single business definition often appears in many places: a number on a page, a dashboard card, an agent's answer, a scheduled summary, or a workflow precondition. Writing it once in the capability layer (a MetricView for reads, an Action for writes) and referencing it everywhere keeps numbers consistent and leaves only one place to update when the definition changes. Putting it in a panel causes three failures: another consumer recalculates it and the definitions fork into two different numbers; agents answering from the MetricView disagree with the page; and rewriting the panel erases the rule without anyone noticing it ever existed. Moreover, a panel only holds the currently loaded page, so counting loaded rows as a "total" is wrong whenever a list is paged.

Components may only change how existing values are displayed: formatting dates and numbers, plugging owner-supplied values into a fixed sentence, mapping exact values to configured text, colors, or icons, or doing plain-text filtering on a list that has already been loaded in full. None of these produces a new business value or reaches a business conclusion. "More than 3 days is overdue" is a conclusion: the capability layer produces the value "overdue", and the component simply renders it as a red tag. Checking a projection's declared output for presence, equality, or zero to decide which block to show is not business calculation.

When unsure whether a value is a business calculation, ask whether it must match if it appears elsewhere and whether it must stand up to audit. If yes, put it in the capability layer — even if only one page uses it today.

For concrete syntax: standard §3.1 rules 4 and 5; [Component vs. panel responsibility](panel-authoring/recipes/component-vs-panel-responsibility.md).

### One panel works full-page, embedded, and beside a conversation

The platform treats conversing with an agent as a primary path while keeping full pages that work without an agent. When an agent brings a user to a page, it opens that same page beside the conversation rather than maintaining a separate narrow build; panels are also embedded inside other panels and mounted in other applications. Building a page once prevents two copies from diverging.

That means a panel does not know — and should not care — where it is mounted:

- **Lay out by the container's width and height, never the browser window.** A two-column layout hardcoded to window width breaks beside a conversation; sizing height by subtracting a fixed number from viewport height breaks when embedded in another panel.
- **Take context only from inputs and public state.** Paths, menu labels, and admission belong to the entry. Values shared across an application that affect content (such as the current period) are declared by the application frame, written into the address, and passed to content panels by their entries.
- **Paths for navigating to sibling entries also belong to the application**, passed into the panel as entry inputs; that way, when the same panel is reused in another application, navigation stays inside that application instead of jumping back to the original one (see [Reuse a catalog and detail across applications](management-pages.md#reuse-a-catalog-and-detail-across-applications)).

For concrete syntax: standard §3.1 rule 1; [Layout & page header](panel-authoring/recipes/layout-and-page-header.md), [Availability & narrow containers](panel-authoring/recipes/availability-and-narrow-containers.md).

### Humans and agents use the same operations

Every asset on the platform is served through its owner's interface, with two ways to use it above that interface: pages for humans and skills for agents, calling the same underlying interface. When operating a page, an agent uses the built-in "operate page" skill and the panel's page description: what it can see, fill, and execute is exactly what a person can see, fill, and execute on that page, through the same form, the same button, and the same permissions. When a user is present, the agent runs with that user's permissions, and write operations require confirmation from the initiator in the conversation by default (skipped only when the session is set to full-auto).

Keeping a single path on the page matters because two paths always diverge: adding an agent-only shortcut inside a panel, or letting an agent bypass the page to mutate data directly, gives it capabilities the page does not have, bypasses confirmation and validation, and creates two sets of rules to maintain.

For panel authors, this means:

- **Declare every state an agent needs to observe or change as public state.** Both state that controls which business content is visible (tabs, filters, selection, view mode) and state that opens a fillable business form (including a dialog that opens a blank create form) must be declared; otherwise agents cannot see what the reader is viewing or take them there. Transient display-only interactions (hover, expanded help, scroll position) stay in Vue so they do not clutter the page description. Put in the address only what someone opening a shared link needs to land in the same view: which object is viewed and which tab is open belong in the address; whether a dialog is open or which row is mid-edit does not, so opening a shared link does not pop open dialogs or enter edit mode.
- **Distinguish "unavailable right now" from "simply out of sight".** When page state means an action should not be performed right now (not in edit mode, object does not meet conditions, no permission), make the entry genuinely unavailable — unmount it or use the operation's availability condition — so agents cannot invoke it either and receive the same reason a human does. When an action is still valid and the user just needs to switch a tab or expand a section to reach it, keep the entry active while hidden. Hiding an invalid action with CSS alone leaves it callable by agents.
- **A custom button drawn by the panel is still a page entry as long as it calls a bound operation**; agents can invoke it too without separate registration.
- **The platform generates the page description; authors add only common workflows.** Write multi-step tasks and ordering notes in the panel's `recipes.md`, without copying generic component docs.

Two kinds of tasks remain human-only: picking files from the user's own device (upload, import) and fields marked secret by their owner (passwords, API keys). The first requires access to the user's device; handing the second to an agent would put secret values into conversation transcripts and model context. Agents can bring the user to the right page and let the user complete those steps directly.

For concrete syntax: standard §2.4 and §3.1 rule 9; [Flat URL parameters & deepLink](panel-authoring/recipes/url-parameters.md), [Availability & narrow containers](panel-authoring/recipes/availability-and-narrow-containers.md), [Assistant context](panel-authoring/recipes/assistant-context.md).

### Never write data on page open

Opening, refreshing, restoring from an address, selecting, or re-rendering are not explicit intentions to change business data: they happen when someone clicks a link you shared, when an agent brings a page up beside a conversation, or when the platform remounts a panel — potentially many times a day. Writing on those events mutates data without anyone confirming. Writes happen only when a user explicitly acts or an agent explicitly invokes a registered operation. A requirement like "mark as read on open" should be modeled as an explicit "Mark as read" operation triggered by a human or agent. Previews already forbid real writes, so pages that write on load fail in preview anyway.

For concrete syntax: standard §3.1 rule 6.

### Three questions of permissions

| Question | Decided by | Basis |
| --- | --- | --- |
| May this person enter this entry? | The platform's application catalogue | The grant for this entry in permission policies |
| May this person use this content? | The platform | Use grants for the panel, projections, and related objects |
| Which data may be read and which operation executed? | The owner of the data or operation | Evaluated per request for the requester's identity |

The three questions do not replace one another: entering an entry does not grant every operation inside it; keeping an entry out of the menu does not block people from opening it; hiding a button does not revoke permission. Mixing them up causes two kinds of failures: assuming hiding something makes it secure (while the owner still permits it), or assuming publishing makes an app usable (while one of the three questions still lacks a grant).

The second failure is the most common at publish time — showing up as "we published, and neither the author nor users can get in" or "they can open the page, but the list says forbidden or buttons are missing." Every cause sits in the table above:

- **Admission is granted per entry.** Appearing in the menu or being a domain administrator does not automatically grant entry. Only entries listed in the open list (`initialOpenEntryIds`) on first publication open to all domain members; detail pages excluded from the menu are still entries and must be listed too; entries added later require an administrator grant in a permission policy.
- **Objects used by an entry have their own grants.** A MetricView defaults to self-only on first publication; Action execute rights must be granted to the roles using the page — without execute permission, `panel type` does not even list that Action. When opening entries on publish, the platform grants only the dependencies the publisher is authorized to grant, listing any remaining gaps in the receipt for an administrator to complete.
- **Working for the author does not prove it works for target users.** Verify with the target users' own identities.

Decide who may enter each entry and who may execute each operation during requirement decomposition — not after publishing.

For concrete syntax: standard §2.3 and §2.4; [Application source](../GUIDE.md#application-source); configure permissions with `ontoplato-permission`.

### Do not redo what the platform already guarantees

Fetch states, post-write re-reads, public state precedence, unsaved-change confirmation before switching targets, and pre-execution confirmation and verification for agents are all handled by the platform (see standard §4). Re-implementing them inside a panel duplicates or fights platform behavior — such as manually refreshing a list after a write or popping a second switch-confirmation prompt. If a guarantee feels missing, report it to the platform rather than patching around it in a panel.

## Decomposing a business requirement across layers

When you receive a requirement, **decompose top-down from what people need to accomplish, and build bottom-up from the lowest layer**.

You decompose top-down because each layer serves the one above it: only after clarifying who needs to get what done do you know which facts, capabilities, and permissions are needed. Starting from a screen mockup or a database table produces unused models or pages that work around missing capabilities in frontend code. You build bottom-up because dependencies point in one direction: panels can only bind reads and operations that already exist, `panel type` lists only published capabilities you have permission to use, and `panel check` validates against them. Writing pages before building lower layers leaves temporary workarounds stuck inside panels.

### Start by stating who needs to do what

In plain business terms, list the groups of people involved, what each needs to see and do, and how often, plus which tasks should be handed to or assisted by an agent. Do not sketch screens or design tables yet. Entries and pages derive from this list: every task for every group must be completable at some entry.

### Map each task to its layer

Ask the following questions for every task, one per layer:

- **Which facts are involved?** List the objects, properties, and relationships to view or change, and check what already exists in the ontology (`classes`, `schema`, `relationships`); add missing ones through ontology modeling (`ontoplato-model-builder`). Values derived from rules that vary with time or definitions (such as "is overdue") are not facts — do not store them as a column and maintain them from a page. When people, departments, or positions drive permissions, use the platform's organization directory as the authority rather than duplicating them in the business ontology. A request or ticket for carrying out work is one fact, and the resulting business state once the work succeeds (for example, the equipment actually moved to another workshop) is a separate fact — record them separately and write the latter only when the work completes.
- **Which numbers or conclusions need to be read?** Plain listing, viewing one record, editing, or creating objects of a class uses the platform's generic reads — no custom MetricView needed. As soon as filtering definitions, aggregations, or judgments enter ("overdue unassigned tickets", "monthly completion rate"), it is a MetricView. Search for existing ones first (`metric-view find`) and reuse an equivalent one.
- **What needs to change?** Turn one business intent into one Action. "Dispatch" is a single Action even if it updates ticket status, writes a dispatch record, and notifies the technician. One intent per Action lets it be confirmed as a unit, authorized as a unit, and succeed or fail atomically — mutating several fields from the UI and saving cannot guarantee any of those. Actions modifying an existing object take a target; creating an object or running a global operation is targetless, with the Action returning the new object's identity in its outcome. When an Action is allowed ("status is pending dispatch") belongs in the Action's preconditions, not re-checked in the page.
- **Does it span multiple people, steps, and time?** When work moves through several steps handled by different people (or agents, or automated steps) and you need to track which step it is on and whose queue it sits in, model it as a workflow. A workflow composes Actions (N steps typically mean one initiation Action plus one handling Action per step), with the platform tracking step progress and assignees. Single-step tasks do not need a workflow; and never track workflow state in page state, where others cannot see or audit it.
- **Should it run on a schedule or event automatically?** Use a task trigger: define when, under whose identity, and which Action, workflow, or agent to run. Never build timers inside pages.
- **Who may do what and see what?** Map each task to roles, deciding which Actions they may execute, which MetricViews they may use, which rows and columns they may view, and who may handle each workflow step. Express all of this in permission configuration (`ontoplato-permission`) — neither hardcoded inside Action code nor faked by hiding UI elements.
- **Where do people do the work?** Partition entries by user group and task: who enters each entry, what they see, and what they can do — including detail pages reached only via navigation. Each entry maps to a panel composed of projections; values shared across multiple entries that affect content go in the application frame.

If decomposing down to a layer reveals something no owner provides or something outside your current scope (for example, you cannot change the ontology), stop and state what is missing, which task it blocks, and who should add it — do not paper over it in a panel. A panel workaround becomes a second copy of the rule that remains alongside the real one even after the owner adds it.

### Where agents fit

Not every application needs its own agent. By default, the bottom composer and beside-conversation shell are handled by Smart Assistant, which carries the page-operator skill to inspect, fill, and operate pages from their page descriptions; users can also switch to any other agent carrying that skill. An application needs a dedicated agent when it must play a specific business role, restrict its data scope, use specialized skills, or run unattended via task triggers; define one with `ontoplato-agent-builder`. When the page itself is a conversation, place the official conversation component inside a panel.

Defining an agent follows the same layering: keep business definitions and rules out of prompts and in the capability layer so the agent uses MetricViews and Actions, maintaining terminology and definitions as business knowledge. Definitions written into prompts diverge from the rest of the system just like calculations written into panels.

Agents act in two ways: operating a page, or invoking skills that call owner APIs directly. Operating a page can only do what exists on the page and asks the user for confirmation by default — fitting tasks people review one by one. Direct-API skills call the same owner interfaces under the user's identity, with the owner still enforcing every rule — fitting tasks with no page or no need for item-by-item confirmation. Assigning a direct-API skill to an agent authorizes it to call those APIs as the user; unlike inventing a hidden page shortcut, it never bypasses the owner and never pretends to operate a page.

### A worked example

Requirement: "Workshop staff report equipment issues, shift leaders dispatch technicians, technicians fix the issue and reporters confirm; supervisors need to see tickets unassigned for over 48 hours."

| Layer | What comes out of decomposition | Why it belongs here |
| --- | --- | --- |
| Fact | Equipment; Repair Ticket (equipment, reporter, description, status, submitted time, assignee); people and workshops from the platform's organization directory | Even without this software, the equipment and tickets exist |
| Capability | MetricView "Overdue Unassigned Tickets" (definition: pending dispatch and submitted > 48h); Actions "Submit Ticket" (targetless, returns new ticket key), "Dispatch", "Complete", "Confirm" (preconditions check status); repair workflow connecting those Actions | "48 hours" must match across the supervisor page, dashboards, and agent answers; each Action is one business intent; the work spans three roles and needs step tracking |
| Governance | Roles: Reporter, Shift Leader, Technician, Supervisor; grant "Dispatch" only to Shift Leader; Shift Leaders see only their own workshop's tickets (row permission); grant each workflow step to its role | Removing these would let anyone dispatch or view tickets across the entire plant |
| Product | Entries "My Tickets", "Dispatch Desk", "My Work Orders", "Overdue Overview", plus non-menu "Ticket Detail"; status tags map colors to capability-supplied status values; create-ticket dialog toggle is public state, not in the address | Deleting and rebuilding the UI loses zero business meaning |

Two details outside the table:

- **Agents**: When a reporter says "Lathe #3 is leaking oil" in chat, Smart Assistant opens the create form on "My Tickets", fills in the equipment and description, and submits after the reporter confirms; the reporter picks any site photo from their own device. Sending supervisors a morning overdue summary is an agent run by a task trigger under the supervisor's identity — not a timer in a page.
- **Publication**: Include "My Tickets" and "Ticket Detail" in the first-publish open list; have an administrator grant "Dispatch Desk" to the Shift Leader role; publish the MetricView so supervisors can use it; grant execute rights on each Action to its role. Then test by signing in separately as a reporter and as a shift leader.

## Reasoning through uncovered cases

Work through these questions in order — each rests on a principle above:

1. **Is it decided by the business or by the platform, and which layer is it in?** Platform-decided items are platform objects using built-in reads and management operations; business-decided items use the diagnostic table at the top, splitting anything that spans two layers. If still unsure, ask whether it must match everywhere and withstand audit, or whether removing it lets someone overstep their authority.
2. **Does that layer's owner already provide it?** If yes, reference it; if not, have the owner add it instead of working around it in a panel. Missing reads, form fields, or operations go to the capability owner. For a missing UI part, check first whether existing official components can compose it, then request an official general component from the platform; write a custom component only when the content is genuinely one-of-a-kind and makes no sense for any other object. Official component names and APIs are long-term commitments across all applications — the more whole blocks you hand-code, the less the platform and agents understand the page. When panel declarations cannot express a wiring pattern, extend the declaration rather than computing a value in template script and feeding it in.
3. **Do humans and agents walk the same path?** If an agent cannot do something on a page, check whether a human can: if a human can and the agent cannot, the page is missing a declaration (unexposed state or unbound operation) — add the declaration rather than opening a second path.
4. **Does it still work in a narrow container, embedded in another panel, and mounted in another application?**
5. **Could it write data when nobody explicitly asked it to?**
6. **Does the platform already handle this?** If yes, do not re-implement it.
7. **What happens when required data has not arrived or fails?** Show loading while in flight and show an error on failure; treat it as empty or forbidden only when the owner explicitly answers "not found" or "forbidden". Substituting defaults, empty values, or stale fallbacks hides errors and risks saving fabricated values as real data.

Any rule you derive should be able to name the specific failure it prevents; if you cannot name one, do not turn it into a rule of your own.

Two worked derivations:

- **Showing different tabs to different roles.** If the goal is keeping certain users from seeing certain data, that is Governance — use permissions; when the user lacks read permission, the owner denies it and the component renders forbidden. If different roles simply care about different views, give them separate entries and panels. Switching visible tabs by role inside a panel puts a "who may see what" rule in the product layer.
- **Batch-processing checked rows in a list.** Batch processing is one business intent: model it as a batch-capable Action declared on the list projection targeting the checked rows. Do not loop over a single-record operation from panel script — that triggers repeated confirmations and leaves partial updates if one call fails midway.

## Why implementations drift off track

None of the practices above is hard in isolation; drift almost always begins at the starting point:

- **Starting from a page.** The most concrete thing on hand is usually an old screen or mockup, so you design the layout first and figure out data second; whenever a lower layer is missing something, the quickest fix is stuffing it into the panel. Starting from what people need to accomplish makes lower-layer responsibilities obvious.
- **Porting legacy code verbatim.** Legacy pages keep fetching, calculations, and permission checks in frontend code; copying them carries all three straight into panels. An old page is a specification of what to achieve, not source code to copy.
- **Treating "checks pass and it works for me" as done.** `panel check` cannot tell if a definition sits in the wrong layer, a state went undeclared, or an entry lacks grants; working for the author proves nothing about target users.

## What "done" looks like

- Every task listed up front can be completed by target users under their own identities at the corresponding entries, and actions they should not perform are rejected by the owner.
- Tasks an agent can assist with work beside a conversation through the same page; only the two human-only categories remain outside agent execution.
- Business numbers on pages agree with MetricViews, dashboards, and agent answers; panels and components contain zero business calculations, definitions, or permission checks.
- Every panel works full-page, at narrow beside-conversation width, and embedded inside another panel.
- Passing `panel check` is only a prerequisite. Previews forbid real writes, so verify write operations on the published page under target users' identities.

For concrete verification steps, see [Check the assistant from the page](panel-authoring/guide.md#check-the-assistant-from-the-page) and [Check, preview, and publish](panel-authoring/recipes/register-and-open.md); when migrating an existing page, also see section 8 of [Migrating an Existing Page into the Product Layer](migrate-existing-page.md).
