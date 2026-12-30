# Feature 904 代码审查报告

> 审查对象：Feature 904（官方轻量协同连接器模板与员工能力展示简化）工作区全部实现  
> 需求依据：[PRD.md](../spec/PRD.md)（AC-01～AC-06、BR-01～BR-07、NFR-01～NFR-03） · [TECH_DESIGN.md](../design/TECH_DESIGN.md) · [design_review.md](design_review.md)  
> 审查日期：2026-12-30（复评闭环） | 审查范围：HEAD `547ec237cc4256e5024dde82c51b15e17770638c` + 工作区全部 unstaged & untracked 变更

---

## 1. 总体结论

**结论：建议合并（0 P0 / 0 P1，首轮 P1-1 与 P2-1/P2-2 已全部修复并复验通过）**

- **核心交付与安全红线全部达标（0 P0）**：10 套 `MARKETPLACE` 官方模板多实例编译/测试/创建、`SYSTEM_INTERNAL` 天气底座（0 积分 + 90min 缓存 + 3s 超时静默降级 + 绝不泄漏至商家运行期）、员工档案 Tab 2「本领与工具」（开箱即用本领 + 去底层黑话 + 三态 `boundConnectorIds` 装备 + 原位去连接）、运行期三态过滤与 L3 套餐降级全路径保护、运营视角 Webhook URL 脱敏均已落地并通过真机 PG + Redis 集成测试。
- **首轮发现全部闭环（0 P1）**：`P1-1`（`connector.service.ts` 批量串行查询版本并统一总管家判定）、`P2-1`（`connector-template.service.ts` 仅对 PG `23505` 唯一冲突重试并同步重算 MCP `namespacedToolName`）、`P2-2`（外部工具勾选卡共享 `<label>` 热区 + 实例名 `placeholder` 补省略号）均已修复并通过全量门禁、类型检查、单测、UI 测试与真机 PG+Redis 集成测试复验。
- **工程门禁与 UI 双审全绿**：`pnpm check:constraints`（SQL 73 / TS 2283 / UI 952 / 30 项治理与租户隔离单测 / UI 规范校验）全绿；`lingshu-ui-ux` 与离线 `web-design-guidelines` 逐行审计 0 P0 / 0 P1 / 0 P2。

---

## 2. 范围与证据

### 2.1 变更基线与工作区指纹

| 项 | 值 |
|---|---|
| Git HEAD | `547ec237cc4256e5024dde82c51b15e17770638c` |
| Staged 变更 | 无（0 files） |
| Unstaged 变更 | 44 files changed, 2062 insertions(+), 352 deletions(-)；`git diff` SHA-256：`f74d3228aabe8db993fd8f54a352f9d438b1192adbb4b3b512dc3836ee8d9b8e` |
| Untracked 业务/测试文件 | 19 个源码/迁移/测试文件（不含 `mai-specs/904-*`）；内容清单 SHA-256：`201f7e124ef836424f3acd70272f2e37ab47dd4a3b8f2f36baf2180d9030ee4c` |
| 历史环境限制 | ① `@lingshu/shared` 全量测试中存在 1 项与 904 无关的存量失败（`src/invite-redaction.test.ts:142` 期望 `HITL_CONVERGEABLE_CARD_COMPONENTS.size === 14`，实际为 16）；② `apps/api` 全量 `tsc` 存在 3 处与 904 无关的存量错误（`src/modules/agent/agent.service.ts:440/448/456`）；所有 904 新增与修改文件 0 TS 错误。 |

### 2.2 验收标准（AC-01～AC-06）实现与验证映射

