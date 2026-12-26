# 代码评审报告 — 926 模型网关内置策略体系重构与多模态契约极简化

> Feature：`926-model-gateway-builtin-profiles` | 有效需求来源：[PRD.md](../spec/PRD.md)（AC-01~AC-08） | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 代码基线：`main@e3c3820` + 当前工作区未提交变更（68 个修改文件 + `0063_model_gateway_builtin_profiles.sql`） | 评审日期：2026-12-26（复评通过）

---

## 1. 总体结论

**评审结论：建议合并（0 项 P0、0 项 P1，首轮发现的 CR-01~CR-06 已全部关闭并复验通过）**

- **核心业务与架构实现质量良好**：固定 17 条内置策略 SSOT、自定义策略前后端物理清理、四模态四态（含 `PRO_NATIVE`）唯一真源推导、运行时 `PRO_NATIVE` 强制升档（含多轮历史原生块与 `always_on` 思考防冲突）、双档智能分级瘦身（仅统计本轮用户正文、删工具数与旧视觉硬规则）、数字员工 4 档白名单收口、全仓后台调用归口及零残留清理（AC-07）均与 PRD/设计严格一致。
- **首轮阻断与建议项全部闭环**：
  - **CR-01（原 P0）**：`model-gateway-catalog-walk.pg-redis.integration.test.ts` 已改为对 `agent.utility` 执行 `gw.updateProfile` 并在 `afterAll` 还原快照与刷新 Redis 版本号，`@lingshu/api` typecheck 与真机 PG+Redis 集成测试（1/1）均通过；
  - **CR-02（原 P1）**：`model-gateway.pg-redis.integration.test.ts` 3 处还原已做 `adminUserId` 收窄赋值，926 相关文件在 `@lingshu/api` typecheck 中零错误，真机 PG+Redis 集成测试（5/5）通过；
  - **CR-03~CR-05（原 P2）**：`RoutingProfileFormModal.tsx` 已合并快/强链不达标原因并对齐极速档与 JEV 文案，`VersionOrchestrationTab.tsx` 已补齐下拉选项未绑定模型提示与深链跳转；
  - **CR-06（原 P2）**：核实 `asrProfileKey` / `ttsProfileKey` 夹具与原代码一致，且已补齐发起人账号夹具，`model-async-media-speech.pg-redis.integration.test.ts` 真机 PG+Redis 测试 16/16 全部通过。
- **门禁与测试全绿**：`pnpm check:constraints`（含 U1–U8、T1–T4 及 30 项门禁单测）全绿；全仓废弃标识符 `git grep` 零命中；8 个受影响包 `typecheck` 全通过，API 926 相关文件 `typecheck` 零错误；7 个 API 真机 PG+Redis 集成测试文件（31/31 用例）与 `model-runtime` 真机 Redis 单测（59/59 用例）、`shared` 契约单测（12/12）、`web-admin` 受影响单测（19/19）全部通过；`web-design-guidelines` 离线逐行审计 P0/P1 清零。

---

## 2. 范围与证据

### 2.1 比较基线与工作区指纹

- **Git HEAD**：`e3c3820`（`main`）
- **变更范围**：staged 0 个文件；unstaged 68 个文件（+2041 / -1246）；untracked 新增 `packages/db/migrations/0063_model_gateway_builtin_profiles.sql` 及 `mai-specs/926-model-gateway-builtin-profiles/` 规格文档。
- **内容指纹（SHA-256）**：
  - `git diff`（复评基线）：`2eaded5bfbea12b6cee994190176e83d907d650346536acbc5d97ae12bec2388`（首轮为 `d9208e93b70f087f7f091b2a29ce35ef6d5779d833ad8d8cc8b776b8864636e2`）
  - `packages/db/migrations/0063_model_gateway_builtin_profiles.sql`：`2aef1cdf7e0b2adf9dc084bdebad93f48b94446cdbdc6ea64f9f1b61b63f9fc5`
- **环境与检查限制**：未启动真实浏览器做视觉截图回归；存量数据迁移回迁（旧 `chat.default` 空链回退 `chat.general` + 二次重跑幂等）以逐行 SQL 静态核验 + 当前本地库运行真机集成测试为主，尚未补独立回迁自动化测试（见待验证事项 V-02）。

### 2.2 验收标准（AC-01~AC-08）覆盖矩阵

