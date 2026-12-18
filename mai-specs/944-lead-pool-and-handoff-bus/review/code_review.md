# 代码评审报告：944-lead-pool-and-handoff-bus

> 评审对象：Feature 944 统一线索模块与跨 Agent 线索交接总线 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（AC-01 ~ AC-07） | 技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) | 方案评审：[review/design_review.md](design_review.md) | 评审日期：2026-12-17

[返回需求简报](../BRIEF.md) | [查看 PRD](../spec/PRD.md) | [查看技术方案](../design/TECH_DESIGN.md)

---

## 2026-12-18 修复复评

**944 原 P1-1 至 P1-5 和两项验证缺口均已关闭。全仓回归仍有失败，保留待合并状态。** 以下结论以工作区相对 `7eed56a` 的改动为准。三位独立评审者分别复核交接与恢复、租户隔离与并发、UI 与门店上下文，二次复核均确认原阻断已关闭。下方 12 月 17 日初评保留作历史记录。

| 项目 | 复核证据 |
|---|---|
| P1-1 | `packages/core-domains/src/lead/lead-handoff-bus.service.ts:176,357,438–442` 校验手动重派源会话写权限、补主线程、排除首次工具派发补丁。结算锁行，只让最新单修改线索。旧单保留自己的事件与活动记录。 |
| 超时与恢复 | `apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts:625–629` 调用 `packages/core-domains/src/agent-ops/handoff-expiry.ts:17–34`，在同一租户事务中标记过期并降级，提交后通知。真实扫描覆盖回滚、重扫、幂等与旧单晚到。 |
| P1-2 | `packages/db/src/repositories/lead.repository.ts:398–475` 按租户、门店和时间在 PG 分组及统计原因。10 万行单租户合成数据、10 店同渠道、预热后各 20 次，仓储首页 20 条 P95 124.5 ms，首触渠道聚合 P95 175.9 ms。代表性 EXPLAIN ANALYZE 有索引扫描及 GroupAggregate。数据在事务中回滚。未覆盖高基数对象分组及并发 HTTP 压测。 |
| P1-3 | `lead.repository.ts:111–120,513,550` 两段扫描在 LIMIT 前过滤动态阈值和冷却时间，门店配置优先。成员批量加载。回归用例将候选上限设为 1，验证已提醒及未到期普通线索均不会挤掉高意向线索。 |
| P1-4 | `packages/core-domains/src/lead/lead-ingest.service.ts:106–110,376–396` 识别直接及 cause 包装的 23505，新事务最多重试一次。真机并发测试验证最终合拢，未强制每轮均命中冲突分支。 |
| P1-5 | `LeadDetailModal.tsx:161` 预约跟进，`LeadCenterPage.tsx:144,462,566,571` 将筛选门店传至复盘、录入与 CSV。双 UI 静态复评核对 `LeadCreateImportModal.tsx:222`、`LeadSettingsModal.tsx:264,292` 的开关名称与规则启停。未做浏览器人工走查。 |

### 真机与静态验证

- 共享开发库为 PG 17.12，已登记 0044。隔离 PostgreSQL 16.14 + Redis 7.4.12 从空库执行 `pnpm --filter @lingshu/db migrate`，0044 登记恰好一次。真机测试显式注入 TEST_DATABASE_URL、TEST_RLS_DATABASE_URL（非超级用户 lingshu_app）及 TEST_REDIS_URL。
- `apps/api/test/lead-center.http.test.ts` 2/2，含真实 Fastify 路由、AgentHandoffService、跨店权限、脱敏审计、无源单鉴权、会话隔离、重派及回放。目标完成由测试在真实事务驱动状态转换与结算，超时使用推进的扫描时间与生产处理函数，未启动真实模型或等待 24 小时。
- 944 领域及 946 主动托管 9/9，960 交接与 sys_lead 4/4。末轮清点 PG public 仅迁移表有数据，Redis 仅有 4 个队列 meta 键，隔离容器随验证销毁。
- `pnpm typecheck` 27/27，`pnpm check:constraints` 通过，U6 文件体量仍有非阻断提示。商家端修正导航期望后完整复跑 149/149。共享契约 114/114，UI 193/193，job-worker 13/13。

### 全仓回归限制

`pnpm test --force --continue --concurrency=2` 未全绿。首轮共享库并行执行时 944 过期扫描未找到目标单，分库串行及独立复跑均通过。并行消费者干扰的具体来源尚未确认，运行该组测试应隔离数据库。961 双轨 SSE 一次时序断言失败，单文件复跑 3/3。

