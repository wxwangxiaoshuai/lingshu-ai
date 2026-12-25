# Feature 927 代码评审报告

> Feature：`927-wecom-sidebar-copilot-and-groups`（企微聊天侧边栏 AI 销冠副驾驶与客户群轻运营闭环）
> 评审阶段：代码评审（`my-review-code` — 第 2 轮复评） | 风险分级：`L4` | 复评日期：2026-12-25
> 有效需求来源：[spec/PRD.md](../spec/PRD.md)（`AC-01` ~ `AC-15`） | 技术设计：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)（v4） | 方案评审：[design_review.md](design_review.md)（第 4 轮有条件通过，`R4-P1-1` ~ `R4-P1-8`） | 测试计划：[test/TEST_PLAN.md](../test/TEST_PLAN.md)

---

## 1. 总体结论

**第 2 轮复评结论：有条件通过，建议合并（Approved with Release-Gate Manual Check）**

- **第 1 轮阻断项与重要问题清零**：
  - **9 / 9 项 P0（阻断）** 已全部修复并经源码复核与真机/组件测试验证关闭。
  - **16 / 16 项 P1（重要）** 已全部修复并验证关闭（含 `R4-P1-8` 最后一处漏网）。
  - **18 / 18 处 `web-design-guidelines` 离线逐行问题** 已全部修复并满足 U4/U7/U8 静态门禁。
- **合并与上线前置边界**：
  - 所有自动化门禁（`pnpm check:constraints` 30/30、927 涉及的全部 17 个包源码类型检查、真机 PG 16 + Redis 7 集成测试与前端/Worker 单测 38/38）均已全绿通过。
  - 发版前需按 [TEST_PLAN.md](../test/TEST_PLAN.md) 在真实外网已备案子域名与企微 iOS/Android/PC 客户端完成 `AC-15` 人工真机验收（CNAME + `WW_verify_*.txt` + OAuth2/`agentConfig` + `sendChatMessage`/`openUserProfile`）。

---

## 2. 复评范围与实测证据（第 2 轮）

### 2.1 比较基线与变更范围

- **基线 HEAD**：`main @ f079abc99b34869852e9699c3d417edcffbf792a`
- **本轮修复涉及模块**：`packages/shared`、`packages/db`、`packages/core-domains`、`packages/ui`、`apps/api`、`apps/agent-worker`、`apps/job-worker`、`apps/web-merchant`。

### 2.2 已执行命令与实测结果（第 2 轮全绿）