| AC | 核心要求 | 关键实现路径 | 验证证据 | 状态 |
|---|---|---|---|---|
| **AC-01** | 官方模板多实例创建、群机器人业务错码校验、无脏数据探测、L2 写外发默认审批、SSRF 拦截 | `packages/shared/src/connector-templates.ts`、`packages/capability-hub/src/domain/template-compiler.ts`、`packages/capability-hub/src/domain/http-signer.ts`、`packages/capability-hub/src/services/connector-template.service.ts` | `http-signer.test.ts` (5/5)、`template-compiler.test.ts` (4/4)、`connector-template.pg-redis.test.ts` (3/3) 真实 PG+Redis 全绿 | 已验证 |
| **AC-02** | 行业智能置顶、`LITE` 点击 L3 弹出升级引导且服务端拒绝、降级后只读保护 | `packages/shared/src/connector-templates.ts`、`packages/capability-hub/src/services/connector.service.ts`、`apps/web-merchant/src/pages/agents/ConnectorsTab.tsx`、`ConnectorUpgradeGuideModal.tsx` | `connector-templates.test.ts` (4/4)、`connector-template.pg-redis.test.ts`、`connector-templates-and-dossier.pg-redis.integration.test.ts`、`connector-templates.test.tsx` 全绿 | 已验证 |
| **AC-03** | `weather_intel` 零配置底座、0 积分、90min 缓存、3s 超时静默降级、不泄漏至商家运行期 | `packages/db/src/seeds/capability-connectors.seed.ts`、`packages/core-domains/src/agent-ops/weather-intel.service.ts`、`packages/capability-hub/src/services/runtime-bridge.service.ts:224`、`apps/agent-worker/src/system-packs/sys-overview.pack.ts`、`proactive-brief.aggregator.ts` | `weather-intel.test.ts` (3/3)、`connector-template.pg-redis.test.ts` 验证 `ACTIVE` 态 `weather_intel` 不出现在商家运行期 | 已验证 |
| **AC-04** | 8 位正式员工「开箱即用本领」（总管家 6 摘要、内容获客官无误展 `sys_overview`）与零底层技术噪音 | `packages/shared/src/native-ability-catalog.ts`、`apps/api/src/modules/agent/agent-dossier.service.ts`、`packages/ui/src/ai/agent-dossier-tabs.tsx` | `native-ability-catalog.test.ts` (3/3)、`connector-templates-and-dossier.pg-redis.integration.test.ts`、`agent-dossier-modal.test.tsx` (5/5) | 已验证 |
| **AC-05** | 三态 `boundConnectorIds`（`null`/`[]`/列表）、原位去连接自动装备、运营只读与 `USER` 私有隔离、运行期 929 单轮覆写 | `packages/db/migrations/0072_connector_templates_and_agent_binding.sql`、`packages/db/src/repositories/tenant-agent-binding.repo.ts`、`packages/capability-hub/src/services/runtime-bridge.service.ts`、`packages/agent-runtime/src/core/engine-prepare.ts` & `step-loop-tools.ts` | `tenant-agent-binding.repo.integration.test.ts` (3/3)、`connector-template.pg-redis.test.ts` (3/3)、`connector-templates-and-dossier.pg-redis.integration.test.ts` (2/2) | 已验证 |
| **AC-06** | `lingshu-ui-ux` 门禁（U1–U8）+ `web-design-guidelines` 离线逐行审计 + 双层 Modal 叠开 `Esc` 闭环 | `packages/ui/src/ai/agent-dossier-modal.tsx`、`agent-dossier-tabs.tsx`、`apps/web-merchant/src/pages/agents/ConnectorsTab.tsx`、`ConnectorTemplateConfigModal.tsx`、`ConnectorUpgradeGuideModal.tsx` | `pnpm check:constraints` 全绿、`connector-templates.test.tsx` (3/3)、`agents-workspace.test.tsx` (7/7)、离线逐行审计 0 P0 / 0 P1 | 已验证 |

### 2.3 已执行命令与结果

