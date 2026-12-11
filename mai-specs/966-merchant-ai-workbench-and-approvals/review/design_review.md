# 967 技术方案评审报告（Design Review）

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md) · 依据：[PRD.md](../spec/PRD.md)  
> 首评日期：2026-12-10 | **复评日期：2026-12-10** | 评审原则：MVP 最小闭环 + 真实代码核验 + 双 UI 门禁（`lingshu-ui-ux v4` / `pnpm check:constraints`）

---

## 0. 复评结论（Round 2 · 2026-12-10）

**复评结论：通过（无 P0 / P1 阻断项，可进入 T1 → T7 实施）**

**复评核验摘要**：
- 首评提出的 **2 项 P0（F-01、F-02）、3 项 P1（F-03、F-04、F-05）及 1 项 P2 归属勘误（F-06）已全部完成修订并对照真实源码核验闭环**：
  - 规则真源 [a2ui-patterns.md](../../../.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md)（§2.4、§5）与 [AGENTS.md](../../../.agents/rules/AGENTS.md)（铁律 1）均已同步落盘「工作台零抽屉」「五类预置动作契约」与「超界先与用户讨论」硬约束；
  - 实测现有 `packages/ui/src/ai/` 与 `apps/web-merchant/src/pages/WorkbenchPage.tsx` 均不含 `Drawer` / `fetch(` / `apiClient` / `window.open` / `window.location`，新增 U7/U8 门禁零存量误报；
  - 复核 `packages/shared/src/permissions.ts` 确认 `store_manager` 具备 `agent.config.manage` / `content.publish` / `lead.handoff`，`store_operator` 仅具备 `workspace.chat` 且 `agent-hitl.service.ts:250-264` 已支持专员只读查看本人发起的审批单，与审批中心三角色分流设计 100% 契合。
- 复评仅发现 **2 项极轻的 P2 实施提醒（F-08、F-09）**，均不阻断方案通过，实施 T2 时顺手对齐即可。

### 复评核验与新增提醒表

| 编号 | 原优先级 | 复评状态 | 复核证据与实施说明 |
|---|---|---|---|
| **F-01** | P0 | **已解决** | `TECH_DESIGN.md §1.3 D-03 / §2.3.1 / T2` 与 `CODE_DESIGN.md §M1` 已补齐 `userRepository/storeRepository.findByIds`；数字员工名先查 `OFFICIAL_AI_AGENT_CATALOG`，未命中时经 `withPlatformAdminTransaction` 独立查 `agentPresetRepository.listPresetsPlatform`，严守 `TenantTx`/`PlatformTx` 互斥。 |
| **F-02** | P0 | **已解决** | 四层防漂移体系已完整落入 `TECH_DESIGN.md`（T1 `a2ui-actions.ts`、T3 `LiquidSurfaceFrame` + `LiquidActionButton` + `registerA2UIBusinessCard` + U7/U8 门禁）与 `CODE_DESIGN.md §M2`，且 `a2ui-patterns.md` 与 `AGENTS.md` 已同步更新。 |
| **F-03** | P1 | **已解决** | `TECH_DESIGN.md §2.1.3 / §2.3.1 / T2` 与 `CODE_DESIGN.md §M1:176-193` 已补齐 `editDiff.changes` 摘要兜底、`preferenceCreatedId` 返回及 `LiquidActionSpec['HITL_DECISION'].preferenceSummary` 透传。 |
| **F-04** | P1 | **已解决** | `TECH_DESIGN.md §2.1.1 / T1` 与 `CODE_DESIGN.md §M1:164` 已统一引入 `HitlEditDiffSchema`（`{ changes: [...] }`），与 `agent-hitl.service.ts:360` 真实存储格式完全一致。 |
| **F-05** | P1 | **已解决** | `TECH_DESIGN.md §1.3 D-01 / §2.1.2 / T4` 与 `CODE_DESIGN.md §M3:374,398-401` 已接入 HTTP 410 短路回拉 `getSessionDetail` 快照，并显式忽略 `: keepalive` 注释帧。 |
| **F-06** | P2 | **已解决** | `TECH_DESIGN.md §1.2 / §2.1.3 / T2` 已修正为直接修改 `packages/core-domains/src/file/file-scene-policy.registry.ts`。 |
| **F-07** | P2 | 保持现状 | PRD §7 “5 项”文案口径差异不影响实现，可忽略或顺手修订。 |
| **F-08** | **P2（新增）** | 实施提醒（T2） | `CODE_DESIGN.md:28,53` 示意导入 `type DbClient`，真实仓库 `packages/db/src/client.ts:36` 导出类型为 `LingShuDb`。T2 编码时直接使用 `LingShuDb` 即可。 |
| **F-09** | **P2（新增）** | 实施提醒（T2） | `hitlApprovalRepository.list` 与 `count` 在 `status === 'PENDING'` 时应在 SQL `WHERE` 中直接叠加 `gt(hitlApprovals.expiresAt, now)`（与 `pending-count` 一致），避免未标记过期的 `PENDING` 行导致分页 `total` 与每页条数偏差；并在 `merchant-agent-governance.routes.ts` 将静态路由 `GET /agent/approvals/pending-count` 写在参数路由 `GET /agent/approvals/:approvalId` 之前。 |

