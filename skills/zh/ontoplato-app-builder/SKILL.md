---
name: ontoplato-app-builder
description: 使用 OntoPlato SDK 组装、检查、预览并发布面板应用。适用于新建面板应用或把已有页面迁入产品层。
compatibility: 需要 Node.js 24+。平台内自动使用宿主注入地址、凭据与挂载工作区；平台外设置 ONTOMATO_URL 与 ONTOMATO_TK 或 ONTOMATO_API_KEY（或配置 application.yml）。
---

# 应用构建

**应用 ID 必须以 `app-` 开头；应用路径和入口路径一律放在 `/applications/<app-id>/` 下。**

## 应用怎样构成，本技能管哪一段

OntoPlato 是本体驱动的平台：业务数据、计算与修改的规则、谁能做什么，分别由本体里各自的拥有者维护；应用只负责呈现和操作，以产品层 Vue 面板组装，经投影使用拥有者提供的读法、指标视图（MetricView）和动作（Action）。所以构建应用要先把需求拆到各层、补齐下层，最后才是组装面板。

**动手构建或修改应用之前，先读[构建应用的原理与思路](references/methodology.md)**：它讲平台为什么这样设计、拿到需求怎样拆到各层、遇到本技能没写到的情形怎样推。写页面必须遵守的条文见[产品层规范](references/standard.md)。

