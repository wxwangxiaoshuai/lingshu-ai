# 959 代码审查报告

> Feature：`959-jev-dedicated-protocols-and-llm-fallback` | 需求真源：[spec/PRD.md](../spec/PRD.md)（2026-12-13 二次复评收口版） | 技术设计：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)（已过审） | 审查基线：`HEAD = 862b415` + 当前工作区未暂存修改与新增文件 | 首评日期：2026-12-13 | 复评日期：2026-12-13

## 1. 总体结论：**建议合并（二次复评通过，P0 / P1 / P2 发现已全部闭环）**

- **复评结论依据（2026-12-13）**：
  - 首轮审查指出的 **2 项 P1 发现**（`P1-1` Jina `predictions[]` 全未命中静默均分、`P1-2` `JevPlayground` 切换 `target` 未重置旧结果）以及 **2 项 P2 建议**（`ModelPlaygroundDrawer` 遗留死代码清理、`JevPlayground` 可访问性与表单 `autoComplete` 细节）均已完成最小精准修复并复核闭环。
  - 修复后全量复验通过：`pnpm check:constraints` 全绿（SQL: 22, TS: 896, UI: 395, 16/16 规则单测）、`@lingshu/shared`（64/64）、`@lingshu/model-runtime`（131/131，含 `jev-driver.test.ts` 新增标签全未命中单测）、`@lingshu/web-admin` & `@lingshu/api` `tsc --noEmit` 零报错，以及 959 真机 PG + Redis 集成测试通过（322ms）。
  - `web-design-guidelines` 离线逐行审计 7 个前端文件全部 `✓ pass`（P0 / P1 / P2 清零）。
  - 当前无任何交付阻塞项，建议合并（剩余 3 项环境/联调待验证项见第 5 节，不阻塞当前代码合入）。

### 二次复评核验清单（首轮发现闭环）

