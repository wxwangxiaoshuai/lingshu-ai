# 代码评审报告：945 AI 总管家开放式执行插件生态（Phase 4A）

> 评审对象：Feature `945-orchestrator-open-execution-plugin-ecosystem` 当前工作区改动（基于 `main@9d79c5e44ee43c4274d76a46ed53cca7d3fd6aa9`）
> 需求基线：[spec/PRD.md](../spec/PRD.md)（v1 · 2026-12-17） · 设计基线：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) & [review/design_review.md](design_review.md)
> 评审轮次：第 2 轮复评（2026-12-17）

---

## 1. 总体结论

- **评审结论**：**建议合并**（无未关闭 P0/P1/P2 问题）
- **核心依据**：
  - 首轮评审识别的 **2 项阻断性 P1（P1-1 / P1-2）与 3 项建议性 P2（P2-1 / P2-2 / P2-3）已全部修复并经实测复核关闭**；
  - 工程与 UI 硬约束门禁（`pnpm check:constraints`：U1–U5/U7/U8/T1/T2，16/16 规则测试）、7 个受影响包/应用的 TypeScript 严格类型检查、全部 945 单元测试及本地真机 PostgreSQL + Redis 集成测试全部全绿通过，且测试数据在 `afterAll` 零残留清理；
  - 整体架构与设计方案一致：零新建物理表、零新增第三方 npm 依赖、双 UI Skill 逐行审计 0 缺陷。

---

## 2. 范围、基线与验证证据

### 2.1 比较基线与变更指纹

- **HEAD 提交**：`9d79c5e44ee43c4274d76a46ed53cca7d3fd6aa9`（`feat(946): AI 总管家主动托管、定时例行与阈值事件巡检闭环`）
- **变更形态**：全部改动位于未暂存工作区（`staged`: 0；`unstaged`: 42 个追踪文件，+1203 / -49 行；`untracked`: 31 个文件，含本轮新增 3 个单测/真机集成测试文件与 8 个 `mai-specs/945-*` 规格文件）
- **追踪 Diff SHA-256 指纹**：
  - 首轮评审：`c75d30cdeb6525b7ba09fa7e9074279b0b70d602f0349c5484d43b7c7c1502d8`
  - 第 2 轮复评：`a5e339f841e132640dd188f4fa00341de24c868fe22650d5b3df940d09b7de48`

### 2.2 已执行验证记录（第 2 轮复评全量复验）

| 检查项 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| 工程与 UI 硬约束门禁 | `pnpm check:constraints` | `0` | 通过（SQL: 44, TS: 1313, UI: 570；16/16 规则测试通过；U1–U5/U7/U8/T1/T2 全绿） |
| 7 包/应用 TypeScript 检查 | `pnpm --filter @lingshu/{web-merchant,web-admin,api,agent-worker,job-worker,agent-runtime,ui} typecheck` | `0` | 全部 0 错误 |
| 945 共享契约单测 | `pnpm --filter @lingshu/shared test src/open-execution.test.ts src/a2ui-actions.test.ts` | `0` | 10/10 通过 |
| 945 运行时投影 + `ToolPlane` 治理管线单测 | `pnpm --filter @lingshu/agent-runtime test src/core/open-execution-runtime.test.ts` | `0` | 4/4 通过（含 Step ① 动态余额预检、Step ④ 单轮频控与合规前置早于 HITL） |
| 945 能力包单测 | `pnpm --filter @lingshu/agent-worker test src/system-packs/open-web.pack.test.ts src/system-packs/open-media.pack.test.ts` | `0` | 7/7 通过 |
| 945 UI 卡片单测 | `pnpm --filter @lingshu/ui test src/ai/open-execution-cards.test.tsx` | `0` | 2/2 通过 |
| 945 工作台 SSE Reducer 单测 | `pnpm --filter @lingshu/web-merchant test src/pages/workbench/workbench-sse-reducer.test.ts` | `0` | 5/5 通过（覆盖 `REJECTED` / `APPROVED` / `EXPIRED` 兜底 / `COMPLETED`） |
| 计费种子单测 | `pnpm --filter @lingshu/billing test src/domain/catalog-pricing.test.ts` | `0` | 6/6 通过 |
| **945 `job-worker` 真机 PG+Redis 集成测试** | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/job-worker test src/handlers/agent-hands-completion.pg-redis.integration.test.ts` | `0` | 2/2 通过（终态落盘 `mediaPatch`、Redis pubsub 推送、重复投递幂等、失败中文脱敏） |
| **945 `api` 真机 PG+Redis 集成测试 & 回归** | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api test src/modules/agent/open-execution-media.pg-redis.integration.test.ts src/modules/agent/agent-hardening.test.ts src/modules/agent/agent-projection.helpers.test.ts` | `0` | 2/2 + 7/7 通过（批量仓储跨租户隔离、跨租户取消 404、`ALREADY_COMPLETED` 竞态、幂等重入、快照水合与 `decideApproval(REJECTED)` 落盘 `mediaPatch`） |

