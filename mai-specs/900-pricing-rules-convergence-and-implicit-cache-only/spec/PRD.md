# PRD：积分规则全业务收口、隐式前缀缓存精简与计价表单修复

> 状态：草案 | 负责人：汪小帅

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. 显式写缓存（`cache_write_tokens` / `cacheControl` / `cacheable`）仅在 `anthropic_messages` 协议有最小实现，国产主力渠道（DeepSeek、千问、火山方舟、智谱、Kimi）全部走 `openai_chat` 且不触发显式写缓存；保留写缓存逻辑反而引入双算风险、冗余表列与困惑的计价表单输入框。
  2. 5 个总管家工具声明了不存在的 `meterKey: 'agent.llm_step'` 且未标 `billingOwnership: 'DOWNSTREAM_SERVICE'`，最前置预检会返回 `SERVICE_UNAVAILABLE` 或与下游业务重复扣费。
  3. GEO 云端快检（`geo.probe`）与追爆中心（拆解/生成/视频渲染）硬编码积分与成本直调 `creditService`，完全绕过 `pricing_meters`，管理端改价、套餐折扣与 `PLATFORM_ABSORBED` 不生效。
  4. 管理端计价规则表单存在 3 处缺陷：将 `cacheBenefitMode` 与 `offPeakBenefitMode` 强行合并保存导致静默覆盖；`LLM_TOKEN + FIXED_POINTS` 硬编码 `输出 = 输入 × 4` 且无法配置缓存命中单价；`FLAT_UNIT` 无法配置 `unitStep` / `roundingMode` 且毛利试算缺少缓存命中维度。
  5. `vercel-driver.ts` 漏读 Google Gemini 隐式缓存命中字段；`DEFAULT_PRICING_METERS` 中仍遗留无运行期调用的 `llm.vision-rpa` 与 `media.video-remix`。
- **目标**：
  1. 全栈彻底移除显式写缓存逻辑、计价字段与 `model_invocation_logs.cache_write_tokens` 表列，仅保留前缀匹配隐式缓存（5 层字节级稳定前缀 + 会话粘滞路由）。
  2. 修复 5 个总管家工具的 `agent.llm_step` 断层。
  3. 将 `geo.probe` 与 `viral.deconstruct` / `viral.draft_generate` / `viral.video_render` 全量收口到 `pricing_meters` + `meteringService`。
  4. 修复管理端积分规则表单与调用详情/快速配价/毛利试算 UI，确保零原生控件、零硬编码色值、文案去研发化。
  5. 平滑归档无运行期依赖的 `llm.vision-rpa`、`media.video-remix`。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事 | 关联需求 |
|---|---|---|---|---|
| US-01 | 平台定价管理员 | 在管理端 `/billing` 或 `/llm-gateway` 配置模型/工具计价 | 希望计价配置只呈现真实生效的能力（仅保留前缀隐式缓存命中，无写缓存干扰），并可独立配置缓存/低谷红利归属、三维固定扣分与按量步长/取整 | FR-01, FR-04 |
| US-02 | 平台定价管理员 | 调整 `geo.probe` 或追爆中心计费规则 | 希望修改单价、套餐折扣或改为平台承担后，业务端预检与实扣立即生效，无需发版改代码 | FR-03 |
| US-03 | 商家用户 | 通过经营总管家触发 GEO 探针/起草、追爆拆解/成稿或托管任务试跑 | 希望工具调用不再因不存在的 `agent.llm_step` 报「暂时无法确认积分」，且不产生双重扣费 | FR-02 |
| US-04 | 平台运维/研发 | 查看模型调用详情与运行大盘缓存节省统计 | 希望仅统计真实发生的隐式前缀缓存命中（含 Google Gemini），不再展示恒为 0 的「缓存写入」指标 | FR-01, FR-05 |
| US-05 | 商家用户 | 查看积分消耗流水 | 希望追爆、素材理解、桌面真探针等消费动作均展示中文可读名称，不暴露英文 `meterKey` | FR-06 |