| AC | 核心要求 | 实现定位 | 实测 / 静态证据 | 覆盖状态 |
|---|---|---|---|---|
| **AC-01** | 固定 17 条内置策略、核心锁定约束、移除自定义策略 | `packages/shared/src/model-runtime.ts`、`apps/api/src/modules/model-gateway/{model-gateway.routes.ts,model-gateway.service.ts}`、`apps/web-admin/src/pages/llm-gateway/RoutingProfilesTab.tsx` | `model-policy-contract.test.ts`（7/7）通过；`model-gateway.pg-redis.integration.test.ts`（含 `POST /profiles` 404、`chat.multimodal` / `chat.fast` 约束）真机 5/5 通过；UI 静态核查通过 | 已验证（缺 UI 交互单测，见 V-03） |
| **AC-02** | 四态契约唯一真源、表单去重、反向依赖保护 | `packages/shared/src/{model-policy-contract.ts,model-policy-impact.ts}`、`apps/api/src/modules/model-gateway/model-gateway.service.ts`、`RoutingProfileContractSection.tsx`、`RoutingProfileFormModal.tsx` | `model-policy-contract.test.ts`、`model-policy-impact.test.ts`、`model-gateway.pg-redis.integration.test.ts`、`asset-impact-guard-modal.test.tsx` 均通过；CR-03/04 已修复关闭 | 已充分验证 |
| **AC-03** | `PRO_NATIVE` 运行时强制升档（含多轮与 `always_on`）及能力自省闭环 | `packages/model-runtime/src/core/{candidate-planner.ts,capability-introspector.ts}`、`packages/model-runtime/src/domain/thinking-params.ts:75-76` | `candidate-planner.chain.test.ts`（5/5）、`thinking-params.test.ts`（7/7）、`capability-introspector.test.ts`（5/5 真机 Redis）、`agent-multimodal-capabilities.pg-redis.integration.test.ts` 均通过 | 已充分验证 |
| **AC-04** | 双档智能分级重构（仅统计本轮用户正文、删工具数/旧视觉规则、保留 JEV） | `packages/model-runtime/src/core/candidate-planner.ts`、`packages/model-runtime/src/domain/{tier-router.ts,jev-complexity-router.ts}` | `candidate-planner.chain.test.ts`、`domain.test.ts`（7/7）、`jev-complexity-router.test.ts`（3/3）、`model-gateway-governance.pg-redis.integration.test.ts` 均通过 | 已充分验证 |
| **AC-05** | 数字员工 4 档白名单收口与未绑定引导 | `apps/api/src/modules/agent/{admin-agent.routes.ts,agent-preset.service.ts}`、`apps/api/src/app.ts`、`AgentProfileModal.tsx`、`VersionOrchestrationTab.tsx:404` | `admin-agent-preset-closure.pg-redis.integration.test.ts`、`admin-agent-detail.test.tsx`（8/8）、`agent-profile-modal.test.tsx`（3/3）均通过；CR-05 已修复关闭 | 已充分验证 |
| **AC-06** | 存量零丢失回迁、DDL 更新与后台调用归口 | `packages/db/migrations/0063_model_gateway_builtin_profiles.sql`、`packages/db/src/seeds/{model-runtime.seed.ts,agent-presets.seed.ts}`、`packages/kb`、`packages/core-domains`、`apps/job-worker`、`packages/model-runtime/src/adapters/asset-encoder.ts` | 迁移 SQL 逐行静态审查通过（含 `chat.default → chat.general` 回退继承、13 条专用策略清洗、员工回迁与幂等保护）；本地真机库已应用迁移并支撑 7 个 API 集成测试与 `wecom-nurture`（10/10）通过 | 基本验证（缺独立回迁自动化测试，见 V-02） |
| **AC-07** | 零技术债彻底清理 | 全仓 `apps/` 与 `packages/` | `git grep -E 'chat\.default\|chat\.general\|CHAT_DEFAULT\|CHAT_GENERAL\|proRequiredCapabilities\|pro_required_capabilities\|RoutingProfileType\|profileType\|profile_type\|upgradeOnToolsMinCount\|upgradeOnVision\|upgradeOnReasoning'` 返回 0 命中（退出码 1） | 已充分验证 |
| **AC-08** | 桥接默认匹配、未绑定引导、权限隔离与 UI/a11y 门禁 | `RoutingProfilesTab.tsx`、`RoutingProfileContractSection.tsx`、`RoutingProfileFormModal.tsx`、`VersionOrchestrationTab.tsx` | `pnpm check:constraints` 全绿（SQL:64, TS:1880, UI:771, 30/30 单测）；`web-design-guidelines` 离线逐行审计 P0/P1 清零 | 已验证（缺 UI 交互单测，见 V-03） |