在独立库对当前工作区及 `git archive 7eed56a` 源码分别执行 API 和 Agent Worker 的 `vitest run --no-file-parallelism --testTimeout=30000 --hookTimeout=30000`，按失败用例全名取交集。API 12 项同名失败涉及 971 记忆长度、972 Runtime、969 连接器、985 目录与计量、995 积分和 994 订单。Agent Worker 4 项同名失败均在 `worker-app.pg-redis.integration.test.ts`。这些失败在基线也可复现，未修改对应断言或放宽业务校验。全仓通过条件仍未满足。

---

## 2026-12-17 初评存档

## 1. 总体结论

**评审结论：修改后重新审查（存在 5 项阻断性 P1 缺陷 + 2 项合并前置验证缺口）**

- **亮点与已达标项**：
  - 核心领域边界清晰，依赖反转（`LeadAgentHandoffExecutorPort`）、`agent_handoffs` 通用业务实体扩展（`biz_entity_type` / `biz_entity_id`）、`listVisible` 白名单隔离（仅 `USER_CHAT`）、`TurnSettlementHook` 解耦及 `resolveBackgroundTenantContext` 均严格按二轮方案评审收口落地；
  - 静态门禁全绿：`pnpm typecheck`（27/27 包通过）、`pnpm check:constraints`（含 T1/T2 租户隔离、L3 规范、U1–U5/U7/U8 UI 门禁 0 违例）、受影响包纯单元测试全部通过；
  - UI 基础规范合规：零紫色、零原生 HTML 表单控件、零 `Drawer`（4 个业务浮层均用居中 `Modal`，删除规则用 `AlertDialog`）、无裸内部 ID 主展示、`LeadHandoffCard` 严格收口在 5 类 `LiquidActionKind`。
- **暂不建议合并的原因**：
  1. 存在 5 项已确认的 P1 阻断缺陷（工作台重试交接后卡片终态断链与首次派发误写事件、10 万级 ROI 聚合全量拉内存违背 NFR-02、防漏单巡检未过滤冷却期导致饥饿及 N+1 查询、并发去重缺 PG `23505` 冲突重试兜底、`/crm` 遗漏 `nextFollowUpAt` / 多店筛选 / 规则启停及 2 处 `Switch` a11y 缺口）；
  2. 本地 PostgreSQL 16 未启动（`ECONNREFUSED 127.0.0.1:5432`），`0044` 迁移与全部真机 PG+Redis 集成测试尚未执行，且 T5 承诺的 `apps/api/test/lead-center.http.test.ts` 尚未补齐。

---

## 2. 评审范围与验证证据

### 2.1 比较基线与变更范围

- **Git HEAD**：`2e86c82bcc5c32b258a3e499aa603c5f4554e461`（`main`）
- **变更范围**：当前工作区 unstaged 修改（43 个文件，+795 / -131，其中 `mai-specs/943-*`、`docs/technical-debt/*` 属无关工作区文件，不纳入本 Feature 评审）及 944 新增未跟踪文件（涵盖 `packages/shared`、`packages/db`、`packages/core-domains`、`packages/agent-runtime`、`packages/ui`、`apps/api`、`apps/agent-worker`、`apps/job-worker`、`apps/web-merchant`、`apps/web-admin`）。
- **检查限制**：本地 PostgreSQL 16（`127.0.0.1:5432`）未启动，所有依赖真实 PG 的集成测试均无法执行；本地 Redis（`127.0.0.1:6379`）可连通。

### 2.2 已执行命令与结果