### 2.3 验收条件（AC-01 ~ AC-07）覆盖矩阵

| AC | 核心实现位置 | 证据状态 | 说明 |
|---|---|---|---|
| **AC-01** 联网搜索闭环与溯源 | `open-web.pack.ts`, `bocha-web-search.adapter.ts`, `engine-prepare.ts`, `agent.service.ts`, `WorkbenchComposer.tsx`, `web-sources-card.tsx` | **通过** | 补齐了 `tool-plane.ts` `maxCallsPerTurn` 单轮频控单测与专项数字员工 `getCapabilities` 隔离（P2-2） |
| **AC-02** 网页安全读取与 SSRF/注入 | `open-web.pack.ts`, `html-to-markdown.ts`, `worker-app.ts`（`createSsrfSafeFetch`） | **通过** | 覆盖内网 IP、非文本 Content-Type、清洗与隔离包裹 |
| **AC-03** 生图/语音 L1 派发与成品预览 | `open-media.pack.ts`, `step-loop-tools.ts`, `agent-hands-completion.handler.ts`, `agent-session-snapshot.service.ts`, `media-generation-card.tsx`, `MediaPreviewModal.tsx` | **通过** | 已通过真机 PG+Redis 终态回调 + 快照批量水合集成测试验证 |
| **AC-04** 生视频 L2 确认、取消止损与失败零净扣 | `open-media.pack.ts`, `agent-hitl.service.ts`, `agent-media-cancel.service.ts`, `workbench-sse-reducer.ts` | **通过** | P1-1 修复经真机 PG `decideApproval(REJECTED)` + SSE Reducer 5 项单测验证；取消接口跨租户 404、`ALREADY_COMPLETED` 竞态与幂等重入经真机 PG+Redis 验证 |
| **AC-05** 余额与合规最前置阻断 | `tool-plane.ts`, `open-media.pack.ts`（`resolveDynamicQuotaEstimate` + `beforeHitlGuard`） | **通过** | 已通过 `createCoreToolPlane` 单测断言 Step ① 动态余额预检与 Step ④ 合规守卫均早于 Step ⑥ HITL |
| **AC-06** 无人值守只读模式隔离 | `system-capability-pack.ts`, `open-web.pack.ts`, `open-media.pack.ts` | **通过** | `pruneForContext` 放行 `open_web`、裁剪 `open_media` 断言通过 |
| **AC-07** UI 规范、A2UI 防漂移与 a11y | `web-sources-card.tsx`, `media-generation-card.tsx`, `MediaPreviewModal.tsx`, `WorkbenchComposer.tsx`, `registry.ts` | **通过** | `pnpm check:constraints` 全绿，P2-1 清零，双 UI Skill 逐行审计 0 缺陷 |

---

## 3. 发现与关闭复核记录

### [P1-1] L2 视频确认卡点击「取消（REJECT）」或审批超时时，实时 SSE `card.state` 被静默丢弃 — **已关闭**