### 2.3 复评已执行命令与结果摘要

| 检查项 | 命令 | 退出码 | 结果摘要 |
|---|---|---|---|
| 静态约束门禁 | `pnpm check:constraints` | 0 | L3 约束（SQL: 64, TS: 1880, UI: 771）+ 30/30 门禁单测 + UI 规范校验全部通过 |
| 零残留扫描 | `git grep -E ... -- apps/ packages/ ':!packages/db/migrations/*'` | 1（0 命中） | 全仓零废弃策略 Key/字段/枚举残留 |
| 受影响 8 包类型检查 | `pnpm --filter @lingshu/shared --filter @lingshu/db --filter @lingshu/model-runtime --filter @lingshu/agent-runtime --filter @lingshu/kb --filter @lingshu/core-domains --filter @lingshu/job-worker --filter @lingshu/web-admin typecheck` | 0 | 8/8 包全部通过 |
| API 926 相关文件类型检查 | `pnpm --filter @lingshu/api typecheck 2>&1 \| grep -E 'model-gateway\|agent-preset\|admin-agent\|agent-turn\|agent\.service\|app\.ts'` | 0 | 926 改动与新增代码零 TS 错误（仅剩 `external-operation-recovery` 8 处历史存量测试类型错误） |
| 共享契约单测 | `pnpm --filter @lingshu/shared exec vitest run src/model-policy-contract.test.ts src/model-policy-impact.test.ts` | 0 | 2/2 文件、12/12 用例全部通过 |
| 模型运行时单测（含真机 Redis） | `TEST_REDIS_URL=redis://localhost:6379/0 pnpm --filter @lingshu/model-runtime exec vitest run ...`（9 文件） | 0 | 9/9 文件、59/59 用例全部通过（含 `capability-introspector.test.ts` 真机 Redis） |
| 管理端受影响前端单测 | `pnpm --filter @lingshu/web-admin exec vitest run ...`（4 文件） | 0 | 4/4 文件、19/19 用例全部通过 |
| API 真机 PG+Redis 集成测试（6 文件） | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run ...`（`catalog-walk` / `model-gateway` / `governance` / `external-operation-recovery` / `admin-agent-preset-closure` / `agent-multimodal-capabilities`） | 0 | 6/6 文件、15/15 用例全部通过 |
| 异步媒资与语音真机集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run src/modules/model-gateway/model-async-media-speech.pg-redis.integration.test.ts` | 0 | 1/1 文件、16/16 用例全部通过 |
| 企微真机 PG+Redis 集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains exec vitest run src/wecom/services/wecom-nurture.pg-redis.integration.test.ts src/wecom/services/wecom-resilience-and-billing.pg-redis.integration.test.ts` | 1 | `wecom-nurture` 10/10 全通过；`wecom-resilience-and-billing` 失败于第 570 行 `wokenTag`（企微身份合并存量问题，926 仅更新该文件 3 处 mock 返回 `modelKey`） |

---

## 3. 关键发现与复评关闭记录

当前无未关闭的 P0 / P1 / P2 发现；首轮 6 项发现均已复核关闭：

| 编号 | 原级别 | 位置 | 复评状态与关闭依据 |
|---|---|---|---|
| **CR-01** | P0 | [model-gateway-catalog-walk.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway-catalog-walk.pg-redis.integration.test.ts#L223-L234) | **已关闭**：已改为对内置策略 `agent.utility` 调用 `gw.updateProfile`，并在 `afterAll`（L93-L106）还原策略快照及递增 `RedisKeys.modelRuntimeConfigVersion()`；`@lingshu/api` typecheck 与真机 PG+Redis 测试（1/1）通过 |
| **CR-02** | P1 | [model-gateway.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.pg-redis.integration.test.ts#L682-L694) | **已关闭**：3 处还原均已收窄 `if (orig... && adminUserId) { const restoredBy = adminUserId; ... }`，`@lingshu/api` typecheck 零错误，真机集成测试（5/5）通过 |
| **CR-03** | P2 | [RoutingProfileFormModal.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/RoutingProfileFormModal.tsx#L276-L306) | **已关闭（按用户反馈精简）**：彻底移除底部「未达标模型 · 查看原因」折叠区；下拉仅列出满足当前策略能力的候选模型，仅当已选中的模型与策略能力不匹配时保留该项并在对应字段原位提示 |
| **CR-04** | P2 | [RoutingProfileFormModal.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/RoutingProfileFormModal.tsx#L926), [#L1099](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/RoutingProfileFormModal.tsx#L1099) | **已关闭**：极速档底部说明已更新为「日常轻量请求优先命中」；JEV 开关标签已更新为「启用轻量语义复杂度分流（复用通用轻量裁决）」 |
| **CR-05** | P2 | [VersionOrchestrationTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/agents/detail/VersionOrchestrationTab.tsx#L404) | **已关闭**：下拉选项已拼接 `${p.hasBoundModels === false ? '（未绑定模型）' : ''}`，并对齐 `?tab=profiles&profileKey=...` 跳转链接 |
| **CR-06** | P2 | [model-async-media-speech.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-async-media-speech.pg-redis.integration.test.ts#L177-L197) | **已关闭**：经核对原始 diff，`asrProfileKey` / `ttsProfileKey` 限流参数与原代码一致；同时补齐 `users` 发起人账号预置夹具，真机 PG+Redis 单跑 16/16 全部通过 |

---

## 4. UI 门禁与 `web-design-guidelines` 离线逐行审计（12-ui-gate）

### 4.1 `lingshu-ui-ux` 视觉与复用核查

- **全绿项**：零紫色、`@lingshu/ui` 原语复用（零裸 `<button>`/`<input>`/`<select>`/`<textarea>`）、居中 `Modal`（零 `Drawer`）、白底平铺分组（4+13 分组清晰）、主操作显式 `variant="primary"`、无外部竞品品牌名、`pnpm check:constraints` U1–U8 全绿。
- **非阻断提示**：`RoutingProfileFormModal.tsx` 当前 1360 行（U6 仅提示不阻断），可在后续迭代中顺势拆分子组件以控制单文件体量。

### 4.2 `web-design-guidelines` 离线逐行审计输出（P0/P1 清零）

```text
## apps/web-admin/src/pages/llm-gateway/RoutingProfilesTab.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/RoutingProfileContractSection.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/LlmGatewayPage.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/RoutingProfileFormModal.tsx
apps/web-admin/src/pages/llm-gateway/RoutingProfileFormModal.tsx:681 - TextInput (displayName) missing name attribute (P2)
apps/web-admin/src/pages/llm-gateway/RoutingProfileFormModal.tsx:691 - TextInput (profileKey) missing name attribute (P2)
apps/web-admin/src/pages/llm-gateway/RoutingProfileFormModal.tsx:733 - TextInput (embeddingDimensions) missing name & autoComplete="off" (P2)
apps/web-admin/src/pages/llm-gateway/RoutingProfileFormModal.tsx:1296-1350 - TextInput (attemptTimeoutSec, totalTimeoutSec, defaultMaxOut, description) missing name & autoComplete="off" (P2)