## 3. 功能需求（What）

### 3.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-03 | GEO 云端快检预检/扣费、追爆拆解/成稿/视频渲染发起与结算 | 租户上下文、关键词数或任务入参 | 经 `pricingService.getActiveMeterByKey` + `calculateUsageMetering` 实时读取生效规则；`PLATFORM_ABSORBED` 返回 0 并跳过预冻结/扣分（不写 0 分流水，仅记观测/结构化日志；视频渲染 TTS 子调用切 `PLATFORM_WAIVED`）；否则走 `meteringService` 真实扣分并记录 `costCnyMicros` 与锁定费率快照 | 管理端改价、套餐折扣与 `PLATFORM_ABSORBED` 实时生效 | 无 |
| FR-05 | 调用 Google Gemini 协议模型且上游返回 `cachedContentTokenCount` | `providerMetadata.google` | `vercel-driver.ts` 提取隐式缓存命中 Token 并归一化至 `inputCachedTokens` | 正确计费与观测缓存命中率 | FR-01 |

### 3.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 全栈模型调用、计量核算、表结构、Seed 与管理端展示 | 原四维 Token / 写缓存字段与 `cacheable` / `cacheControl` | 移除 `cache_write_tokens` 列（迁移 `0074`）、清理现行 `pricing_meters` JSONB 写缓存键、移除 `cacheWrite*` / `cacheCreation*` / `cacheable` / `cacheControl` 逻辑与 UI；保留 5 层字节级稳定前缀与会话粘滞路由 | 全栈统一为三维 Token（`inputUncachedTokens` / `inputCachedTokens` / `outputTokens`）+ 独立 `reasoningTokens` | 无 |
| FR-02 | 总管家执行 `geo_trigger_probe`、`geo_draft_syndicate_content`、`viral_feed_and_deconstruct`、`viral_generate_drafts`、`sys_routine_run_now` | 工具调用参数 | 移除不存在的 `meterKey: 'agent.llm_step'`，显式声明 `meterKey: null` 与 `billingOwnership: 'DOWNSTREAM_SERVICE'` | 工具层零误拦截、零重复预冻结 | 无 |
| FR-04 | 管理端打开计价规则编辑/新建弹窗或毛利试算 | 表单编辑项 | 拆分 `cacheBenefitMode` 与 `offPeakBenefitMode` 独立下拉；补齐 `LLM_TOKEN + FIXED_POINTS` 三维独立扣分输入框；补齐 `FLAT_UNIT` `unitStep` 与 `roundingMode`；毛利试算支持 `inputCachedTokens`；删除写缓存输入框 | 编辑保存不再静默覆盖，所有计价能力完整闭环 | FR-01 |
| FR-06 | 商家端查看积分流水 & Seed 幂等同步 | 流水列表 / Seed 初始化 | 补齐商家端中文标签（`viral.deconstruct`、`viral.draft_generate`、`viral.video_render`、`geo.desktop_probe`、`asset.understand`）；从 `DEFAULT_PRICING_METERS` 移除 `llm.vision-rpa`、`media.video-remix` 并在 Seed 平滑归档并失效 Redis 缓存 | 商家端零英文 `meterKey` 暴露；无死规则噪音 | FR-03 |

## 4. UI 视觉与交互

**设计依据**：`.agents/skills/lingshu-ui-ux/SKILL.md` 与 `docs/design/lingshu-design-v4.html`。本次仅修改管理端既有居中弹窗与明细卡片（`PricingMeterBasicFields.tsx`、`PricingMeterAdvancedSection.tsx`、`PricingMeterFormModal.tsx`、`BatchQuickPricingPanel.tsx`、`InvocationDetailModal.tsx`、`AdminMarginSimulatorPanel.tsx`、`AdminPricingMeterTab.tsx`）及商家端 `credit-labels.ts`，不新增页面或抽屉，不引入新色值/原生表单控件，全部复用 `@lingshu/ui`。