| 检查项 | 命令 | 退出码 | 结果摘要 |
|---|---|---|---|
| 全仓约束门禁 | `pnpm check:constraints` | `0` | SQL 73 / TS 2283 / UI 952、30/30 规则测试、UI 规范全绿（仅 1 条待评审 P2 提示，已在下方核查） |
| 904 单元与 UI 测试 | `pnpm --filter @lingshu/core-domains test src/agent-ops/weather-intel.test.ts && pnpm --filter @lingshu/capability-hub test src/domain/http-signer.test.ts src/domain/template-compiler.test.ts && pnpm --filter @lingshu/ui test src/ai/agent-dossier-modal.test.tsx && pnpm --filter @lingshu/web-merchant test src/pages/agents/connector-templates.test.tsx src/pages/agents/agents-workspace.test.tsx` | `0` | 6 个测试文件 27/27 全绿；`packages/shared` 中 `connector-templates.test.ts` (4/4) 与 `native-ability-catalog.test.ts` (3/3) 全绿 |
| 复评真机 PG + Redis 集成测试 | 注入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL` 复跑 `tenant-agent-binding.repo.integration.test.ts` (3/3)、`connector-template.pg-redis.test.ts` (3/3)、`connector-templates-and-dossier.pg-redis.integration.test.ts` (2/2) | `0` | 3 个真机集成测试套件 8/8 全绿，`afterAll` 清理租户与缓存零残留；`connector-template.pg-redis.test.ts` 的 `pg` 并发查询 `DeprecationWarning` 已彻底清零（`apps/api` 套件仍余 1 条来自历史存量 `agent-dossier.service.ts` 单事务 `Promise.all` 的告警，非 904 新增） |
| 复评单测与 UI 测试 | `agent-dossier-modal.test.tsx` (5/5)、`connector-templates.test.tsx` (3/3)、`agents-workspace.test.tsx` (7/7)、`http-signer.test.ts` (5/5)、`template-compiler.test.ts` (4/4) | `0` | 5 个受影响测试文件 24/24 全绿 |
| 类型检查 | 受影响包 `@lingshu/capability-hub` / `@lingshu/ui` / `@lingshu/web-merchant` 复跑 `typecheck`（首轮 10 包除 `apps/api` 存量 `agent.service.ts` 外全绿） | `0` | 904 全部新增与修改文件 0 TS 错误 |

---

## 3. 关键发现

### P0（阻断合并）

无。

### P1（重要）

无未关闭 P1（首轮 `P1-1` 已修复并复核关闭）。

### 已关闭发现复核记录

| 编号 | 位置 | 复核结论与证据 |
|---|---|---|
| **P1-1**（已关闭） | [connector.service.ts:445-460](../../../packages/capability-hub/src/services/connector.service.ts#L445-L460) | 已改为在 `withPlatformAdminTransaction` 内串行执行 `listPresetsPlatform` + `listVersionsByStatusPlatform('PUBLISHED')` 批量查询并用 `Map` 关联，同时对齐 `isOrchestrator` 判定（`p.isProtected \|\| p.interactionMode === 'orchestrator_hub' \|\| p.agentCode === 'orchestrator'`）。复跑 `connector-template.pg-redis.test.ts` (3/3) 全绿且 `pg` 并发查询 `DeprecationWarning` 消失。 |
| **P2-1**（已关闭） | [connector-template.service.ts:95-100](../../../packages/capability-hub/src/services/connector-template.service.ts#L95-L100)、[530-548](../../../packages/capability-hub/src/services/connector-template.service.ts#L530-L548) | 已增加 `isPgUniqueViolation`（匹配 `err.code === '23505'` 或 `err.cause?.code === '23505'`）限定仅唯一冲突重试，并在非 `HTTP_BRIDGE`（MCP）分支同步通过 `buildNamespacedToolName(connectorId, slug, tool.rawToolName)` 刷新工具命名空间前缀。 |
| **P2-2**（已关闭） | [agent-dossier-tabs.tsx:405-445](../../../packages/ui/src/ai/agent-dossier-tabs.tsx#L405-L445)、[ConnectorTemplateConfigModal.tsx:228](../../../apps/web-merchant/src/pages/agents/ConnectorTemplateConfigModal.tsx#L228) | 外部工具勾选卡在可编辑态已用 `<label className="flex items-start gap-2 min-w-0 cursor-pointer">` 统一包裹 `Checkbox` 与工具名称，热区合一；实例名称 `placeholder` 已补齐结尾省略号 `…`。`agent-dossier-modal.test.tsx` (5/5) 与 `connector-templates.test.tsx` (3/3) 全绿。 |

### P2（非阻断建议）

| 编号 | 位置 | 说明与建议 | 归因 |
|---|---|---|---|
| **P2-3** | [ConnectorsTab.tsx](../../../apps/web-merchant/src/pages/agents/ConnectorsTab.tsx) | 增补官方模板库双区视图后文件达到 468 行（超过 `AGENTS.md` 300 行软上限），后续迭代可顺手将下半区官方模板库拆分为独立子组件 `OfficialTemplatesSection.tsx`。 | 904 放大 |
| **存量观察** | [agent-dossier.service.ts:63-68](../../../apps/api/src/modules/agent/agent-dossier.service.ts#L63-L68) | `apps/api` 集成测试日志仍有 1 条 `pg` 并发查询 `DeprecationWarning`，经 `--trace-deprecation` 定位来自存量 `agent-dossier.service.ts` 在单事务 `tx` 内 `Promise.all` 并发查询（非 904 新增），后续可单独改为同事务串行查询。 | 历史存量 |

---

## 4. `web-design-guidelines` 离线逐行审计摘要（AC-06）

按 `.agents/rules/12-ui-gate.md` 与 `.agents/skills/web-design-guidelines/references/command.md` 对 904 全部新增/修改 UI 文件逐行审计：

```text
## apps/web-merchant/src/pages/agents/ConnectorTemplateConfigModal.tsx
✓ pass (0 P0, 0 P1, 0 P2: centered Modal, FormField/TextInput/RadioGroup from @lingshu/ui, autoComplete/spellCheck/type/placeholder "…" correct, icon-only reveal button has aria-label & aria-hidden icon, zero native controls, U4 compliant)