本技能负责应用、入口、面板、投影与域组件：查可用读法与操作（`panel type`），按两层 SDK 目录选组件（`sdk read docs/components.md` → `sdk read docs/components/<Name>.md`），编写[应用源码目录](GUIDE.md#应用源码结构)，运行 `panel check`，预览并发布。下层由其他技能负责：

| 领域 | 对应技能 |
| --- | --- |
| 本体建模、数据映射与业务/测试数据导入 | `ontoplato-model-builder` |
| 编写动作（Action）、指标视图（MetricView）与函数 | `ontoplato-capability-builder`（本技能脚本的对应命令见 [GUIDE.md](GUIDE.md#发现与保存业务能力)） |
| 编排并发布多步业务流程与触发器 | `ontoplato-workflow-admin` |
| 配置组织、角色与入口、对象、接口及行列数据权限 | `ontoplato-permission` |
| 定义智能体 | `ontoplato-agent-builder` |
| 数据分析与委派取数 | `ontoplato-analyst` |

## 预览、发布与同步

平台内运行时，源码提交由各条对话自己掌握：

- **何时提交**：改完一处完整的改动并通过 `panel check` 等检查后再提交。
- **如何提交**：调用 `commit_files`，只提交自己改过（新增、修改或删除）的文件，并写清提交说明。
- **发布前先提交**：发布只包含已提交的内容，未提交的改动不会被发布。
- **发布前定好谁能进**：每个入口（包括不进菜单的详情页）谁能进、入口用到的指标视图和动作谁能用，在首次发布前定好，`initialOpenEntryIds` 只在首次发布时生效。写法见[应用源码结构](GUIDE.md#应用源码结构)，道理见[权限分三问](references/methodology.md#权限分三问)。

完整应用（含 `application.json`）只经应用构建器发布，且须经用户同意：平台内由用户点页面上的**发布**，或用户在对话里同意后由智能体请求该操作（默认在对话里确认，全自动会话免确认）；平台外用 `panel register <应用目录>` 交给应用构建器发布。步骤见 [GUIDE.md 检查、预览与发布](GUIDE.md#检查预览与发布)。

## 常用命令

所有命令通过 `node <this-skill>/scripts/ontomato.mjs` 运行（`<this-skill>` 指本 `SKILL.md` 所在目录；平台内自动注入回调与工作区，平台外通过 `ONTOMATO_URL` + `ONTOMATO_TK`/`ONTOMATO_API_KEY` 或 `application.yml` 连接，详见 [GUIDE.md](GUIDE.md#连接与工作区)）：

```text
sdk current                                                                # 查看当前 SDK 发行信息
sdk read docs/components.md                                                # 分组概览：每个面板可用组件一行
sdk read docs/components/<Name>.md                                         # 单个组件的完整数据、配置、插槽与事件
panel type <id> [--read <name>]                                            # 查看对象类型读法、参数、resultSchema 与操作
panel projections [--component <id>] [--object-type <typeId>] [--q <text>] # 查找可复用投影
panel scaffold <type> <new-dir>                                            # 生成目录页 + 详情页脚手架
panel check <dir>                                                          # 离线/在线校验源码、声明、样式与绑定
```

没有 `sdk list`，也没有顶层 `read ObjectType`。`<sdk-*>` 无数据界面件与 `--sdk-*` 主题变量见 `sdk read docs/components/ui-primitives.md` 与 `sdk read docs/components/theme-tokens.md`；`sdk read docs/reference.md` 为完整 API 手册，按需查阅。

## 你想做什么 → 去哪看

按当前任务选择对应行，只读需要的参考或组件页：

| 你想做什么 | 去哪看 |
| --- | --- |
| 把业务需求拆到本体各层，判断某样东西该放在哪里，或遇到本表没写到的情形 | [构建应用的原理与思路](references/methodology.md) |
| 按用途浏览可用面板组件 | `sdk read docs/components.md`（再看 `sdk read docs/components/<Name>.md`） |
| 按组件或绑定对象类型查找可复用投影 | `panel projections [--component <componentId>] [--object-type <typeId>] [--q <text>]`（先全量过滤再分页） |
| 挑选起步页面版式（目录+详情、分栏编辑、弹窗编辑、应用外框） | [页面模板](references/templates/README.md) · [面板开发指南](references/panel-authoring/guide.md) |
| 把已有页面搬进产品层 | [把已有页面搬进产品层](references/migrate-existing-page.md) · [应用拆解指南](references/app-standard/guide.md) |
| 设计与打磨工作界面及平台视觉语言 | [应用设计指南](references/application-design.md) |
| 规划页面布局、`<page-header>`、分栏、按钮分工与容器响应 | [布局与页头](references/panel-authoring/recipes/layout-and-page-header.md) · `sdk read docs/components/PageHeader.md` · `TwoPaneLayout.md` |
| 使用 `<sdk-*>` 弹窗/抽屉、通知、主题变量与 CSS 外观复写 | [控件与护栏](references/panel-authoring/recipes/controls-and-guardrails.md) · `sdk read docs/components/ui-primitives.md` · `sdk read docs/components/theme-tokens.md` |
| 跨入口跳转、扁平 URL 参数与 `deepLink` 规则 | [扁平 URL 参数与 deepLink](references/panel-authoring/recipes/url-parameters.md) |
| 决定选用默认组件、CSS 复写、`config`、插槽还是自写组件 | [组件与面板职责及复用顺序](references/panel-authoring/recipes/component-vs-panel-responsibility.md) |
| 读取投影只读输出（`usePanelOutput`）或跨成员接线 | [投影输出](references/panel-authoring/recipes/projection-outputs.md) |
| 展示列表、表格、卡片网格、页签或分组拖拽网格 | `sdk read docs/components/ObjectList.md` · `sdk read docs/components/GroupedGrid.md` |
| 列表筛选、排序，或绑定读参数与组件事件 | [绑定读参数与事件](references/panel-authoring/recipes/bind-read-parameters-and-events.md) · `sdk read docs/components/ObjectList.md` |
| 自定义表格列插槽、行详情展开或行级操作 | [列表插槽与行操作](references/panel-authoring/recipes/list-slots-and-row-operations.md) · `sdk read docs/components/ObjectList.md` |
| 展示对象头部、摘要、类型化值、提示条或引用卡 | `sdk read docs/components/ObjectHeader.md` · `ObjectSummary.md` · `TypedValue.md` · `RecordTemplate.md` · `InfoBanner.md` · `ObjectRefCard.md` |
| 构建带保存/放弃保护的新建或编辑表单（`ObjectForm`、`usePanelFormDraft`） | [保存表单](references/panel-authoring/recipes/save-a-form.md) · `sdk read docs/components/ObjectForm.md` |
| 为客户对象类绑定编辑/新建动作（含无目标动作） | [客户对象表单与动作](references/panel-authoring/recipes/customer-object-forms-and-actions.md) · `sdk read docs/components/ObjectForm.md` |
| 触发业务操作按钮、批量动作或文件上传 | [调用属主操作](references/panel-authoring/recipes/invoke-owner-operations.md) · `sdk read docs/components/OperationButton.md` · `FileUploadControl.md` |
| 嵌入指标图表、KPI 卡、计数或单成员刷新 | [离线校验与 SDK 文档](references/panel-authoring/recipes/offline-check-and-sdk-docs.md) · `sdk read docs/components/MetricChart.md` · `MetricCard.md` · `ObjectCount.md` |
| 展示本体/自定义图谱并联动一跳关系 | [图谱与关系](references/panel-authoring/recipes/graph-and-relations.md) · `sdk read docs/components/InstanceGraph.md` · `RecordGraph.md` · `ObjectRelations.md` |
| 选择子记录或浏览文件树、正文与带注释代码 | [子记录](references/panel-authoring/recipes/child-records.md) · `sdk read docs/components/ObjectTree.md` · `ObjectTextReader.md` · `AnnotatedCode.md` |
| 放置官方 `AgentChat` 或对话入口，用样式与插槽定制呈现 | [对话入口](references/panel-authoring/recipes/conversation-entries.md) · `sdk read docs/components/ConversationEntry.md` · `sdk read docs/components/AgentChat.md` |
| 在报告预览提供下载 PDF、生成看板，或发自定义产物后续动作 | 在 `AgentArtifactPreview` 上针对 `sessionTarget` 声明 `downloadReportPdf` / `createReportDashboard`，或用对话投影 ref 的 `component.requestArtifactAction(message)`；无自定义 `#artifact-actions` 插槽时保留宿主默认动作 · [报告预览与后续动作](references/panel-authoring/recipes/conversation-workbench.md#conversation-result-actions) |
| 搭建含智能体/任务导航、`AgentPicker` 与产物预览的对话工作台 | [对话工作台](references/panel-authoring/recipes/conversation-workbench.md) · `sdk read docs/components/AgentArtifactPreview.md` |
| 处理窄容器、可用性门控与紧凑插槽投影 | [可用性与窄容器](references/panel-authoring/recipes/availability-and-narrow-containers.md) |
| 对照本地 SDK 发行包离线运行 `panel check` | [离线校验与 SDK 文档](references/panel-authoring/recipes/offline-check-and-sdk-docs.md) |
| 声明应用入口、是否进菜单与谁能进入 | [应用源码结构](GUIDE.md#应用源码结构) |
| 检查、预览并发布应用源码 | [检查、预览与发布](references/panel-authoring/recipes/register-and-open.md) · [应用源码结构](GUIDE.md#应用源码结构) |
| 了解智能体读到的页面上下文，验证智能体能否操作页面 | [助手上下文](references/panel-authoring/recipes/assistant-context.md) · [运行时契约](references/panel-authoring/RUNTIME.md) |
| 编写客户动作/指标视图、完整 CLI 契约或管理页配方 | [技术指南](GUIDE.md) · [管理页配方](references/management-pages.md) · [产品层规范](references/standard.md) |

## 检查查不出的，由作者守

`panel check` 会自动拦住结构错误、非法导入（仅允许 `vue` 与 `@ontomato/sdk/panel`，禁止直接 `fetch`/`XMLHttpRequest`/`EventSource`/`WebSocket`）、第三方 UI/样式违规（禁止 `el-*`、`v-loading`、`--el-*`、`element-plus`、`:deep`/`::v-deep`）以及声明绑定错误。通过检查不等于守住了规范：读写是否只经投影和已登记的操作、业务计算和判断是否留在能力层、面板在整页、嵌入和对话旁是否都能用、打开页面时是否不写数据、智能体要看和要改的状态是否都已声明、组件是否按复用顺序选用，这些检查查不出，由作者按[产品层规范](references/standard.md)第三节守住。每一条为什么这样定、条文没写到的情形怎样推，见[构建应用的原理与思路](references/methodology.md)。

设计或打磨应用前请先阅读[应用设计指南](references/application-design.md)。需要委派取数时使用 `ontoplato-analyst` 并遵循[智能体委派](GUIDE.md#智能体委派)。