| 页面区域/控件 | 新增/变更 | 功能与交互说明 | 关联需求 |
|---|---|---|---|
| `PricingMeterBasicFields` | 变更 | `LLM_TOKEN + FIXED_POINTS` 拆分为「百万未缓存输入固定扣分（积分）」与（`hasOutputTokens` 时）「百万输出固定扣分（积分）」；统一「能量点」→「积分」 | FR-04 |
| `PricingMeterAdvancedSection` | 变更 | 删除「百万缓存写入成本（元）」；保留「百万缓存命中输入成本（元）」并更新 tooltip 为隐式前缀缓存；拆分为「缓存命中红利归属」与「低谷时段红利归属」两个独立下拉；`LLM_TOKEN + FIXED_POINTS` 支持「百万缓存命中输入固定扣分（积分）」；`FLAT_UNIT` 新增「计费步长」与「取整方式」 | FR-01, FR-04 |
| `AdminMarginSimulatorPanel` | 变更 | `LLM_TOKEN` 且 `supportsPromptCache` 时新增「缓存命中 Tokens」输入（默认 0）并透传 `simulateMargin`；「能量点」统一为「积分」 | FR-04 |
| `BatchQuickPricingPanel` | 变更 | 删除「百万写缓存进价（元）」输入框 | FR-01 |
| `InvocationDetailModal` | 变更 | 删除「缓存写入」指标单元格；「能量点」统一为「积分」 | FR-01 |
| `AdminPricingMeterTab` | 变更 | `LLM_TOKEN + FIXED_POINTS` 策略列展示每百万输入/输出积分单价 | FR-04 |

**状态与反馈**：全部表单字段使用 `@lingshu/ui` `FormField` / `TextInput` / `SelectInput`，提交前做前端范围校验并在 `InlineCallout tone="error"` 原位提示；保存成功通过 `toast.success` 反馈；通过 `web-design-guidelines` 离线逐行审计（`references/command.md`）。

## 5. 业务规则与约束（Rules）

| 规则 ID | 规则说明 | 关联需求 |
|---|---|---|
| BR-01 | 仅保留前缀匹配隐式缓存，禁止向任意上游协议发送 `cacheControl` / `cache_control` 显式写缓存指令 | FR-01 |
| BR-02 | `pricing_meter_versions` 不可变历史快照与在途 `credit_holds` 读取必须向后兼容（Zod Schema 禁止 `.strict()` 拦截未知旧键） | FR-01 |
| BR-03 | 所有付费业务前置检查链中，只读余额预检必须最前置；`PLATFORM_ABSORBED` 策略必须返回 0 积分且跳过 `estimateAndHold` / `consumeDirect` | FR-03 |
| BR-04 | 保留 `agent.temp_hire` 与 `storage.overage` Seed（存在既有测试与历史审批回放依赖），仅归档零运行期依赖的 `llm.vision-rpa` 与 `media.video-remix` | FR-06 |

| 非功能 ID | 要求 | 验证口径 |
|---|---|---|
| NFR-01 | 多租户隔离、逻辑外键无 `FOREIGN KEY` DDL、全中文注释、`pnpm check:constraints` 全绿 | 静态门禁 + 迁移 SQL 审查 |
| NFR-02 | 管理端改动页面符合 `lingshu-ui-ux` 与 `web-design-guidelines` 离线逐行审计（0 P0 / 0 P1） | 离线逐行自检 + `check:constraints` |

## 6. 范围与边界（Scope）

- **包含**：FR-01 ~ FR-06 全部代码、迁移 `0074`、Seed 同步、单测、真机 PG+Redis 集成验收与 UI 审计。
- **不包含**：Batch File / Batch Chat 离线批量 API 计价、5m/1h 多档显式写缓存计价、超长上下文阶梯定价、厂商内置工具附加费、新建 `storage.overage` 定时扣费任务。
- **依赖**：本地 PostgreSQL 16 与 Redis 7（真机集成验证必需）。

## 7. 验收标准（Acceptance Criteria）

