---
name: ontoplato-app-builder
description: 按四层拆分业务需求、协调各层原子技能，并组装、预览与发布 OntoPlato 应用（application.json、入口准入、静态资源与发布）。
compatibility: 需要 Node.js 24+。平台内自动使用宿主注入地址、凭据与挂载工作区；平台外设置 ONTOMATO_URL 与 ONTOMATO_TK 或 ONTOMATO_API_KEY（或配置 application.yml）。
---

# 应用构建

本技能只负责**应用统筹与组装**：把业务需求拆到事实、能力、治理、产品四层并按需调用各层原子技能，自己只管应用定义（`application.json`）、入口与准入、静态资源、预览、提交与发布。**应用 ID 必须以 `app-` 开头；应用路径和入口路径一律放在 `/applications/<app-id>/` 下。**

## 应用怎样构成，怎么拆到各层

应用会被反复重写，所以重写时不能丢的业务数据、计算口径、操作步骤和谁能做什么，都不写在应用里，而是分四层归各自拥有者维护、在平台一处执行。依赖单向（产品 → 能力 → 事实，治理约束前三层）；动手时按人要办的事往下拆、从最底层往上建，下层缺什么由下层补，不在面板里顶上：

| 层 | 回答什么 | 放什么 |
| --- | --- | --- |
| 事实 | 有什么、现在是什么状态 | 业务类、属性、关系和记录；人员、部门和岗位以平台组织为准 |
| 能力 | 怎么算、怎么改、按什么步骤办 | 指标视图（MetricView）、动作（Action）、流程、任务触发与函数；业务知识 |
| 治理 | 谁能用哪个能力、能碰哪些数据 | 角色、动作和指标视图的授权、行列数据权限、流程步骤授权 |
| 产品 | 怎么呈现、怎么操作 | 基础组件、投影、面板、应用、智能体 |

三条边界：**事实与能力**分数据和逻辑；**能力与治理**看是不是在限制“谁能看/谁能做”（“我的单”只是查询输入属能力，“只能看本车间”属治理）；**能力与产品**看这个值要不要各处一致、经得起核对（要则属能力，仅呈现偏好属产品）。账号、应用、入口及各类定义属于平台对象（`platform:*`），用平台内置读法和管理操作。

**权限分三问，发布前先定好谁能进：**

1. **能不能进这个入口**（平台应用目录按入口授权判）：作者和共同作者总能进自己应用的全部入口，开放清单只决定别人；对其他人而言，进菜单、是域管理员都不会自动放行，首次发布列进 `initialOpenEntryIds` 的入口才对本域开放（不进菜单的详情页也要列），之后新增的入口在权限策略补授。
2. **能不能用这块内容**（平台按使用授权判）：指标视图首次发布默认仅自己；面板和投影各有使用授权。
3. **能读哪些数据、能做哪个操作**（拥有者每次请求按请求人身份判）：动作执行权要授给用页面的角色（未授权时面板类型表不列出）；隐藏按钮不等于收回权限。

## 按层调用哪个技能

每层都有单一归属的原子技能，本技能只引用它们，不重讲下层规范也不带下层命令：

| 层次与工作 | 交给哪个技能 |
| --- | --- |
| 事实层：本体建模、数据映射、关系存储与测试数据 | `ontoplato-model-builder` |
| 查询：查对象类结构、字段去重值、执行本体 DSL 问数 | `ontoplato-query` |
| 能力层：编写、试跑并发布动作（Action）、指标视图（MetricView）与函数 | `ontoplato-capability-builder` |
| 能力层（流程）：编排并发布多步工作流、Case、Praxis 账本与任务触发器 | `ontoplato-workflow-admin` |
| 治理层：配置组织、角色与入口、对象、接口及行列数据权限 | `ontoplato-permission` |
| 产品层（界面）：SDK 组件选型、自定义域组件、投影与面板编写、`panel scaffold` 与 `panel check` | `ontoplato-panel-builder` |
| 产品层（智能体）：定义智能体与能力绑定 | `ontoplato-agent-builder` |
| 分析取数与操作已发布页面 | `ontoplato-analyst` · `ontoplato-page-operator` |

## 预览、提交与发布

平台内运行时，源码提交由各条对话自己掌握：

- **何时提交**：改完一处完整改动并通过 `ontoplato-panel-builder` 的 `panel check` 等检查后提交。
- **如何提交**：调用 `commit_files`，只提交自己改过（新增、修改或删除）的文件并写清说明。
- **发布前先提交并定好谁能进**：发布只包含已提交内容；首次发布前按上节权限三问和[应用源码结构](GUIDE.md#应用源码结构)配好 `initialOpenEntryIds` 与依赖能力授权。

完整应用（含 `application.json`）只经应用构建器发布且须经用户同意：平台内由用户点**发布**，或用户同意后由智能体请求该操作（默认对话确认，全自动会话免确认）；平台外用 `panel register <应用目录>`。步骤见 [GUIDE.md 预览与发布](GUIDE.md#预览与发布)。

## 常用命令与参考

应用层命令通过 `node <this-skill>/scripts/ontomato.mjs` 运行（连接方式见 [GUIDE.md](GUIDE.md#连接与工作区)）：

```text
sdk icons                                    # 查看当前 SDK 可用于应用的图标列表
panel applications                           # 查看当前用户可导航的应用目录
panel uses <applicationId>                   # 查看当前用户可进入的某应用入口
panel preview <working|commit>               # 读取单面板工作区预览候选
panel register <dir|json|@file>              # 平台外发布应用目录或登记旧单面板材料
panel delete application <id>                # 通过属主删除试制应用
workspace <list|create|get|tree|commits|...> # 平台外管理个人工作区与提交
agent <...>                                  # 平台内委派智能体
```

| 你想做什么 | 去哪看 |
| --- | --- |
| 了解连接方式、`application.json`、入口与准入、静态资源、工作区与预览写保护 | [技术指南](GUIDE.md) |
| 把已有应用按四层拆成清单（附拆解模板与示例） | [照 OntoPlato 标准拆应用](references/app-standard/guide.md) |
| 平台外检查并发布应用、处理旧单面板登记材料 | [检查、预览与发布](references/register-and-open.md) |
| 选型 SDK 组件、写投影/面板/自定义组件、页面设计、模板与 `panel check` | `ontoplato-panel-builder` |