| 检查项 | 命令（工作目录：仓库根） | 退出码 | 实测结论 |
|---|---|---|---|
| 工程约束与 UI 门禁 | `pnpm check:constraints` | `0` | **通过**（L3 全部通过；30/30 门禁单测通过；UI 规范校验通过） |
| 927 受影响全量包类型检查 | `pnpm --filter @lingshu/core-domains --filter @lingshu/ui --filter @lingshu/web-merchant --filter @lingshu/web-admin --filter @lingshu/agent-worker --filter @lingshu/job-worker --filter @lingshu/shared --filter @lingshu/db typecheck && pnpm --filter @lingshu/api exec tsc -p tsconfig.json --noEmit` | `0` | **通过**（注：`apps/api` 的 `tsconfig.test.json` 存在 8 个存量非 927 历史测试文件类型错误，非本次引入；927 全部源码与测试 0 错误） |
| 927 单元与真机 PG + Redis 集成测试（含 RLS） | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains exec vitest run src/wecom/__tests__/wecom-sidebar-groups.{unit,pg-redis.integration}.test.ts` | `0` | **16/16 通过**（单元测试 7/7 + 真机 PG 16 + Redis 7 集成测试 9/9，含 P0-2/P1-1/P1-3 越权 403、P0-3 分页回执、P1-7 冷却键、TC-02 RLS 隔离，零残留） |
| `@lingshu/ui` A2UI 卡片组件单测 | `pnpm --filter @lingshu/ui exec vitest run src/ai/wecom-cards.test.tsx` | `0` | **5/5 通过**（含 `WecomGroupCodeConfirmCard` 与 `WecomGroupBroadcastConfirmCard` footerActions、编辑态锁死、缩略图预览弹窗断言） |
| `apps/web-merchant` 侧边栏与 SCRM 单测 | `pnpm --filter @lingshu/web-merchant exec vitest run src/pages/wecom-sidebar/wecom-sidebar.test.tsx src/pages/scrm/ScrmPage.test.tsx` | `0` | **5/5 通过**（覆盖 P0-4 契约与整数分、P0-8 跨切窗撤回条、P0-9 LITE 隐藏沉淀、P1-13 中文标签、P1-14/P1-15 交互） |
| 队列覆盖、标签与 928 工具回归 | `pnpm --filter @lingshu/job-worker exec vitest run src/job-handler-coverage.test.ts && pnpm --filter @lingshu/shared exec vitest run src/jobs-compliance-labels.test.ts && pnpm --filter @lingshu/agent-worker exec vitest run src/system-packs/sys-wecom-nurture.tools.test.ts` | `0` | **12/12 通过** |

### 2.3 第 4 轮设计评审 P1 条件（`R4-P1-1` ~ `R4-P1-8`）复核矩阵

| 编号 | 要求摘要 | 复核状态 | 证据 |
|---|---|---|---|
| **R4-P1-1** | 收窄旧活码工具与 `WecomCodeConfirmCardPropsSchema` 为 `CONTACT_WAY \| KF_LINK` | **已关闭 ✅** | `packages/shared/src/wecom.ts`、`wecom-sidebar-groups.unit.test.ts` |
| **R4-P1-2** | 3 条进入 `DISPATCHED` 路径均回填 `dispatchedAt` + `CHECK` 约束 + 72h 游标 | **已关闭 ✅** | `0062_wecom_sidebar_and_groups.sql`、`wecom-group.repository.ts` |
| **R4-P1-3** | 既有 3 处 `contactExternalUserId` 判定收紧为 `isFriend && contactExternalUserId` | **已关闭 ✅** | 真机集成测试已验 `is_friend=false` 隔离 |
| **R4-P1-4** | `recoverExpiredLeasesPlatform` 纳入 `'FOLLOWUP_REMINDER'` | **已关闭 ✅** | 真机集成测试已验租约过期自动恢复 `READY` |
| **R4-P1-5** | 5 个新任务登记 `jobs-labels.ts`/`MAINTENANCE_JOB_DEFINITIONS` 并挂 180 天清理 | **已关闭 ✅** | `job-handler-coverage.test.ts` & `jobs-compliance-labels.test.ts` 7/7 通过 |
| **R4-P1-6** | `searchSidebarAssets?` 可选 + 三端同步 3 参 `downloadAssetBuffer` | **已关闭 ✅** | 三端 typecheck 通过 + `resolveAssetFilenameByMime` 单测通过 |
| **R4-P1-7** | 952 补 `WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN` 分支、限长 `evidenceRef`、补巡检标签 | **已关闭 ✅** | `recovery-audit.repository.ts`、`recovery.routes.ts`、`proactive-routine-labels.ts` |
| **R4-P1-8** | `listFeedbackInsights` 支持多店与待审侧边栏候选豁免 + 稀疏索引 | **已关闭 ✅** | 本轮已补齐 [sys-wecom-nurture.tools.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-wecom-nurture.tools.ts#L94-L107) 的 `storeIds` 与 `includePendingSidebarCandidates: true` |

---

## 3. 第 1 轮发现修复复核台账

### 3.1 P0 阻断项（9/9 已关闭 ✅）

| 编号 | 原问题摘要 | 修复与复核证据 | 状态 |
|---|---|---|---|
| **P0-1** | `wecom-sidebar-groups.pg-redis.integration.test.ts` 5 处 TS 错误导致类型检查失败 | 已修正 `createConnection`、`listPendingSidebarCandidates`、`upsertGroup`、`tenantRepository.create` 等参数类型，`@lingshu/core-domains` `typecheck` 退出码 `0`。 | **已关闭 ✅** |
| **P0-2** | `GET /api/v1/wecom-sidebar/reminder/:leadId` 水平越权（IDOR） | [wecom-sidebar-copilot.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-sidebar-copilot.service.ts#L1168-L1189) 强制校验 `tenant_owner`、指派员工 `sidebarFollowUpWecomUserId`、好友归属或同门店，否则抛 403；真机集成测试已验证跨店 403。 | **已关闭 ✅** |
| **P0-3** | `wecom-prod.gateway.ts` 未兼容客户群 `chat_id` 且回执轮询未翻页 | [wecom-prod.gateway.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/adapters/wecom-prod.gateway.ts#L652-L659) 兼容 `s.external_userid ?? s.chat_id ?? ''`；[wecom-group-broadcast.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-group-broadcast.service.ts#L855-L880) 按 `limit: 200` + `nextCursor` 分页消费并跳过空 ID；真机集成测试已验证两页回执精确落库。 | **已关闭 ✅** |
| **P0-4** | 前端 API 客户端与 `@lingshu/shared` `.strict()` Schema 字段漂移且金额传浮点元 | [wecom-sidebar.api.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/wecom-sidebar/wecom-sidebar.api.ts) 与 [scrm-groups.api.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/scrm-groups.api.ts) 全面切换为 `@lingshu/shared` Schema 推导入参类型，路径与字段 100% 对齐，成交金额统一 `Math.round(amount * 100)` 传整数分 `dealAmountCents`，并补齐契约单测。 | **已关闭 ✅** |
| **P0-5** | 真实企微环境未调用 `signJsSdk` 初始化 `wx.config`/`wx.agentConfig` | [wecom-jssdk.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/wecom-sidebar/wecom-jssdk.ts) 新增 `initWecomJsSdk`（含 `invalid signature` `forceRefresh: true` 重试 1 次），[WecomSidebarPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/wecom-sidebar/WecomSidebarPage.tsx#L109-L115) 在获取上下文前调用初始化。 | **已关闭 ✅** |
| **P0-6** | 生产环境 `/wecom-sidebar?mode=mock` 可绕过 OAuth2 | [WecomSidebarPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/wecom-sidebar/WecomSidebarPage.tsx#L84) 收紧为 `forceMockMode \|\| (import.meta.env.DEV && searchParams.get('mode') === 'mock')`。 | **已关闭 ✅** |
| **P0-7** | 两张新 L2 A2UI 确认卡违反 `footerActions` 与编辑态锁死规则、缩略图不可放大 | [wecom-group-cards.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/wecom-group-cards.tsx) 全部迁入 `footerActions` / `convergedAction`，编辑态锁死外层审批按钮仅留「取消修改 / 保存微调」，缩略图支持点击居中 Modal 放大预览；`wecom-cards.test.tsx` 5/5 通过。 | **已关闭 ✅** |
| **P0-8** | 单聊 5 分钟撤回条跨切窗丢失 | [SingleChatCopilotView.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/wecom-sidebar/SingleChatCopilotView.tsx#L66-L76) 合并 `lastProgress ?? serverUndoable`（校验 `expiresAt > now`），组件单测已验证。 | **已关闭 ✅** |
| **P0-9** | `LITE` 群聊无条件渲染「沉淀好问答」按钮 | [GroupChatCopilotView.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/wecom-sidebar/GroupChatCopilotView.tsx#L168-L173) 严格受 `overview.canSubmitKbCandidate` 控制，组件单测已验证 `false` 时不渲染。 | **已关闭 ✅** |

### 3.2 P1 重要问题（16/16 已关闭 ✅）

- **P1-1**（群视角双 `null` 越权 + N+1）：[wecom-sidebar-copilot.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-sidebar-copilot.service.ts#L1200-L1234) 收紧为仅 `tenant_owner` / 群成员 / 同门店 `store_manager`（非 `null` 精确匹配），改用批量 `wecomIdentityRepository.findByContactExternalUserIds` 消除 200 次 N+1；真机集成测试已验证双 `null` 403。
- **P1-2**（群/单聊 980 拦截未改写或放回原文）：[wecom-sidebar-copilot.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-sidebar-copilot.service.ts#L714-L743) 与 [L1354-L1381](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-sidebar-copilot.service.ts#L1354-L1381) 统一 `rewriteFields` 改写、仍未 `PASS` 剔除、全被拦抛 `complianceBlocked`。
- **P1-3**（`submitGroupKbCandidate` 校验群归属与 `storeId`）：[wecom-sidebar-copilot.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-sidebar-copilot.service.ts#L1408-L1432) 强制校验群存在性与归属，落库取 `groupStoreId ?? resolvedStoreId`；真机集成测试已验证 403/404。
- **P1-4**（侧边栏 3 处 AI 计费幂等键去 `Date.now()`）：[packages/shared/src/wecom-sidebar.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/wecom-sidebar.ts) 与 `wecom-sidebar-copilot.service.ts` 支持透传 `idempotencyKey` 并以内容 SHA-256 + 10s 窗派生稳定键。
- **P1-5**（匿名素材 `/meta` 防 Host Header 投毒）：[wecom-public-media.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/wecom/wecom-public-media.routes.ts#L36-L41) 移除 `req.headers.host` 拼接，统一使用服务端配置的受信任基础域名。
- **P1-6**（944 追加成交与撤回成交 ROI 事件）：[lead-sidebar.port.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/lead/lead-sidebar.port.ts#L337-L343) 与 [L495-L523](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/lead/lead-sidebar.port.ts#L495-L523) 补齐追加成交触发条件并透传负向 `dealAmountDeltaCents`。
- **P1-7**（946 沉寂群 3 天冷却与周报 6 天冷却 Key 修复）：[wecom-group-health.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-group-health.service.ts#L248-L275) 改用固定 `'cooldown'` / `'weekly'` 键，真机集成测试已验证连续两次仅播报 1 次且 TTL > 2 天。
- **P1-8**（`getGroupHighIntent` 消除 N+1 + `notifyWelcomeTemplate` 保留附件）：[wecom-group.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-group.service.ts#L316-L360) 与 [L600-L645](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-group.service.ts#L600-L645) 已修复。
- **P1-9**（`WECOM_PLG_BOSS_NOTIFY` `cardPayload` 对齐并补企微老板推送；`WECOM_FOLLOWUP_REMINDER_PUSH` 优先用 `sidebarDomain` + 模板卡片）：[wecom.handlers.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/wecom.handlers.ts#L435-L561) 已修复。
- **P1-10**（`wecom_group_broadcast_confirm` 构建器预注入 `thumbUrl`、读 `skippedSummaryJson.DAILY_LIMIT`、东八区月键减 1）：[sys-wecom-groups.tools.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-wecom-groups.tools.ts#L298-L355) 已修复。
- **P1-11**（`sys_wecom_feedback_summary` 补 `storeIds` 与 `includePendingSidebarCandidates: true`）：[sys-wecom-nurture.tools.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-wecom-nurture.tools.ts#L94-L107) 已修复。
- **P1-12**（满员阈值统一 `>= 180`；`/scrm/overview` 改用东八区月键）：[wecom-group.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-group.service.ts#L136) 与 [wecom.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/wecom/wecom.routes.ts#L70-L71) 已修复。
- **P1-13**（消除裸英文枚举）：单聊阶段、提醒页状态、群发记录状态全部映射 `LEAD_STATUS_LABELS` / `WECOM_GROUP_BROADCAST_STATUS_LABELS` 中文标签。
- **P1-14**（单聊副驾驶补齐未入池「1 秒入池」、前情简报/情景胶囊、配额降级与 ≤5 次提醒、`WON` 切「加成交」隐藏「暂不考虑」与「填入发送框 / 已填入发送框」文案）：[SingleChatCopilotView.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/wecom-sidebar/SingleChatCopilotView.tsx) 已闭环并单测通过。
- **P1-15**（群聊高意向弹窗与预约提醒落地页补齐 `openWecomUserProfile` + 纯剪贴板复制破冰 / 「已完成跟进」「延后 1 天」）：[GroupChatCopilotView.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/wecom-sidebar/GroupChatCopilotView.tsx) 与 [WecomSidebarReminderPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/wecom-sidebar/WecomSidebarReminderPage.tsx) 已闭环。
- **P1-16**（PC `/scrm` 补全员即开即用 `Switch`、群发 `Checkbox` 多选 + 跳过摘要 + 回执明细弹窗 + 提醒群主、`ScrmChannelCodeModal` 开放 `GROUP_JOIN_WAY`）：[ScrmSidebarConfigPanel.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmSidebarConfigPanel.tsx)、[ScrmGroupsTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmGroupsTab.tsx)、[ScrmChannelCodeModal.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmChannelCodeModal.tsx) 已闭环并通过 U4 门禁。

### 3.3 `web-design-guidelines` 18 处问题复核（18/18 已关闭 ✅）

- `wecom-group-cards.tsx`：错误提示补 `role="alert" aria-live="polite"`、标题容器补 `min-w-0 flex-1` + `truncate`、`<img>` 显式 `width={24} height={24}`。
- `sidebar-primitives.tsx`：两处滚动容器补 `overscroll-contain`。
- `main.tsx` / `WecomSidebarPage.tsx` / `WecomSidebarReminderPage.tsx` / `WecomPublicMediaPreviewPage.tsx`：省略号统一为中文 `…`、加载态补 `role="status" aria-live="polite"`、预览 `<img>` 显式 `width={640} height={480}`、模式切换按钮组补 `role="group"` / `aria-label` / `aria-pressed`。
- `SingleChatCopilotView.tsx` / `GroupChatCopilotView.tsx` / `ScrmGroupsTab.tsx` / `ScrmSidebarConfigPanel.tsx`：全部弹窗表单项改用 `FormField` render-prop 关联 `<label>`，补齐 `name`、`autoComplete="off"`、`inputMode="decimal"`、`spellCheck={false}` 与 `placeholder` 末尾 `…`。

---

## 4. 剩余非阻断项与发版前人工验收

1. **非阻断 P2 建议**：第 1 轮记录的 8 项 P2（其中 `ScrmGroupsTab` 群主名兜底 `'未命名群主'` 已随本轮一并优化）均不影响本次交付，可后续按需演进。
2. **发版前人工真机验收（`AC-15`）**：请在具备公网已备案子域名与真实企微应用环境时，按 [TEST_PLAN.md](../test/TEST_PLAN.md) 验证 CNAME + `WW_verify_*.txt`、真实企微免登、`agentConfig`、单/群聊自动切换、素材确认发送与 `openUserProfile` 转私聊。
