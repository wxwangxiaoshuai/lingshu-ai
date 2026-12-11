# 代码评审报告：模型网关全链路产品体验与配置流重构（Feature 967）

> 评审日期：2026-12-11（复评完成）
> 有效需求来源：[spec/PRD.md](../spec/PRD.md)（`FR-01` ~ `FR-08`、`BR-01` ~ `BR-07`、`NFR-01` ~ `NFR-04`、`AC-01` ~ `AC-10`）
> 参考技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) · [review/design_review.md](design_review.md)
> 评审结论：**有条件合并**（0 个 P0、0 个 P1、0 个 P2；首轮 3 个 P1 与 4 个 P2 建议已全部闭环复验，双端构建与真机集成全绿；仅余人工浏览器交互走查待业务侧确认）

---

## 1. 总体结论

**结论：有条件合并（代码侧无未关闭阻塞）**

- **首轮发现闭环核验**：
  1. **P1-1 已关闭**：[RoutingProfilesTab.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/RoutingProfilesTab.tsx#L92-L111) 已增加 `handledFocusSeqRef` 按 `focusSeq` 去重（兼顾首屏加载态 `loading && profiles.length === 0`），列表刷新或策略保存不再重复弹出抽屉。
  2. **P1-2 已关闭**：[WizardStepConnect.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/wizard/WizardStepConnect.tsx#L90-L120) 切换协议时按新 `credentialMode` 重算可复用渠道来源并重置不兼容复凭状态，且明文密钥区兜底条件改为 `!(state.reuseCredential && reusableSources.length > 0)`，消除死锁。
  3. **P1-3 已关闭**：[PlaygroundExecutionSummaryBar.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/PlaygroundExecutionSummaryBar.tsx#L63-L108) 新增异步作业摘要构造函数 `buildAsyncJobPlaygroundSummary`，[ModelPlaygroundDrawer.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L443-L469) 已向 `ImageGenPlayground`、`VideoGenPlayground`、`AsrPlayground`、`TtsPlayground` 透传 `modelsByKey` 并全模态接入 `<PlaygroundExecutionSummaryBar />`。
  4. **P2-1 ~ P2-4 与 `web-design-guidelines` 细节已全部关闭**：步骤 1 加载态拆分为 `'probe' | 'skip' | null`；`onToggleVendorId` 已判重；集成测试改为显式造数 + 硬断言并纳入 `afterAll` 清理；3 个 Tab 文件已统一去除 UTF-8 BOM；3 处 placeholder 已补齐本地化示例与省略号 `…`。
- **自动化验证全绿**：`pnpm check:constraints`（14/14）、前端单测（7/7）、真机 PG + Redis 集成测试（3/3）、`@lingshu/web-admin` 与 `@lingshu/api` 的 `typecheck` 及生产 `build` 均退出码 `0`。
- **成立条件**：见第 4 节人工浏览器端到端走查（无代码阻塞，可按需在本地开发环境直连验证后结项）。

---

## 2. 评审范围、基线与验证证据

### 2.1 比较基线与工作区范围

- **Git HEAD**：`643debdd0eee4a1b38614ecdaed92630aaf15254`（`feat(capability-hub): complete 969 connectors, MCP/HTTP bridge, OAuth 2.1 & Skill 2.0`）
- **Staged 变更**：无
- **Unstaged 变更（22 文件）**：
  - `packages/shared/src/model-runtime.ts`
  - `packages/db/src/repositories/model-runtime.repository.ts`、`packages/db/src/repositories/tenant.repository.ts`
  - `apps/api/src/modules/model-gateway/model-gateway.routes.ts`、`model-gateway.service.ts`、`model-gateway.pg-redis.integration.test.ts`
  - `apps/web-admin/src/api/model-gateway-api.ts`、`apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx`
  - `apps/web-admin/src/pages/llm-gateway/{AsyncJobsTab,InvocationsTab,LlmGatewayPage,ModelAssetFormDrawer,ModelPlaygroundDrawer,OverviewTab,ProvidersAndModelsTab,RoutingProfileFormDrawer,RoutingProfilesTab}.tsx`
  - `apps/web-admin/src/pages/llm-gateway/playground/{ImageGenPlayground,VideoGenPlayground,AsrPlayground,TtsPlayground}.tsx`
  - `mai-specs/ROADMAP.md`
- **Untracked 新增源码与测试（13 文件，含复评更新后 SHA-256 前 8 位指纹）**：
  - `apps/api/src/modules/model-gateway/model-gateway-bff.helpers.ts`（239 行，`73FF4102`）
  - `apps/web-admin/src/components/pricing/pricing-units.ts`（77 行，`B900FE36`）、`pricing-units.test.ts`（59 行，`72E87B2E`）
  - `apps/web-admin/src/pages/llm-gateway/GatewayReadinessBar.tsx`（120 行，`648CFA36`）
  - `apps/web-admin/src/pages/llm-gateway/PlaygroundExecutionSummaryBar.tsx`（158 行，`55F57326`）
  - `apps/web-admin/src/pages/llm-gateway/ProviderSetupWizardDrawer.tsx`（631 行，`D2CDE031`）
  - `apps/web-admin/src/pages/llm-gateway/RoutingChainNodeCard.tsx`（111 行，`93E05E38`）
  - `apps/web-admin/src/pages/llm-gateway/wizard/WizardStepConnect.tsx`（412 行，`46B0D55D`）
  - `apps/web-admin/src/pages/llm-gateway/wizard/WizardStepModels.tsx`（221 行，`11530A19`）
  - `apps/web-admin/src/pages/llm-gateway/wizard/WizardStepPricing.tsx`（195 行，`F301A9E5`）
  - `apps/web-admin/src/pages/llm-gateway/wizard/WizardStepVerify.tsx`（93 行，`60506C20`）
  - `apps/web-admin/src/pages/llm-gateway/wizard/provider-code-helper.ts`（37 行，`8DF8E04C`）、`provider-code-helper.test.ts`（20 行，`09467DF8`）

### 2.2 已执行命令与观察（复评实测）

| 检查项 | 命令（工作目录 `d:\dev\lingshu-ai`） | 退出码 | 结果 |
| --- | --- | --- | --- |
| 工程与 UI 静态门禁 | `pnpm check:constraints` | `0` | L3（SQL:19, TS:818, UI:340）、T1/T2、U1–U5 及 UI 规范校验全部通过（14/14） |
| 前端纯函数单测 | `pnpm --filter @lingshu/web-admin exec vitest run src/components/pricing/pricing-units.test.ts src/pages/llm-gateway/wizard/provider-code-helper.test.ts` | `0` | 2 文件 7 用例全部通过（492ms） |
| 后端真机 PG + Redis 集成测试 | 注入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`，运行 `pnpm --filter @lingshu/api exec vitest run src/modules/model-gateway/model-gateway.pg-redis.integration.test.ts` | `0` | 3/3 通过（385ms），含直连模型不误标已归档与平台内部租户名硬断言，`afterAll` 清理无脏数据 |
| TypeScript 类型检查与双端生产构建 | `pnpm --filter @lingshu/web-admin typecheck && build`、`pnpm --filter @lingshu/api typecheck && build` | `0` | `web-admin`（Vite 1992 modules，2.03s）与 `api`（tsc）全部构建通过 |

### 2.3 验收标准（AC）覆盖对照

| AC | 核心实现 | 证据状态 | 缺口 / 备注 |
| --- | --- | --- | --- |
| AC-01 顶层 IA 与就绪度条 | `LlmGatewayPage.tsx`、`GatewayReadinessBar.tsx`、`model-gateway-bff.helpers.ts` | 集成测试通过 + 静态审查（P1-1 已关闭） | 缺浏览器交互走查 |
| AC-02 4 步接入向导闭环 | `ProviderSetupWizardDrawer.tsx`、`wizard/*.tsx` | 静态审查 + 后端草稿探活集成测试 | 需浏览器实操走查 4 步全链路 |
| AC-03 同厂商跨能力域复凭 | `resolveProviderCredential`、`WizardStepConnect.tsx` | 集成测试通过 + 静态审查（P1-2 已关闭） | 无代码缺口 |
| AC-04 异常与分权降级 | `WizardStepConnect.tsx`、`WizardStepPricing.tsx` | 静态审查确认 | 缺权限账号浏览器实测 |
| AC-05 模型资产表单分级 | `packages/shared/src/model-runtime.ts`、`ModelAssetFormDrawer.tsx` | 静态审查 + `typecheck` + `build` 通过 | 缺浏览器表单提交回归 |
| AC-06 共享计价抽屉换算 | `pricing-units.ts`、`PricingMeterFormDrawer.tsx` | 单测 4/4 通过 + 静态审查 | 缺 `/billing` 与 `/llm-gateway` 双页浏览器回归 |
| AC-07 路由策略可视化与防呆 | `RoutingProfileFormDrawer.tsx`、`RoutingChainNodeCard.tsx` | 静态审查确认（已含 P1-1 VLM 兜底） | 缺浏览器交互验证 |
| AC-08 保存并试跑与命中摘要 | `RoutingProfilesTab.tsx`、`ModelPlaygroundDrawer.tsx`、`PlaygroundExecutionSummaryBar.tsx`、`playground/*.tsx` | 全模态（文本/JEV/向量/重排/OCR/审核/生图/视频/ASR/TTS）已接入（P1-3 已关闭） | 缺浏览器实跑验证 |
| AC-09 全视图零裸 ID | `OverviewTab` / `RoutingProfilesTab` / `InvocationsTab` / `AsyncJobsTab` + `loadReadableNameResolver` | 真机集成硬断言通过 + 静态审查（P2-3 已关闭） | 无代码缺口 |
| AC-10 工程门禁与双 UI 审计 | 全仓静态门禁 + 离线 `web-design-guidelines` 逐行审计 + 双端生产构建 | 全部通过（0 P0/P1/P2 缺陷） | 见第 5 节逐行审计明细 |

---

## 3. 关键发现（复评均已关闭）

### [P1-1 · 已关闭] 就绪度引导条「去配置」跳转后，保存策略或刷新列表反复重开抽屉

- **位置**：[RoutingProfilesTab.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/RoutingProfilesTab.tsx#L92-L111)
- **复核依据**：已引入 `handledFocusSeqRef` 消费 `focusSeq`，在 `loading && profiles.length === 0` 时等待首屏数据加载完毕再消费一次，后续 `loadData()` 或保存策略不再重开抽屉。

### [P1-2 · 已关闭] 接入向导步骤 1 开启同厂商复凭后切协议导致密钥输入死锁

- **位置**：[WizardStepConnect.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/wizard/WizardStepConnect.tsx#L90-L120) · [WizardStepConnect.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/wizard/WizardStepConnect.tsx#L225)
- **复核依据**：新增 `handleProtocolChange` 按新协议 `credentialMode` 重算兼容来源，不兼容时自动重置 `reuseCredential: false` 与 `reuseSourceProviderId: ''`；明文密钥区渲染条件同步改为 `!(state.reuseCredential && reusableSources.length > 0)` 双重兜底。

### [P1-3 · 已关闭] 生图/视频/ASR/TTS 四个多模态试跑分支接入 `PlaygroundExecutionSummaryBar`

- **位置**：[ModelPlaygroundDrawer.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L443-L469) · [PlaygroundExecutionSummaryBar.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/PlaygroundExecutionSummaryBar.tsx#L63-L108)
- **复核依据**：4 个子试跑组件均已透传 `modelsByKey` 并接入 `<PlaygroundExecutionSummaryBar />`（ASR/TTS 消费同步 `meta` + `billingSummary`，图像/视频消费异步作业句柄与轮询详情）。

---

## 4. 待验证事项（合并前人工走查建议）

以下仅剩浏览器实操走查（自动化门禁、单测、真机集成测试与双端生产构建已全部通过）：

1. **端到端浏览器交互走查（AC-01 / AC-02 / AC-04 / AC-07 / AC-08 / AC-09）**：
   - 验证 4 步接入向导完整闭环（含中途关闭由就绪度条续办、无 `admin.pricing.manage` 账号的分权降级提示）；
   - 验证 `/llm-gateway` 与 `/billing` 双页打开 `PricingMeterFormDrawer` 新建/编辑与历史 bps 回显（AC-06）；
   - 验证 `RoutingProfileFormDrawer` 能力大类切换防呆、VLM 兜底入链与「保存并试跑」上下文衔接。

---

## 5. 双 UI Skill 审查结果（`lingshu-ui-ux` + `web-design-guidelines`）

### 5.1 `lingshu-ui-ux` 视觉与体验门禁

- **通过项**：`pnpm check:constraints`（U1–U5 与 UI 规范脚本）全部 0 报错；彻底零紫色；`apps/web-admin` 零颜色/字阶/圆角/阴影硬编码类；零原生 `<button>/<input>/<select>/<option>/<textarea>`；零外部竞品品牌名；主 CTA 显式 `variant="primary"`；全部 5 个 Tab 主行均以人类可读名称为主、内部 ID 为次行等宽辅助。
- **体量提示（U6，非阻断）**：`PricingMeterFormDrawer.tsx`（822 行）、`RoutingProfileFormDrawer.tsx`（878 行）、`ProviderSetupWizardDrawer.tsx`（631 行）超过 300 行建议线，后续迭代可按子区块拆分。

### 5.2 `web-design-guidelines` 离线逐行审计（复评全绿，0 缺陷）

```text
## apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx
✓ pass（已修复 :780 placeholder 补齐 "…"）

## apps/web-admin/src/pages/llm-gateway/wizard/WizardStepConnect.tsx
✓ pass（已修复 :363/:378 Header placeholder 为中文示例并补齐 "…"）

## apps/web-admin/src/pages/llm-gateway/PlaygroundExecutionSummaryBar.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/playground/ImageGenPlayground.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/playground/VideoGenPlayground.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/playground/AsrPlayground.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/playground/TtsPlayground.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/GatewayReadinessBar.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/RoutingChainNodeCard.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/wizard/WizardStepModels.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/wizard/WizardStepPricing.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/wizard/WizardStepVerify.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/ModelAssetFormDrawer.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/RoutingProfileFormDrawer.tsx
✓ pass
```

---

## 6. 首轮 P2 建议闭环记录（均已关闭）

1. **[已关闭] [ProviderSetupWizardDrawer.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ProviderSetupWizardDrawer.tsx#L96)**：已将步骤 1 加载态拆分为 `connectAction: 'probe' | 'skip' | null`，分别展示「正在测试连通…」与「正在保存…」并互斥禁用。
2. **[已关闭] [ProviderSetupWizardDrawer.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ProviderSetupWizardDrawer.tsx#L604-L606)**：`onToggleVendorId` 追加模型 ID 时已增加 `prev.includes(id)` 判重。
3. **[已关闭] [model-gateway.pg-redis.integration.test.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.pg-redis.integration.test.ts#L618-L678)**：用例内显式写入一条直连指定模型的 `PLATFORM_TENANT_ID` 调用日志（`afterAll` 清理），并将 `直连指定模型`（`profileArchived === false`）与 `平台内部` 租户名改为无条件硬断言，实测 3/3 通过。
4. **[已关闭] [AsyncJobsTab.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/AsyncJobsTab.tsx#L1)、[InvocationsTab.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/InvocationsTab.tsx#L1)、[ProvidersAndModelsTab.tsx](file:///d:/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ProvidersAndModelsTab.tsx#L1)**：已统一去除 UTF-8 BOM。