| 检查项 | 执行命令 | 退出码 | 实际结果 |
| --- | --- | --- | --- |
| 全仓类型检查 | `pnpm typecheck` | 0 | 27/27 包通过 |
| 工程与 UI 约束门禁 | `pnpm check:constraints` | 0 | L3 + T1/T2 + U1–U5/U7/U8 全部通过（0 阻断违例） |
| 共享契约单测 | `pnpm --filter @lingshu/shared test` | 0 | 24 个测试文件 / 114 用例通过（含 `lead.test.ts`、`a2ui-actions.test.ts`、`system-capability-pack.test.ts`） |
| 线索纯领域单测 | `pnpm --filter @lingshu/core-domains exec vitest run src/lead/domain/lead-domain.test.ts` | 0 | 7/7 通过 |
| 总管家 `sys_lead` 单测 | `pnpm --filter @lingshu/agent-worker exec vitest run src/system-packs/sys-lead.pack.test.ts` | 0 | 3/3 通过 |
| UI `LeadHandoffCard` 单测 | `pnpm --filter @lingshu/ui exec vitest run src/ai/lead-handoff-card.test.tsx` | 0 | 2/2 通过 |
| 商家端导航路由单测 | `pnpm --filter @lingshu/web-merchant exec vitest run src/layout/merchant-nav.test.ts` | 0 | 4/4 通过 |
| 真机 PG+Redis 集成测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains test -- src/lead/lead.pg-redis.integration.test.ts` | 1 | **受阻**：`connect ECONNREFUSED 127.0.0.1:5432`（本地 PG 未启动） |

### 2.3 验收标准（AC-01 ~ AC-07）覆盖核对

| AC | 核心实现状态 | 自动化测试 / 证据状态 | 缺口说明 |
| --- | --- | --- | --- |
| AC-01（多来源入池/归因/去重合拢/CSV） | 已实现（缺 PG `23505` 冲突重试） | 纯领域单测通过；真机集成测试未跑通 | 见 **P1-4** 及待验证 #1 |
| AC-02（跨 Agent 交接/降级绝不丢单/破冰建议） | 已实现（重派终态断链） | `sys-lead.pack.test.ts` 通过；集成测试用了 `fakeHandoffExec` | 见 **P1-1** 及待验证 #2 |
| AC-03（6 态/追加成交/分域/反向 ROI） | 已实现（ROI 聚合全量拉内存） | 纯领域单测通过；真机集成测试未跑通 | 见 **P1-2** 及待验证 #1 |
| AC-04（`/crm` 线索中心/脱敏审计/单多店/权限） | 部分缺口（缺预约时间/多店筛选/规则启停） | **缺 HTTP API 集成测试**（`lead-center.http.test.ts` 未创建） | 见 **P1-5** 及待验证 #2 |
| AC-05（总管家 `sys_lead` 与 `lead_handoff` 回放） | 重派终态同步断链 + 首次派发误写事件 | `LeadHandoffCard` 2 用例通过；缺刷新回放集成测试 | 见 **P1-1** 及待验证 #2 |
| AC-06（0 积分防漏单定时提醒） | SQL 漏滤冷却期 + 循环内 N+1 查成员 | 真机集成测试未跑通 | 见 **P1-3** 及待验证 #1 |
| AC-07（门禁全绿 + 双 UI 审计 + 零残留） | 静态门禁全绿；`Switch` 有 2 处 a11y 缺口 | 离线双 UI 审计完成；真机清理未执行 | 见 **P1-5** 及待验证 #1 |

---

## 3. 关键发现（按优先级排序）

### P1-1（阻断）：工作台降级卡片重试后终态回写断链，且首次正常派发误写「已重新派发」事件

- **位置**：
  - `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:1050-1055`
  - `apps/api/src/modules/lead/merchant-lead.routes.ts:194-206`
  - `packages/core-domains/src/lead/lead-handoff-bus.service.ts:286-299, 342-378, 492-531`
  - `apps/agent-worker/src/system-packs/sys-lead.pack.ts:286-294`
- **归因与证据**：本 Feature 新增；静态调用链已证实。
- **触发条件与问题机制**：
  1. 用户在工作台点击降级态 `lead_handoff` 卡片的「重试交接」（`DIRECT_API: lead.retry_handoff`）时，`useWorkbenchController.ts:1050-1055` 仅传入 `sourceSessionId` 与 `cardRefId`（未传 `sourceThreadId`/`sourceTurnId`）。`lead-handoff-bus.service.ts:286-299` 要求三者同时非空才构造 `origin.kind = 'SESSION'`，否则回落为 `BACKGROUND`，导致 `agent_handoffs.source_session_id` 落库为 `NULL`。虽然重派当下第 342 行把卡片改成了 `DISPATCHED`，但当目标数字员工完成执行或 24h 超期时，`settlement-hooks.ts:129` 与 `lead-handoff-bus.service.ts:492` 因 `sourceSessionId === null` 跳过写回 `card/state_updated`，工作台卡片将永久卡在 `DISPATCHED`（违反 AC-05 ④）。
  2. 反向地，`sys_lead_handoff`（`sys-lead.pack.ts:286-294`）首次正常派发时也同时传入了 `sourceSessionId` 与 `cardRefId`，触发 `lead-handoff-bus.service.ts:342` 在工具返回 `__a2uiSurfaces` 之前提前写入一条 `summary: '已重新派发给…'` 的 `card/state_updated` 冗余事件。
- **最小修复**：
  1. 在 `lead-handoff-bus.service.ts` 中，当 `input.sourceSessionId` 非空但缺少 `sourceThreadId` 时，先查 `agentThreadRepository.findPrimaryBySession` 补齐 `threadId`，并允许 `agent_handoffs` 记录 `sourceSessionId`（即使 `sourceTurnId` 为 `null`），确保终态钩子与过期扫表都能定位原工作台会话推送 `card/state_updated`；
  2. `lead-handoff-bus.service.ts:342` 增加 `input.triggerSource !== 'AGENT_TOOL'` 判断，仅在重派路径写入 `DISPATCHED` 补丁，避免首次正常派发误写「已重新派发」。
- **复验方式**：补充集成测试验证「降级卡重试 → 目标会话 `COMPLETED` → `projectDisplayMessages` 回放终态为 `COMPLETED` 且 `canRetry: false`」。

### P1-2（阻断）：`LeadAttributionQueryPort` 全量拉取线索到 Node 内存聚合，不满足 10 万级 P95 < 300ms（NFR-02）

- **位置**：
  - `packages/db/src/repositories/lead.repository.ts:362-381`
  - `packages/core-domains/src/lead/lead-attribution-query.service.ts:74-145`
- **归因与证据**：本 Feature 新增；静态源码已证实。
- **触发条件与问题机制**：`listForAttributionSummary` 无 `LIMIT` 且全列 `SELECT *`（包含 `phone_ciphertext`、`metadata_json` 等大字段）拉取租户时间范围内的全部线索行至 Node 进程遍历计数。每次进入 `/crm` 均会调用 `GET /api/v1/merchant/leads/summary`，在 10 万级线索规模下会触发严重内存与延迟抖动，直接违背 NFR-02。
- **最小修复**：将聚合下推至 PostgreSQL（在 `lead.repository.ts` 中使用 `GROUP BY` + `COUNT(*) FILTER (WHERE ...)` + `SUM(deal_amount_cents) FILTER (WHERE ...)`，拆分为分组漏斗、`LOST` Top 分布、`INVALID` Top 分布 3 条轻量 SQL 并行执行）。
- **复验方式**：真机 PG 执行 `EXPLAIN` 验证命中索引且 10 万级数据聚合无全表大载荷回传。

### P1-3（阻断）：防漏单 SLA 巡检 SQL 未过滤 24h 冷却期导致漏报饥饿，且循环内存在 N+1 查成员（BR-09 / 宪章 #11）

- **位置**：
  - `packages/db/src/repositories/lead.repository.ts:384-411`
  - `packages/core-domains/src/lead/lead-sla-sweep.service.ts:62-125`
- **归因与证据**：本 Feature 新增；静态源码与 `check:constraints` `[P2]` 提示均已证实。
- **触发条件与问题机制**：
  1. `listSlaAndFollowUpCandidates` 使用 `.limit(200)` 拉取 `status = 'NEW' AND last_followed_at IS NULL` 的线索，但 SQL `WHERE` 未过滤 24h 内已告警记录（`sla_alerted_at` / `followup_alerted_at`），也未排序。当租户存在 ≥ 200 条已告警但暂未跟进的旧线索时，新超期线索将被挡在 `LIMIT 200` 之外永久漏报；
  2. `lead-sla-sweep.service.ts:74, 102` 在 `for` 循环中逐条调用 `resolveLeadAlertRecipients` → `userRepository.listByTenant`，形成明显 N+1 查询。
- **最小修复**：
  1. 在 `listSlaAndFollowUpCandidates` 的 SQL `WHERE` 中增加 `or(isNull(leads.slaAlertedAt), lte(leads.slaAlertedAt, cooldownBefore))`（`dueFollowUp` 对 `followupAlertedAt` 同理）并按 `firstTouchAt ASC` / `nextFollowUpAt ASC` 排序；
  2. 在 `runSweepForTenant` 进入循环前一次性拉取 `userRepository.listByTenant(tx, tenantId)` 传入接收人解析纯函数。
- **复验方式**：在 `lead.pg-redis.integration.test.ts` 中验证已告警线索不占配额且新超期线索可稳定命中。

### P1-4（阻断）：并发入池缺少 PG 唯一约束冲突（`23505`）捕获重试兜底（NFR-01）

- **位置**：`packages/core-domains/src/lead/lead-ingest.service.ts:369-382`
- **归因与证据**：本 Feature 新增；对照 `TECH_DESIGN.md §3` 风险缓解措施核实缺失。
- **触发条件与问题机制**：`ingestLead` 仅按最高优先级身份键加单个 Redis 锁。当并发请求 A 带 `phone + wecomUid`（锁 `phoneHash`）、请求 B 仅带 `wecomUid`（锁 `wecomUid`），或无唯一身份标识（`dedupKey === null`）时相同 `idempotencyKey` 并发重放，两请求会同时进入事务并撞上 `uq_leads_tenant_*` 或 `uq_lead_touchpoints_tenant_idem`，当前未捕获 PG `23505` 错误会直接向调用方抛出 500。
- **最小修复**：在 `ingestLead` 外层捕获 PG `code === '23505'`（含 drizzle 包装的 `cause?.code`），最多重试 1 次 `executeTx()` 即可命中既有幂等触点或既有线索完成合拢。
- **复验方式**：在 `lead.pg-redis.integration.test.ts` 增加同 `idempotencyKey` 无身份并发重放与跨身份键并发入池测试。

### P1-5（阻断）：`/crm` 线索中心遗漏 PRD UI-01/FR-06/FR-07 关键交互项，且 2 处 `Switch` 缺可访问名称

- **位置**：
  - `apps/web-merchant/src/pages/crm/LeadCenterPage.tsx:168-257, 315-391`
  - `apps/web-merchant/src/pages/crm/LeadDetailModal.tsx:311-445`
  - `apps/web-merchant/src/pages/crm/LeadSettingsModal.tsx:232-258, 271`
  - `apps/web-merchant/src/pages/crm/LeadCreateImportModal.tsx:214`
- **归因与证据**：本 Feature 新增；对照 PRD UI-01/FR-06/FR-07 及双 UI 门禁逐行核实。
- **问题明细**：
  1. **预约跟进时间闭环缺失（FR-06 / UI-01）**：`LeadDetailModal.tsx` 未提供 `nextFollowUpAt` 编辑控件，`LeadCenterPage.tsx` 表格缺少「下次跟进时间（逾期标橙）」列，商家无法通过 UI 设定预约回访时间以衔接 AC-06；
  2. **多店筛选、跟进人筛选与规则启停缺失（FR-07 / UI-01）**：`LeadCenterPage.tsx:315-391` 缺少多店门店下拉（单店隐藏）与跟进人下拉；`LeadSettingsModal.tsx:232-258` 归因规则列表缺少启停 `Switch`（后端 `PATCH /leads/attribution-rules/:ruleId` 已就绪）；
  3. **可访问性缺陷（`web-design-guidelines` P1）**：`LeadCreateImportModal.tsx:214` 与 `LeadSettingsModal.tsx:271` 两处 `<Switch>` 均未绑定 `aria-label` 或 `id`/`htmlFor`。
- **最小修复**：补齐 `LeadDetailModal` 下次跟进时间输入与列表列、多店门店下拉、规则列表启停 `Switch`，并为全部 `Switch` 补齐 `aria-label`。
- **复验方式**：`pnpm check:constraints` + `web-design-guidelines` 复查 + 浏览器走查 AC-04/AC-06。

---

## 4. 双 UI 门禁审计清单（`lingshu-ui-ux` + `web-design-guidelines`）

### 4.1 `lingshu-ui-ux` 核查

- 零紫色、零十六进制/任意值类、零原生 `<button>`/`<input>`/`<select>`/`<textarea>`、零 `Drawer`、无裸 ID 主展示、白底表头与无灰块 `MetricCapsule`、宽表操作列 `sticky: 'right'`：**全部通过**。

### 4.2 `web-design-guidelines` 离线逐行审计（`file:line`）

```text
## packages/ui/src/ai/lead-handoff-card.tsx
✓ pass