- **复核依据**：
  1. [`apps/api/src/modules/agent/agent-hitl.service.ts:559-597`](../../../apps/api/src/modules/agent/agent-hitl.service.ts#L559-L597)：已将 `approval.actionType === 'media.generate_video'` 映射为 `cardKind: 'media_generation'`，并在 `REJECTED` 时附带 `mediaPatch: { status: 'CANCELLED', chargedPoints: 0, resolvedAt }`，`APPROVED` / `APPROVED_WITH_EDITS` 时附带 `mediaPatch: { status: 'GENERATING' }`；
  2. [`apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts:262-294`](../../../apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts#L262-L294)：已补充对 `cardKind === 'hitl_approval'` 且匹配 `approvalId` 的兜底收敛逻辑（`REJECTED` / `EXPIRED` → `CANCELLED`，`APPROVED` / `APPROVED_WITH_EDITS` → `GENERATING`，并置 `canDecide: false`）；
  3. 已由 [`workbench-sse-reducer.test.ts`](../../../apps/web-merchant/src/pages/workbench/workbench-sse-reducer.test.ts)（5/5）与真机 PG 集成测试 [`open-execution-media.pg-redis.integration.test.ts`](../../../apps/api/src/modules/agent/open-execution-media.pg-redis.integration.test.ts)（验证 `decideApproval(REJECTED)` 落盘载荷）实测通过。

### [P1-2] 新增后端持久化、跨租户取消与异步回调路径缺少真实 PG + Redis 集成测试 — **已关闭**

- **复核依据**：
  1. 新增 [`apps/api/src/modules/agent/open-execution-media.pg-redis.integration.test.ts`](../../../apps/api/src/modules/agent/open-execution-media.pg-redis.integration.test.ts)（2/2 通过）：在本地真机 PG + Redis 上覆盖 `findByBizRefs` / `findByIds` 跨租户隔离、跨租户取消 404 防越权、`ALREADY_COMPLETED` 竞态回传真实成品、取消幂等重入、会话快照刷新批量水合（`SUCCEEDED` 成品 + `APPROVED` 窗口期 `GENERATING`）及 `decideApproval(REJECTED)` 落盘 `mediaPatch`，并在 `afterAll` 清理全部测试租户行；
  2. 新增 [`apps/job-worker/src/handlers/agent-hands-completion.pg-redis.integration.test.ts`](../../../apps/job-worker/src/handlers/agent-hands-completion.pg-redis.integration.test.ts)（2/2 通过）：在本地真机 PG + Redis 上覆盖 `SUCCEEDED` 终态落盘 `card/state_updated` + Redis `:committed`/`turn_wake` 推送 + 重复投递幂等、`FAILED` 英文底错清洗为中文提示且 `chargedPoints: 0`，并在 `afterAll` 彻底清理数据与订阅连接；
  3. 扩充 [`packages/agent-runtime/src/core/open-execution-runtime.test.ts`](../../../packages/agent-runtime/src/core/open-execution-runtime.test.ts)（4/4 通过）：覆盖 `createCoreToolPlane` Step ① `resolveDynamicQuotaEstimate`、Step ④ `maxCallsPerTurn` 与 `beforeHitlGuard` 早于 Step ⑥ HITL。

### [P2-1] `MediaGenerationCard` 视频成品按钮量词错配 & 底部提示词截断缺少 `min-w-0` — **已关闭**

- **复核依据**：[`packages/ui/src/ai/media-generation-card.tsx:210-216`](../../../packages/ui/src/ai/media-generation-card.tsx#L210-L216) 已改为 `speech → '重新合成'`、`video → '再生成一条'`、`image → '再生成一张'`；[`packages/ui/src/ai/media-generation-card.tsx:387`](../../../packages/ui/src/ai/media-generation-card.tsx#L387) 已改为 `className="min-w-0 flex-1 truncate"`。

### [P2-2] 专项数字员工下 `GET /capabilities` 仍将 `webSearch.enabled` 置为 `true` — **已关闭**

- **复核依据**：[`apps/api/src/modules/agent/agent.service.ts:146-155`](../../../apps/api/src/modules/agent/agent.service.ts#L146-L155) 已增加 `isOrchestrator = agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE` 判断，非总管家返回 `{ enabled: false, defaultMode: 'OFF', unavailableReason: '仅 AI 总管家支持通用联网搜索' }`。

### [P2-3] 计费单测标题与断言条数轻微不一致 — **已关闭**

- **复核依据**：[`packages/billing/src/domain/catalog-pricing.test.ts:26`](../../../packages/billing/src/domain/catalog-pricing.test.ts#L26) 已更新为「9 条计量规则」，6/6 通过。

---

## 4. 双 UI Skill 专项审查结论（`lingshu-ui-ux` + `web-design-guidelines`）

### 4.1 `lingshu-ui-ux` 核查

- 零紫色 / 三层 Token / 零原生表单控件 / `apps/*` 零颜色字阶圆角阴影类（U1–U4）：**通过**（`pnpm check:constraints` 0 违例）。
- 工作台零抽屉（U7）：**通过**（`MediaPreviewModal` 基于 `@lingshu/ui` `Modal size="xl"`）。
- A2UI 五类动作防漂移与零裸 `fetch`（U8）：**通过**。
- 画廊登记（U5）：**通过**。

### 4.2 `web-design-guidelines` 离线逐行审计（`file:line`）

```text
## packages/ui/src/ai/web-sources-card.tsx
✓ pass

## packages/ui/src/ai/media-generation-card.tsx
✓ pass

## apps/web-merchant/src/pages/workbench/MediaPreviewModal.tsx
✓ pass

## apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx (lines 621-661)
✓ pass
```

---

## 5. 剩余非阻断说明（业务验收缺口）

- 开发侧验证与真机 PG + Redis 集成测试已全部齐备，无代码评审阻断项；
- 浏览器端到端手工/自动化业务验收（工作台三态芯片切换、`WebSourcesCard` 折叠展开、`MediaGenerationCard` 五态与刷新回放、`MediaPreviewModal` `Esc` 键与窄窗布局）及 `test/TEST_PLAN.md` 尚未创建，交由编排者/用户按需安排。