### AC-01：显式写缓存全栈清零且历史兼容
- **Given**：执行迁移 `0074` 后的数据库与全量源码
- **When**：检索 `cacheWrite` / `cache_write` / `cacheCreation` / `cacheControl` / `cacheable` 并用含旧键的快照反序列化
- **Then**：`model_invocation_logs` 无 `cache_write_tokens` 列；现行 `pricing_meters` JSONB 无写缓存键；生产源码与测试零残留（历史迁移 `0013`、`0074` 与 HTTP SSR `cacheable` 变量除外）；Zod 反序列化旧快照不报错。

### AC-02：隐式前缀缓存完整可用（含 Gemini）
- **Given**：Agent 5 层上下文装配与三大协议驱动
- **When**：调用 `assembleFiveLayerMessages`、`openai-compat-driver`、`vercel-driver`（含 Gemini `cachedContentTokenCount`）
- **Then**：前 3 层与排序工具列表字节级稳定并生成 `stablePrefixHash`；不发送任何 `cacheControl`；DeepSeek/OpenAI/千问/Anthropic/Gemini 隐式缓存命中均准确写入 `inputCachedTokens` 且从 `inputUncachedTokens` 正确扣减（Anthropic 不减）。

### AC-03：总管家 5 个工具不再因 `agent.llm_step` 失败
- **Given**：装配完整 `createCoreToolPlane`
- **When**：检查与执行 `geo_trigger_probe`、`geo_draft_syndicate_content`、`viral_feed_and_deconstruct`、`viral_generate_drafts`、`sys_routine_run_now`
- **Then**：5 个工具均为 `meterKey: null` 且 `billingOwnership: 'DOWNSTREAM_SERVICE'`，不再向 `toolBillingGate` 请求 `agent.llm_step`。

### AC-04：GEO `geo.probe` 动态计费生效
- **Given**：真机 PG + Redis 环境
- **When**：修改 `geo.probe` 单价/套餐折扣/改为 `PLATFORM_ABSORBED` 并触发 `CLOUD_LIGHT` 探针
- **Then**：预检与实扣均按最新 `pricing_meters` 生效（`PLATFORM_ABSORBED` 扣 0 分且放行），并写入真实 `costCnyMicros`。

### AC-05：追爆 `viral.*` 动态计费生效
- **Given**：真机 PG + Redis 环境且 Seed 新增 `viral.deconstruct` / `viral.draft_generate` / `viral.video_render`
- **When**：修改任一规则单价/改为 `PLATFORM_ABSORBED` 并执行拆解、生稿、渲染准备
- **Then**：预检、预冻结 Hold、结算/释放均按 `pricing_meters` 实时生效，并写入真实 `costCnyMicros`。

### AC-06：管理端计价表单全缺陷修复与 UI 合规
- **Given**：编辑同时包含 `cacheBenefitMode: 'PASS_THROUGH'` 与 `offPeakBenefitMode: 'PLATFORM_ARBITRAGE'` 的规则、`LLM_TOKEN + FIXED_POINTS` 规则与 `FLAT_UNIT` 规则
- **When**：在表单保存并运行毛利试算
- **Then**：红利归属互不覆盖；三维固定扣分独立保存无 `× 4` 硬编码；`unitStep` 与 `roundingMode` 正确落库；毛利试算透传 `inputCachedTokens`；无「写缓存/缓存写入」文案；`pnpm check:constraints` 与 `web-design-guidelines` 离线审计全绿。

### AC-07：废弃规则归档与商家端标签补齐
- **Given**：执行 `seedCatalogAndPricing` 与商家端流水渲染
- **When**：检查 `llm.vision-rpa` / `media.video-remix` 状态与 `formatMeterKeyForMerchant`
- **Then**：旧规则在存量库平滑 `ARCHIVED` 并失效 Redis 缓存；商家端对 `viral.*`、`geo.desktop_probe`、`asset.understand` 返回中文业务名。

## 待确认事项

无。