---

## 1. 首评总体结论（Round 1 历史记录）

**首评结论：需要修改（修订 2 项 P0、3 项 P1 后进入实施）**（上述阻断项已于 Round 2 复评全部清零）

**总体评价与依据**：
- **架构方向正确且克制**：坚持“零 DB DDL 变更”、复用 972/971/993/980 后端底座与 `@lingshu/ui` 现有组件、用 `fetch` + `ReadableStream` 替代 `EventSource`（支持 `X-Store-Id` 与 HTTP 状态码分类）、用 `includeOfficial/enabledOnly` 保持 `GET /agent/skills` 向后兼容、用单多店纯函数防 403，整体非常贴合 MVP 思维。
- **阻断项（P0）**：对照真实源码核验后发现 2 处会直接导致编译/运行失败或后续架构漂移的高代价缺口：
  1. `CODE_DESIGN.md §M1` 的 `resolveAgentDisplayNames` 调用了**当前仓库不存在**的仓储方法，且在 `TenantTx` 中跨界查询平台表 `agent_presets`（违反铁律 7 与 T2 隔离门禁）。
  2. 「工作台 5 类预置操作组件体系」仅停留在文档表格与松散回调上，在 `@lingshu/shared`、`@lingshu/ui`、静态门禁与 AI Coding 规则中均**未形成类型收口与防漂移护栏**；且现行 `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md` 与 967「工作台零抽屉」存在规则冲突。
- **重要缺口（P1）**：`decideApproval` 未返回 `preferenceCreatedId` 且未传 `preferenceSummary` 会导致偏好沉淀链路静默失效；`editDiff` 类型定义与后端真实存储结构不匹配；SSE 网关 410 过期状态码未在客户端处理导致无效重连。

---

## 2. 关键发现汇总表