## apps/web-merchant/src/pages/crm/LeadCreateImportModal.tsx
apps/web-merchant/src/pages/crm/LeadCreateImportModal.tsx:214 - [P1] Switch missing aria-label or label association
apps/web-merchant/src/pages/crm/LeadCreateImportModal.tsx:184 - [P2] TextInput missing name & autoComplete="off"
apps/web-merchant/src/pages/crm/LeadCreateImportModal.tsx:194 - [P2] TextInput missing name & autoComplete="off"
apps/web-merchant/src/pages/crm/LeadCreateImportModal.tsx:204 - [P2] TextInput missing name & autoComplete="off"
apps/web-merchant/src/pages/crm/LeadCreateImportModal.tsx:135,149,188,198,208 - [P2] placeholder missing trailing "…"

## apps/web-merchant/src/pages/crm/LeadSettingsModal.tsx
apps/web-merchant/src/pages/crm/LeadSettingsModal.tsx:271 - [P1] Switch missing aria-label or label association
apps/web-merchant/src/pages/crm/LeadSettingsModal.tsx:173 - [P2] TextInput missing name & autoComplete="off"
apps/web-merchant/src/pages/crm/LeadSettingsModal.tsx:177,203 - [P2] placeholder missing trailing "…"

## apps/web-merchant/src/pages/crm/LeadDetailModal.tsx
apps/web-merchant/src/pages/crm/LeadDetailModal.tsx:341 - [P2] quick deal pill `.toFixed(0)` truncates fractional yuan (e.g. 9950 cents → ¥100)
apps/web-merchant/src/pages/crm/LeadDetailModal.tsx:362 - [P2] TextInput missing name & autoComplete="off"
apps/web-merchant/src/pages/crm/LeadDetailModal.tsx:356,366,395,421 - [P2] placeholder missing trailing "…"