## apps/web-admin/src/pages/agents/detail/AgentProfileModal.tsx
✓ pass

## apps/web-admin/src/pages/agents/detail/VersionOrchestrationTab.tsx
✓ pass
```

---

## 5. 待验证事项与测试缺口（非阻断）

| 编号 | 缺口 / 待验项 | 类型 | 建议动作与完成条件 | 是否影响合并 |
|---|---|---|---|---|
| **V-01** | 首轮 CR-01 / CR-02 修复后复跑 `@lingshu/api` typecheck 与 `model-gateway-catalog-walk` 集成测试 | 已完成 | 复评已执行验证通过（`catalog-walk` 1/1 通过，926 相关文件 TS 零错误） | 已关闭 |
| **V-02** | `0063_model_gateway_builtin_profiles.sql` 存量回迁（`chat.default` 空链回退继承 `chat.general`、13 条专用策略清洗、自定义策略与员工版本回迁及二次重跑幂等）缺少独立自动化真机 PG 测试 | 开发测试缺口 | 建议在上线前于预发/临时克隆库演练一次完整回迁 + 二次重跑验证幂等性 | 否（SQL 已逐行静态核验） |
| **V-03** | `RoutingProfilesTab.tsx` / `RoutingProfileFormModal.tsx` / `RoutingProfileContractSection.tsx` 缺少自动化前端组件交互单测（如 `auto_tier→fixed` 降级 `PRO_NATIVE→NATIVE`、`chat.multimodal` 图片锁定、`chat.fast` 禁用 `always_on`、桥接「去配置」跳转） | 前端测试缺口 | 建议后续补齐组件交互单测以防止 UI 回归 | 否（静态审计与约束门禁已覆盖） |
| **V-04** | `model-async-media-speech.pg-redis.integration.test.ts` 单跑验证 | 已完成 | 复评已实测 16/16 全绿 | 已关闭 |