| 编号 | 优先级 | 问题摘要 | 证据位置 | 影响 | 最小修正动作 |
|---|---|---|---|---|---|
| **F-01** | **P0** | `resolveAgentDisplayNames` 调用不存在的 Repo 方法且混用 `TenantTx` 查平台表 `agent_presets` | [CODE_DESIGN.md:58-62](../design/CODE_DESIGN.md#L58-L62)；真实源码 `user.repository.ts`、`store.repository.ts`、`agent-preset.repo.ts` | 编译失败；触发铁律 7 `TenantTx`/`PlatformTx` 互斥与 T2 静态门禁阻断 | T2 显式补充 `userRepository.findByIds` / `storeRepository.findByIds`；`agent_presets` 改经 `withPlatformAdminTransaction`（或复用 `presetService`）在租户事务外独立查询 |
| **F-02** | **P0** | 5 类前端交互组件（`LOCAL_UI` ~ `HITL_DECISION`）缺乏类型契约、白名单注册表与防漂移门禁；且 `a2ui-patterns.md` 仍写“唤起右侧 Drawer” | [CODE_DESIGN.md:180-201](../design/CODE_DESIGN.md#L180-L201)；[a2ui-catalog.ts:106](../../../packages/shared/src/a2ui-catalog.ts#L106)；[a2ui-patterns.md:27](../../../.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md#L27) | 后续 968/969 及 AI Coding 极易绕过 5 类体系散写裸回调/调 API/在工作台弹 Drawer，造成安全与体验漂移 | 按本文 §4 落纸「四层防漂移体系」：在 `@lingshu/shared` 收口 5 类动作契约、`@lingshu/ui` 封闭统一执行器、接入 `check-constraints` 静态门禁、同步更新 `a2ui-patterns.md` 与 `AGENTS.md` |
| **F-03** | **P1** | `decideApproval` 未传 `preferenceSummary` 且不返回 `preferenceCreatedId`，导致 AC-04 偏好沉淀正反馈静默失效 | [CODE_DESIGN.md:192-200](../design/CODE_DESIGN.md#L192-L200)；[agent-hitl.helpers.ts:143-144](../../../apps/api/src/modules/agent/agent-hitl.helpers.ts#L143-L144)；[agent-hitl.service.ts:404-406,465](../../../apps/api/src/modules/agent/agent-hitl.service.ts#L404-L406) | 勾选「记住本次修改偏好」后后端因 `preferenceSummary` 为空直接 `return` 不落库；即使落库前端也拿不到 `preferenceCreatedId` 高亮定位 | 1）`onHitlDecide` 补齐 `preferenceSummary`（前端支持自动生成默认改稿摘要或允许编辑）；2）`writeHitlPreferenceMemoryInTx` 返回创建的 `memoryId`，`decideApproval` 返回 `preferenceCreatedId` |
| **F-04** | **P1** | `resolvedState.editDiff` 类型与后端真实存储格式不匹配 | [TECH_DESIGN.md:105](../design/TECH_DESIGN.md#L105)；[CODE_DESIGN.md:141](../design/CODE_DESIGN.md#L141)；[agent-hitl.service.ts:360](../../../apps/api/src/modules/agent/agent-hitl.service.ts#L360) | 后端落库 `{ changes: [{ field, before, after }] }`，方案强转 `Record<string, { before, after }>` 会导致 Diff 弹窗渲染错乱 | 统一使用 `{ changes: readonly { field: string; before: unknown; after: unknown }[] } \| null`（建议在 `@lingshu/shared` 定义 `HitlEditDiffSchema`） |
| **F-05** | **P1** | SSE 客户端未处理后端 410 `AGENT_STREAM_EXPIRED`，触发 6 次无效退避重连 | [CODE_DESIGN.md:315-321](../design/CODE_DESIGN.md#L315-L321)；[agent-sse.gateway.ts:78-84](../../../apps/api/src/modules/agent/agent-sse.gateway.ts#L78-L84) | 当 Redis Stream 过期或 `Last-Event-ID` 已被裁剪时，客户端卡在「正在自动续流…」反复重试 10+ 秒后才报错 | 将 `410` 纳入短路分支，新增 `onStreamExpired` 回调，触发后立即回拉 `getSessionDetail` 同步完整归档快照；同时确认 `parseSseFrame` 忽略 `: keepalive` 注释帧 |
| **F-06** | **P2** | 后端增量文件归属勘误：`registerAgentFileScenePolicies` 实际位于 `packages/core-domains` | [TECH_DESIGN.md:306](../design/TECH_DESIGN.md#L306)；真实路径 `packages/core-domains/src/file/file-scene-policy.registry.ts:54` | 实施时可能误在 `apps/api` 新建重复注册文件，导致 `agent-worker` 漏注册 | T2 直接修改 `packages/core-domains/src/file/file-scene-policy.registry.ts`，一处修改同时覆盖 API 与 Worker |
| **F-07** | **P2** | PRD §7 仍写“5 项最小增量后端契约”，与 FR-CHG-03 / TECH_DESIGN 的“7 项”不一致 | [PRD.md:219](../spec/PRD.md#L219) vs [PRD.md:133](../spec/PRD.md#L133) | 轻度文档口径不一致，不影响实现 | 修订方案时顺手对齐（或在 PRD 修订记录说明） |

---

## 3. 详细问题分析与修正建议

### F-01（P0）：`resolveAgentDisplayNames` 仓储方法缺失与 `TenantTx`/`PlatformTx` 跨界

- **核验事实**：
  - `packages/db/src/repositories/user.repository.ts` 仅有 `findById` / `listByTenant`，无 `findByIds`。
  - `packages/db/src/repositories/store.repository.ts` 仅有 `findById` / `listByTenant` / `listActiveByTenant`，无 `findByIds`。
  - `packages/db/src/repositories/agent-preset.repo.ts` 为平台级表仓储，全部方法均为 `*Platform(tx: PlatformTx, ...)`（`listPresetsPlatform` / `findByCodePlatform`），无 `findByCodes(tx: TenantTx, ...)`。
- **风险**：按当前 `CODE_DESIGN.md §M1` 编写会直接无法编译；若强行用 `TenantTx` 查 `agent_presets`，会违反 `AGENTS.md` 铁律 7 并被 `pnpm check:constraints` 门禁 T1/T2 拦截。
- **最小修正**：
  1. 在 `user.repository.ts` 与 `store.repository.ts` 分别新增 `findByIds(tx: TenantTx, tenantId: TenantId, ids: readonly UserId[] / StoreId[])`（空数组早返回 `[]`，非空用 `tenantWhere(table, tenantId, inArray(table.id, ids))`），并将这两个文件补充到 T2 变更清单。
  2. `resolveAgentDisplayNames` 改为接收 `db: LingShuDb`（或拆分租户侧 `tx` 查询与平台侧 `withPlatformAdminTransaction` 查询）：用户与门店走 `TenantTx`，数字员工名称优先查 `OFFICIAL_AI_AGENT_CATALOG` 静态表，未命中或需覆盖时再走 `withPlatformAdminTransaction` 调 `agentPresetRepository.listPresetsPlatform`（单租户数字员工总数极少，无需建复杂缓存）。

### F-03（P1）：审批改稿沉淀偏好静默丢数据与缺失 `preferenceCreatedId`

- **核验事实**：
  - `apps/api/src/modules/agent/agent-hitl.helpers.ts:143-144`：`const summary = input.preferenceSummary?.trim(); if (!summary) return;`。
  - `apps/api/src/modules/agent/agent-hitl.service.ts:404-406`：仅调用 `await writeHitlPreferenceMemoryInTx(...)`，未接收返回值，且 `decideApproval` 返回体只有 `{ approval, progressiveTrust, resume }`。
- **触发条件**：用户在 `HitlApprovalCard` 勾选「记住本次修改偏好」并点击「微调并批准」。
- **最小修正**：
  1. `writeHitlPreferenceMemoryInTx` 返回创建的 `TenantAgentMemoryId | null`；当 `rememberPreference === true` 且未显式填 `preferenceSummary` 时，后端基于 `editDiff.changes` 自动兜底生成简明中文改稿偏好摘要（或前端在勾选时展示可编辑的默认摘要输入），确保不静默跳过。
  2. `decideApproval` 返回对象补充 `preferenceCreatedId?: TenantAgentMemoryId | null`，T2 补真机集成测试覆盖。

### F-04（P1）：`editDiff` 结构与后端落库格式对齐

- **核验事实**：`apps/api/src/modules/agent/agent-hitl.service.ts:360` 写入的是 `editDiff = { changes: diff.changes }`（其中每项为 `{ field, before, after }`）。
- **最小修正**：在 `packages/shared/src/hitl-handoff.ts` 新增 `HitlEditDiffSchema`（`z.object({ changes: z.array(z.object({ field: z.string(), before: z.unknown(), after: z.unknown() })) })`），前后端（含 `resolvedState.editDiff` 与 Diff 渲染组件）统一引用该 SSOT 类型。

### F-05（P1）：SSE 410 过期帧回退快照

- **核验事实**：`apps/api/src/modules/agent/agent-sse.gateway.ts:78-84` 在 Stream 过期或 `Last-Event-ID` 已被裁剪时返回 HTTP `410`（`AGENT_STREAM_EXPIRED`）。
- **最小修正**：`consumeAgentRunSse` 增加 `if (res.status === 410) { opts.onStreamExpired(); return; }`，控制器收到后重新调用 `getSessionDetail` 同步最新 COS 归档与 DB 审批终态，不进入 6 次指数退避重连循环。

---

## 4. 专项解答：工作台五类前端交互组件的约束体系与防漂移规范

> 本节针对评审追问「五类前端交互组件如何约束？后续新增遵循什么规范？如何固化到架构与 AI Coding 中避免漂移？」给出可直接落地的四层防漂移设计。

### 4.1 为什么现在的设计会漂移？

当前 967 方案把 5 类组件（`LOCAL_UI` / `INSPECT_NAV` / `AGENT_CONTINUE` / `DIRECT_API` / `HITL_DECISION`）写在了 `PRD.md` 的表格里，但代码层（`CODE_DESIGN.md §M2`）只是一组松散的可选回调 `A2UIActionRuntime`。随着 968（连接器）、969（动态工具）、后续营销/私域卡片不断增加，必然出现 4 种漂移：
1. **越权漂移**：`lingshu.basic` 或新卡片绕过护栏直接调用写接口或拼凑审批参数。
2. **交互漂移**：开发者/AI 在工作台卡片里随手弹 `Drawer`、放两排按钮、或写 `<Button onClick={...}>` 漏掉防连点与幂等键。
3. **注册膨胀漂移**：`A2UIActionRuntime.businessHandlers` 越堆越多，每加一张卡就要改遍 `A2UISurfaceRenderer`、`WorkbenchMessageFeed`、`WorkbenchPage` 的 props 透传链。
4. **AI 记忆漂移**：规范只躺在 `mai-specs/967/` 里，后续开新 Feature 时 AI Coding 根本不会读 967 PRD，反而读到旧版 `a2ui-patterns.md`（里面还写着“点击唤起右侧 Drawer”）。

### 4.2 五类前端交互组件的硬约束矩阵（SSOT 口径）

| 动作类（`LiquidActionKind`） | 允许来源（Track） | 允许副作用 | 必填契约字段 | 统一运行时行为（框架强制托管） | 严禁红线 |
|---|---|---|---|---|---|
| **`LOCAL_UI`**<br>前端原地交互 | `basic` & `business` | **零网络请求**、仅限当前卡片/页面纯前端状态 | `kind: 'LOCAL_UI'`, `op: 'copy' \| 'toggle' \| 'tab' \| 'anchor' \| 'sort'` | 复制自动切 `✓ 已复制`（1.5s 恢复）；Tab/折叠受控键盘可访问 | 禁发请求、禁改 URL、禁弹窗 |
| **`INSPECT_NAV`**<br>居中检视与白名单导航 | `business`（`basic` 仅限只读 Modal 检视） | 仅限打开工作台**居中 `Modal`** 或跳转**白名单站内路由** | `kind: 'INSPECT_NAV'`, `target: { modalKind, refId } \| { routePath }` | 强制过 `isAllowedMerchantPath(path)` 白名单；工作台内强制只唤起居中 `Modal` | **禁外链/`javascript:`**；**工作台内严禁唤起 `Drawer`** |
| **`AGENT_CONTINUE`**<br>意图续聊 | `basic` & `business` | 仅限调用 `sendMessage + a2uiAction` 开启下一轮 Agent SSE | `kind: 'AGENT_CONTINUE'`, `actionName`, `readableIntent`, `collectForm?: boolean` | 强制过 `A2UIUserActionSchema` + `evaluateA2UIActionGuard`；自动生成 `idempotencyKey`；点击后**原地锁定「已触发」防连点** | 禁命中 8 个高危写域黑名单；禁透传 `amount/credits/role/approved` 等特权键 |
| **`DIRECT_API`**<br>白名单直调业务接口 | **仅限 `business`** | 仅限调用 `@lingshu/shared` 登记的白名单 `DirectApiActionKey` | `kind: 'DIRECT_API'`, `handlerKey`（联合枚举）, `payload`, `idempotencyKey?` | 框架统一托管 Loading、原位错误提示、卡片原地刷新；完成后可声明式衔接 `AGENT_CONTINUE` | 严禁 `basic` 触发；严禁自由拼 URL/Method；严禁跳过合规/幂等直接落不可逆写 |
| **`HITL_DECISION`**<br>强事务审批确认 | **仅限 `business`** | 仅限调用审批/授权裁决接口（`/approvals/:id/decide` 或 968 OAuth 确认） | `kind: 'HITL_DECISION'`, `approvalId \| authRequestId`, `decision`, `idempotencyKey`（必填） | 强制单卡单态单操作栏（In-Place Morph）；409 冲突自动刷新终态；成功后原地收敛 + 自动接管 `resumeRunId` SSE + 刷新侧栏角标 | 严禁非本人代批 `USER_PERSONAL`；严禁 L3 展示自动执行勾选；严禁刷新后复活按钮 |

### 4.3 四层防漂移架构落地（让“规范”变成代码与工具强制执行）

要确保规范不漂移，必须从“文档约定”升级为 **TypeScript 类型 + 统一分发器 + 静态门禁 + AI Coding 规则真源** 四层锁死：

1. **第一层：SSOT 类型契约锁死（`packages/shared/src/a2ui-actions.ts`）**
   - 在 `@lingshu/shared` 定义 5 类动作的判别联合类型 `LiquidActionSpec`（按 `kind: 'LOCAL_UI' | 'INSPECT_NAV' | 'AGENT_CONTINUE' | 'DIRECT_API' | 'HITL_DECISION'` 收口）。
   - 定义白名单 `DIRECT_API` 动作键枚举 `A2UI_DIRECT_API_KEYS`（967 先登记 `compliance.rewrite` / `compliance.check`；未来新业务必须先在此登记 PR 评审，不能在组件里私自 `fetch`）。
   - 定义白名单站内路由前缀 `ALLOWED_MERCHANT_ROUTE_PREFIXES`（下沉至 `@lingshu/shared` 而非散落在 `packages/ui`）。

2. **第二层：组件库封闭式封装（`packages/ui/src/ai/`）**
   - 所有工作台卡片必须包裹在 `<LiquidSurfaceFrame state={...}>` 内，由壳层强制约束 4 态（`skeleton / streaming / interactive / converged`）与**唯一底部操作栏槽位 `footerActions`**（从结构上杜绝卡片套卡片与双排操作栏）。
   - 提供唯一的 `<LiquidActionButton action={LiquidActionSpec} />` 与 `useLiquidActionDispatch()`：业务卡**不直接接收任意 `onClick` 调后端**，而是声明 `LiquidActionSpec`，由统一 Dispatcher 自动执行安全护栏（Track 检查、`evaluateA2UIActionGuard`、幂等键生成、防连点锁、409 终态刷新、SSE 续订、角标刷新）。
   - 开放式业务卡注册表 `registerA2UIBusinessCard(cardName, spec)` 强制要求声明 `cardName: A2UIBusinessComponentName`（受 `@lingshu/shared` 联合类型约束）与 `allowedActionKinds`，**编译期即可校验**。

3. **第三层：L3 零 Token 静态门禁（`scripts/constraints/ui-rules.mjs` / `check-constraints.mjs`）**
   - 在现有 `pnpm check:constraints`（U1–U5）基础上，新增 2 条轻量正则门禁（专盯工作台与 A2UI 目录，零误报、零 Token）：
     - **U7（工作台零抽屉门禁）**：在 `apps/web-merchant/src/pages/workbench/**` 与 `packages/ui/src/ai/**` 中，禁止导入或渲染 `Drawer`（仅允许 `Modal` / `AlertDialog`；`/approvals` 审批中心不在该目录，不受影响）。
     - **U8（A2UI 业务卡禁直调底层网络）**：在 `packages/ui/src/ai/**` 中，禁止出现 `fetch(`、`apiClient`、`window.open(`、`window.location`，确保所有网络与导航副作用必须经 5 类动作契约与宿主 Dispatcher 注入。
   - 保留现有 **U5 画廊登记门禁**：任何新增的 `@lingshu/ui` 业务卡/动作组件都必须登记到 `apps/web-admin/src/gallery/registry.ts` 并在 `/ui-preview` 可见。

4. **第四层：固化到 AI Coding 规则真源（防跨会话漂移）**
   - **更新 `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md`**：
     - 修正第 27 行“点击唤起右侧 Drawer”的旧描述，统一为「工作台内零抽屉、统一居中 `Modal`」；
     - 正式写入「§5 工作台 5 类预置操作组件与新增卡片接入规范（Checklist）」作为全仓 AI Coding 真源。
   - **更新 `AGENTS.md`（精简 1 句，不膨胀体积）**：在铁律 1 或路由表中明确“工作台对话流卡片与交互操作必须遵循 `a2ui-patterns.md` 的 5 类预置动作契约与工作台零抽屉约束”。
   - **后续新增工作台交互/卡片的 5 步标准作业程序（SOP）**：
     1. **定类**：先判定交互归属 5 类中的哪一类（优先 `LOCAL_UI` → `AGENT_CONTINUE`，仅强事务/合规改写才用 `DIRECT_API`/`HITL_DECISION`）；
     2. **登契约**：若新增业务卡或 `DIRECT_API` handlerKey，先在 `packages/shared/src/a2ui-catalog.ts` & `a2ui-actions.ts` 登记 Zod Schema 与联合类型；
     3. **沉组件**：在 `packages/ui/src/ai/` 基于 `LiquidSurfaceFrame` + `LiquidActionButton` 实现（必须覆盖 4 态 + 刷新回放终态 + 单卡单态单操作栏）；
     4. **登画廊**：登记 `apps/web-admin/src/gallery/registry.ts` 并补状态/安全/降级单测；
     5. **过门禁**：执行 `pnpm check:constraints`（含 U1–U5 + U7/U8）与 `web-design-guidelines` 离线逐行审计。

---

## 5. MVP 减法与延后检查

| 项 | 判断 | 依据 |
|---|---|---|
| 零 DB DDL 迁移、复用既有表 | **保持** | 完全满足 967 全部 AC，无迁移风险 |
| `desktopOffline` 预留插槽不造假接口（D-05） | **保持** | 避免伪造状态，触发条件清晰（桌面端心跳 API 上线后接入） |
| 5 类动作四层防漂移中的 U7/U8 门禁与 `a2ui-patterns.md` 同步 | **建议纳入本 Feature T1/T3 顺手落地** | 改动总计 < 80 行，立刻锁死 967 自身及后续 968/969 的架构边界，投入产出比极高 |
| `AGENT_CONTINUE` 历史归档持久化“已触发”状态 | **可延后（保持现状）** | 967 仅在当前会话内存中防连点锁定即可；如后续需要跨刷新记住普通按钮已点击态，可在有真实反馈后再按需扩展 |

---

## 6. 建议的修订与推进顺序

1. **修订 967 技术方案与代码附录**（修 F-01、F-02、F-03、F-04、F-05，顺手修 F-06）：
   - 补齐 `userRepository.findByIds` / `storeRepository.findByIds` 与 `agent_presets` 平台事务分离；
   - 补齐 `preferenceSummary` 兜底与 `decideApproval` 返回 `preferenceCreatedId`；
   - 对齐 `HitlEditDiffSchema` 与 SSE `410` 快照回退；
   - 在 T1/T3 纳入 `a2ui-actions.ts`（5 类动作 SSOT）、`LiquidActionButton`、U7/U8 静态门禁与 `a2ui-patterns.md` 同步更新。
2. **快速复评通过后进入实施（T1 → T7）**。