## apps/web-merchant/src/pages/crm/LeadCenterPage.tsx
apps/web-merchant/src/pages/crm/LeadCenterPage.tsx:99-126 - [P2] keyword search triggers un-debounced dual API calls on every keystroke
apps/web-merchant/src/pages/crm/LeadCenterPage.tsx:292-296 - [P2] degraded MetricCapsule not clickable to filter DEGRADED leads (per UI-01)

## apps/web-merchant/src/pages/crm/LeadAttributionReviewModal.tsx
✓ pass
```

---

## 5. 待验证事项（合并前置条件）

1. **启动本地 PostgreSQL 16 并跑通全量真机集成测试（阻断合并）**：
   - **现状**：本次执行 `lead.pg-redis.integration.test.ts` 因 `ECONNREFUSED 127.0.0.1:5432` 未通过；`0044_lead_pool_and_handoff_bus.sql` 迁移尚未在真机 PG 验证。
   - **完成条件**：启动本地 PG 16，执行迁移 `0044`，传入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL` 跑通 `lead.pg-redis.integration.test.ts` 及 946（`proactive-routine.pg-redis.integration.test.ts`）/ 960（`pg-delegation-handoff.pg-redis.integration.test.ts`）回归测试，并确认 `afterAll` 清理后 PG 与 Redis 零脏数据残留。