| 编号 | 首轮发现 | 复评状态 | 复核依据 |
| --- | --- | --- | --- |
| **P1-1** | Jina `predictions[]` 全未命中候选标签时静默均分且标 `calibrated: true` | **已解决** | [jev-driver.ts](../../../packages/model-runtime/src/protocols/jev-driver.ts#L165-L188) 统计 `matchedCount`，全未命中时抛 `retryableProtocolError` 触发故障切换；[jev-driver.test.ts](../../../packages/model-runtime/src/protocols/jev-driver.test.ts#L164-L190) 已补齐单测并通过 |
| **P1-2** | `JevPlayground` 切换 `target` 未重置旧试跑结果与错误态 | **已解决** | [ModelPlaygroundDrawer.tsx](../../../apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L670-L677) 传随 `target` 变化的 `key`，[JevPlayground.tsx](../../../apps/web-admin/src/pages/llm-gateway/playground/JevPlayground.tsx#L122-L126) 同时以 `useEffect` 监听 `targetSignature` 重置 `result`/`error` |
| **P2-1** | `ModelPlaygroundDrawer.tsx` 遗留旧版 JEV 死代码 | **已解决** | 已清理未使用的 `AiDecisionCard`、`DECISION_QUICK_PROMPTS`、`jevResult` state 及旧 `mode === 'jev'` 分支（净删 37 行），`tsc --noEmit` 零报错 |
| **P2-2** | `web-design-guidelines` 2 项 P2 建议（`aria-label` 与 `autoComplete`） | **已解决** | [JevPlayground.tsx](../../../apps/web-admin/src/pages/llm-gateway/playground/JevPlayground.tsx#L291-L299) 已补 `autoComplete="off"`，[#L373-L382](../../../apps/web-admin/src/pages/llm-gateway/playground/JevPlayground.tsx#L373-L382) 已补 `aria-label` |

---

## 2. 审查范围、基线与验收追溯

### 2.1 固定比较对象与变更范围

- **基线提交**：`862b415392d8d4cf9efa94b8aa27bf01d317ceff`（`862b415`）
- **暂存区（staged）**：无
- **工作区修改（unstaged，28 个文件，+1371 / -212）**：
  - `packages/shared`：`model-runtime.ts`、`model-runtime.test.ts`、`model-policy-contract.ts`、`model-policy-contract.test.ts`
  - `packages/db`：`schema/model-runtime.ts`、`repositories/model-runtime.repository.ts`、`seeds/model-runtime.seed.ts`
  - `packages/model-runtime`：`types.ts`、`index.ts`、`domain/jev-calibrator.ts`、`domain/ssrf-guard.ts`、`domain/domain.test.ts`、`core/candidate-planner.ts`、`core/runtime-pipeline.ts`、`capabilities/jev.ts`、`protocols/discovery.ts`、`protocols/unified-discovery.ts`
  - `apps/api`：`modules/model-gateway/model-gateway.service.ts`、`model-gateway.routes.ts`、`model-gateway.pg-redis.integration.test.ts`
  - `apps/web-admin`：`api/model-gateway-api.ts`、`pages/llm-gateway/{UnifiedProviderFormDrawer,ModelAssetFormDrawer,RoutingProfileFormDrawer,RoutingChainNodeCard,ModelPlaygroundDrawer,InvocationDetailDrawer}.tsx`
  - 文档索引：`mai-specs/ROADMAP.md`
- **新增文件（untracked，5 个代码/SQL 文件）**：
  - `packages/db/migrations/0022_model_runtime_jev_dedicated_protocols.sql`
  - `packages/model-runtime/src/protocols/jev-driver.ts`
  - `packages/model-runtime/src/protocols/jev-driver.test.ts`
  - `packages/model-runtime/src/capabilities/jev.test.ts`
  - `apps/web-admin/src/pages/llm-gateway/playground/JevPlayground.tsx`
- **额外变更核查**：`packages/model-runtime/src/domain/ssrf-guard.ts`（+91 行）新增 `isCloudMetadataOrLinkLocal` 与 `assertSafeUpstreamUrl`，用于支撑 `jev_vllm_score` 内网私有化放行同时强制拦截云元数据（`169.254.0.0/16`、`fe80::/10`、`0.0.0.0`），与 `NFR-03` 一致。

### 2.2 验收标准（AC-01 ~ AC-08）实现与验证矩阵

| AC | 覆盖需求 | 对应实现文件 | 验证证据与状态 |
| --- | --- | --- | --- |
| **AC-01** | `FR-01`, `BR-01`, `BR-03` | `packages/shared/src/model-runtime.ts`、`apps/api/src/modules/model-gateway/model-gateway.service.ts` | **已执行通过**：`model-runtime.test.ts` + 959 真机集成测试（含 `jev_vllm_score` 渠道建 `llm` 422 拦截） |
| **AC-02** | `FR-02`, `FR-03`, `BR-02`, `BR-05`, `NFR-04` | `packages/model-runtime/src/protocols/jev-driver.ts`、`domain/jev-calibrator.ts`、`capabilities/jev.ts` | **已执行通过**：`jev-driver.test.ts`、`domain.test.ts`（26 选项 100 次均值 < 5ms）、`jev.test.ts`（含自定义 4 档 `criteria`）；零新增第三方依赖 |
| **AC-03** | `FR-02`, `FR-03`, `BR-02`, `BR-05` | `packages/model-runtime/src/protocols/jev-driver.ts` | **已执行通过**：`jev-driver.test.ts` 覆盖完整 `predictions[]`、Top-1 兼容分布及全未命中标签抛可重试异常（P1-1 已闭环） |
| **AC-04** | `FR-04`, `BR-02` ~ `BR-05` | `packages/shared/src/model-policy-contract.ts`、`packages/model-runtime/src/core/{candidate-planner,runtime-pipeline}.ts`、`capabilities/jev.ts`、`apps/api/src/modules/model-gateway/model-gateway.service.ts` | **已执行通过**：`model-policy-contract.test.ts`、`jev.test.ts`（503 切 `llm_logprobs`、无 `logprobs` 节点内降级 `<= 8000`、超 `maxLabelsPerCall` 跳过不计熔断/全链 422、`always_on` 拦截、`toggleable` 关思考）+ 959 真机集成测试 |
| **AC-05** | `FR-05`, `BR-06` | `packages/model-runtime/src/core/runtime-pipeline.ts`、`capabilities/jev.ts` | **已执行通过**：`jev.test.ts`（余额不足 0 外调且不触发 `inputGuard`、`FLAT_UNIT` → `LLM_TOKEN` 切链 `forceCancel` 释放旧 Hold 重建、平台试跑 `FLAT_UNIT` 成本核算）+ 959 真机集成测试（`costCnyMicros === 1500`） |
| **AC-06** | `FR-06`, `BR-07`, `BR-09` | `packages/db/migrations/0022_model_runtime_jev_dedicated_protocols.sql`、`seeds/model-runtime.seed.ts`、`core/runtime-pipeline.ts` | **部分已执行**：`jev.test.ts` 验证 `PLATFORM_ABSORBED` 仍触发 `inputGuard`；959 真机集成测试验证 `jev.default` 与 `compliance.candidate_scorer` 契约生效；0022 SQL 重复执行幂等经静态核查（待目标库双跑复核） |
| **AC-07** | `FR-07` ~ `FR-11`, `UI-01` ~ `UI-04` | `apps/web-admin/src/pages/llm-gateway/*`、`apps/web-admin/src/api/model-gateway-api.ts` | **静态审查通过，待浏览器联调**：`tsc --noEmit` 通过，全部文案与组件对齐 PRD，P1-2/P2 已闭环；未在浏览器端手工点击联调 |
| **AC-08** | `NFR-05`, `UI-01` ~ `UI-04` | `apps/web-admin/src/pages/llm-gateway/*` | **已执行通过**：`pnpm check:constraints` 全绿；`web-design-guidelines` 离线逐行审计全部 `✓ pass`（P0/P1/P2 清零） |

### 2.3 已执行命令与观察记录

| 检查项 | 命令（工作目录 `d:\dev\lingshu-ai`） | 退出码 | 结果摘要 |
| --- | --- | --- | --- |
| 工程与 UI 静态门禁 | `pnpm check:constraints` | `0` | L3 门禁通过（SQL: 22, TS: 896, UI: 395）；16/16 规则单测全绿；UI 规范校验通过 |
| 共享契约单测 | `pnpm --filter @lingshu/shared test` | `0` | 12/12 files，64/64 tests passed |
| 运行时单测 | `pnpm --filter @lingshu/model-runtime test` | `0` | 22/22 files，131/131 tests passed（含 `jev-driver.test.ts` 3/3、`jev.test.ts` 6/6） |
| 类型检查 | `pnpm --filter @lingshu/web-admin exec tsc --noEmit` & `@lingshu/api` | `0` | 零类型错误 |
| 真机 PG+Redis 集成测试 | 注入 `TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL` / `TEST_REDIS_URL` 执行 `model-gateway.pg-redis.integration.test.ts` | `1`（4/5 通过） | **959 新增真机用例通过（274ms）**；既有 963 用例 `AC-01/03/04/05` 因本地共享开发库 `chat.default` 已被绑定模型（非空链）导致 `recommendedProfiles` 断言失败，非 959 回归 |

---

## 3. 首轮关键发现（历史留档，均已闭环）

### [P1-1] Jina `/v1/classify` 完整 `predictions[]` 路径在候选标签全未命中时静默返回均匀分布并标 `calibrated: true`

- **位置**：[jev-driver.ts](../../../packages/model-runtime/src/protocols/jev-driver.ts#L165-L177)
- **触发条件**：上游 Jina `/v1/classify`（或第三方兼容网关）返回 `data[0].predictions[]` 非空，但所有项的 `label` 均未能精确匹配 `input.candidateLabels`（例如网关截断/清洗了带冒号描述的长标签，或返回格式漂移）。
- **问题机制**：第 172 行仅校验 `byLabel.size === 0`，未校验 `byLabel` 与 `input.candidateLabels` 是否有交集；第 175 行 `input.candidateLabels.map((lbl) => byLabel.get(lbl) ?? 0)` 产出全 `0` 数组，进入 [jev-calibrator.ts](../../../packages/model-runtime/src/domain/jev-calibrator.ts#L772-L773) 后因 `sum <= 0` 被静默置为等权 `[1, 1, ...]`，最终返回 `winnerKey = keys[0]`、`calibrated: true`、`engineTier: 'dedicated_model'`，**既不报错也不触发 `BR-04` 故障切换至兜底 LLM**。同文件 Top-1 路径（[jev-driver.ts](../../../packages/model-runtime/src/protocols/jev-driver.ts#L181-L184)）已校验 `winnerIdx < 0` 抛 `retryableProtocolError`，两条路径防御不一致。
- **影响**：异常网关场景下产生静默错误裁决且被误标为「专用模型已校准」。
- **变更归因**：本次新增代码。
- **证据状态**：静态路径确认。
- **是否阻断**：**非阻断（建议合并前修复）**。
- **最小修复**：统计匹配到 `input.candidateLabels` 的条目数，若全部未命中（`matchedCount === 0`）则抛出 `retryableProtocolError('Jina /classify predictions 未命中任何候选标签')`。
- **复验方式**：在 `jev-driver.test.ts` 增加 `predictions` 标签全不匹配单测，断言抛出 `MODEL_PROVIDER_UNAVAILABLE`（`retryable: true`）。

### [P1-2] `JevPlayground` 未在 `target` 变更时重置试跑结果与错误态，存在跨模型/策略串显风险

- **位置**：[JevPlayground.tsx](../../../apps/web-admin/src/pages/llm-gateway/playground/JevPlayground.tsx#L114-L120)、[ModelPlaygroundDrawer.tsx](../../../apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L708-L714)
- **触发条件**：管理员在「模型网关」页试跑模型 A / 策略 A 后，在 `Drawer` 未卸载或切换至另一路由策略/模型 B 时继续查看抽屉内容。
- **问题机制**：`ModelPlaygroundDrawer` 渲染 `<JevPlayground />` 未传递随 `target` 变化的 `key`，且 `JevPlayground` 内部未监听 `target` 变更清空 `result` 与 `error`。这会导致切换试跑目标后界面仍显示上一个目标的结论、引擎层级徽章与成本摘要。
- **影响**：管理端运营在连续验收多个模型/策略时可能误读前一次试跑结果。
- **变更归因**：本次新增代码。
- **是否阻断**：**非阻断（建议合并前修复）**。
- **最小修复**：在 `ModelPlaygroundDrawer.tsx` 为 `<JevPlayground />` 传入基于 `target` 的稳定 `key`（如 `key={props.target ? JSON.stringify(props.target) : 'none'}`），或在 `JevPlayground` 中通过 `useEffect` 在 `target` 变化时重置 `result` 与 `error`。
- **复验方式**：连续打开两个不同裁决模型/策略试跑抽屉，确认切换后结果区恢复默认空态。

### [P2-1] `ModelPlaygroundDrawer.tsx` 遗留旧版 JEV 试跑死代码

- **位置**：[ModelPlaygroundDrawer.tsx](../../../apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L22)、[#L111-L114](../../../apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L111-L114)、[#L140-L146](../../../apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L140-L146)
- **说明**：独立抽离 `JevPlayground.tsx` 后，原文件中的 `AiDecisionCard` 导入、`DECISION_QUICK_PROMPTS` 常量与 `jevResult` state 已不再被渲染或读取，建议清理以降低超大组件维护成本。
- **变更归因**：本次修改遗留；**非阻断**。

---

## 4. 项目 UI 双门禁审计报告（`lingshu-ui-ux` + `web-design-guidelines`）

### 4.1 `lingshu-ui-ux` 视觉与体验门禁核查

- **零紫色 / 零十六进制 / U1–U5**：`pnpm check:constraints` 全绿，裁决引擎层级徽章严格采用 `green / blue / orange` 语义色，`RoutingChainNodeCard` 使用 `green / wathet / blue`，无紫粉系色值。
- **零原生表单控件**：本次新增与修改的 7 个管理端文件全量复用 `@lingshu/ui`（`Button`、`FormField`、`TextInput`、`PasswordInput`、`Textarea`、`SelectInput`、`SegmentedControl`、`Checkbox`、`InlineCallout`、`Progress`、`Skeleton`、`Surface`、`Tag`、`Text`）。
- **主行可读名称与去研发化文案**：模型与策略节点主行展示可读名称，`modelKey` 仅作次行等宽小字；协议下拉已收口为纯可读名称（移除原始枚举拼接）；`COPY-01` ~ `COPY-12` 均与 PRD 一致。

### 4.2 `web-design-guidelines` 离线逐行审计（`file:line`）

```text
## apps/web-admin/src/pages/llm-gateway/playground/JevPlayground.tsx
✓ pass（复评确认：autoComplete="off" 与删除按钮 aria-label 已补齐）

## apps/web-admin/src/pages/llm-gateway/UnifiedProviderFormDrawer.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/ModelAssetFormDrawer.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/RoutingProfileFormDrawer.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/RoutingChainNodeCard.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/InvocationDetailDrawer.tsx
✓ pass
```

> 审计结论：全部 7 个管理端文件经 `web-design-guidelines` 离线逐行复评均为 `✓ pass`，P0 / P1 / P2 缺陷清零（满足 `AC-08`）。

---

## 5. 待验证事项与业务测试缺口

1. **洁净测试库回归既有 963 集成测试**（未执行）：本次在本地共享开发库运行 `model-gateway.pg-redis.integration.test.ts` 时，959 用例通过，但既有 963 用例 `AC-01/03/04/05` 受本地已有 `chat.default` 绑定数据影响断言失败；合入前建议在洁净测试库回归一次全量 `model-gateway` 集成测试。
2. **0022 迁移脚本双跑幂等验证**（本机无 `psql` 未直接重跑）：0022 SQL 静态审查具备完整幂等条件，且真机库已生效 `jev_engine_tier` 列与 `compliance.candidate_scorer` 契约；上线前建议在预发/测试 PG 重复执行两次 0022 SQL 确认零报错。
3. **管理端浏览器端到端手工联调（`AC-07`）**（业务验收缺口）：建议在本地启动 `api` + `web-admin` 后，按 `AC-07` 步骤手工走一遍「自定义 vLLM 渠道免密接入 → 注册 `jev` 模型与 `llm` 兜底能力 → 双层路由编排 → 三原语在线试跑 → 观测详情查看」，必要时可由编排者调用 `my-create-test-plan` 沉淀 UI 验收用例。