## apps/web-merchant/src/pages/agents/ConnectorUpgradeGuideModal.tsx
✓ pass (0 P0, 0 P1, 0 P2)

## apps/web-merchant/src/pages/agents/ConnectorsTab.tsx
✓ pass (0 P0, 0 P1, 0 P2: search input has name/autoComplete/aria-label/…, decorative icons aria-hidden, truncate inside min-w-0, zero native controls, zero purple, U4 compliant)

## apps/web-merchant/src/pages/agents/AgentsPresetsTab.tsx
✓ pass (0 P0, 0 P1, 0 P2)

## packages/ui/src/ai/agent-dossier-modal.tsx
✓ pass (0 P0, 0 P1, 0 P2: overscroll-contain present, stable viewport, tri-state draft strict equality)

## packages/ui/src/ai/agent-dossier-tabs.tsx
✓ pass (0 P0, 0 P1, 0 P2: Checkbox & connector title share single <label> hit target, zero technical jargon / connectorPolicySummary / "按需接入" labels removed)
```

---

## 5. 待验证事项与业务测试缺口

1. **业务测试计划缺口（回传编排者）**：`mai-specs/904-official-lightweight-connectors-and-capability-ux/` 当前尚无 `test/TEST_PLAN.md`。虽然自动化单测与真机 PG+Redis 集成测试已覆盖后端与组件级核心路径，但真实浏览器人工端到端走查（如真实飞书/钉钉/企微 Webhook 联调、真实高德天气 Key 配置后早报展示、窄窗响应式与双层弹窗视觉走查）尚未沉淀为业务验收用例。如团队需要提测前正式业务验收单，可按需调用 `my-create-test-plan`。