2. **补齐 T5 承诺的 HTTP API 与真实 Handoff 集成测试（阻断合并）**：
   - **现状**：`TECH_DESIGN.md` T5 登记的 `apps/api/test/lead-center.http.test.ts` 未创建；`lead.pg-redis.integration.test.ts` 使用了 `fakeHandoffExec` 替身，未覆盖以下高风险路径：
     - AC-04：多店店长跨店越权返回 403/404、`store_operator` 调交接/规则返回 403、`reveal-phone` 写入 `audit_logs` 且日志零明文；
     - AC-02 / AC-05 ④：真实 `AgentHandoffService` 创建 `biz_entity_type='LEAD'` 无源会话交接单、`getHandoffView` 空 `sourceSessionId` 鉴权、`listVisible` 隔离 `HANDOFF` 会话、工作台重试后 `card/state_updated` 刷新回放终态一致、24h `EXPIRED` 扫表同步降级 `leads.handoff_state`。

---

## 6. 其他建议（P2 非阻断）

1. **避免在 `TenantTx` 内嵌套开启 `PlatformTx`**（`packages/core-domains/src/lead/lead-handoff-bus.service.ts:423-425`）：`onHandoffSettledInTx` 在活跃 `tx` 内调用 `withPlatformAdminTransaction` 查 `agentPreset`，并发下会同时占用双连接增加连接池死锁风险，建议在事务外预查或由上层传入 `agentName`。
2. **CSV 导入幂等重放计数**（`packages/core-domains/src/lead/lead-ingest.service.ts:495-496`）：当 `res.isIdempotentReplay === true` 时当前被计入 `createdCount`，建议不计入新建数。
3. **画廊多态预览补齐**（`apps/web-admin/src/gallery/registry.ts:151`）：已将 `LeadHandoffCard` 登记到 `covers`，建议顺手确认对应画廊 Section 展示 4 态预览（`DISPATCHED`/`ACCEPTED`/`COMPLETED`/`DEGRADED`），保持画廊活对照面完整。
