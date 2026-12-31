# 业务测试计划

[返回需求简报](../BRIEF.md)

## 范围与依据

- 需求来源：[spec/PRD.md](../spec/PRD.md)（AC-01 ~ AC-07）
- 技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)
- 目标：验证显式写缓存彻底清零且仅保留隐式前缀缓存（含 Gemini）、总管家 5 工具不再触发 `agent.llm_step` 预检阻塞、GEO/追爆动态改价真实生效、管理端计价表单缺陷全修复与 UI 合规。

## 已有测试覆盖

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及结果依据 | 仍需补验的部分 |
|---|---|---|---|
| AC-01/AC-02 计量纯函数 | `packages/billing/src/domain/usage-metering.test.ts` | 峰谷、BigInt 向上取整、套餐折扣 | 删除写缓存断言，补齐三维隐式缓存命中 + `cacheBenefitMode`/`offPeakBenefitMode` 独立 + `LLM_TOKEN + FIXED_POINTS` 三维单价 |
| AC-02 模型驱动归一化 | `packages/model-runtime/src/domain/domain.test.ts`, `openai-compat-driver.test.ts` | Token 归一化与 OpenAI 兼容驱动 | 删除写缓存断言，补充 Gemini `cachedContentTokenCount` 提取与 `anthropic_messages` 不发 `cacheControl` |
| AC-02 Agent 稳定前缀 | `packages/agent-runtime/src/agent-plugins.test.ts` | 5 层上下文与 `stablePrefixHash` | 删除 `cacheable` 断言 |
| AC-06 管理端快速配价与毛利试算 | `apps/web-admin/src/pages/llm-gateway/batch-quick-pricing-panel.test.tsx`, `AdminMarginSimulatorPanel.test.tsx` | 表单提交与试算展示 | 删除写缓存字段，补齐编辑不覆盖 `cacheBenefitMode`、三维固定扣分、`unitStep`/`roundingMode`、缓存命中毛利试算单测 |
| AC-01/AC-04/AC-05 真机 PG+Redis 计价 | `apps/api/src/modules/catalog-pricing/catalog-pricing.pg-redis.integration.test.ts`, `apps/api/test/catalog-pricing.routes.integration.test.ts` | 幂等 Seed、锁费率、释放/补扣 | 验证 `0074` 删列、旧规则归档、`geo.probe` 与 `viral.*` 动态改价及 `PLATFORM_ABSORBED` |

## 待验业务用例

### TC-01：显式写缓存全栈清零与历史快照兼容
- 关联需求：AC-01
- 前提与数据：执行 `0074` 迁移；构造含旧键 `cacheWritePricePerMillionMicros` 的历史规则 JSON。
- 操作步骤：检查 `model_invocation_logs` 表结构与 `pricing_meters`；运行 `PricingCostConfigSchema.parse` 反序列化历史 JSON；全仓搜索写缓存标识符。
- 预期结果：表列与现行键已移除；历史快照解析无报错；生产与测试代码零写缓存残留。
- 验证方式与证据：迁移 SQL 执行输出 + 单测 + PowerShell grep 报告。

### TC-02：隐式前缀缓存命中（含 Google Gemini）
- 关联需求：AC-02
- 前提与数据：构造 `anthropic_messages` 与 `google_gemini` 请求/响应 mock。
- 操作步骤：调用 `toCoreMessages` 检查无 `cacheControl`；调用 `extractRawUsage`/`normalizeTokenUsage` 验证 Gemini `cachedContentTokenCount`。
- 预期结果：不注入 `cacheControl`；Gemini 命中数准确进入 `inputCachedTokens` 并从 `inputUncachedTokens` 扣除。
- 验证方式与证据：`packages/model-runtime` 单元测试。

### TC-03：总管家 5 个工具零 `agent.llm_step` 拦截
- 关联需求：AC-03
- 前提与数据：装配 `sys-geo`、`sys-viral`、`sys-routine` 工具包到 `createCoreToolPlane`。
- 操作步骤：检查 5 个工具 `meterKey` 与 `billingOwnership`，并模拟通过 `toolPlane.executeTool` 调用。
- 预期结果：`toolBillingGate.preCheckQuota` 与 `holdCredits` 不再被以 `'agent.llm_step'` 调用。
- 验证方式与证据：单元测试。

### TC-04：GEO 云端快检动态改价与 `PLATFORM_ABSORBED`
- 关联需求：AC-04
- 前提与数据：真机 PG + Redis；测试租户与初始积分；`geo.probe` 默认 5 点/词。
- 操作步骤：先调价至 8 点/词触发 `CLOUD_LIGHT` 验证预检与扣分均为 8；再改为 `PLATFORM_ABSORBED` 验证 0 扣分且放行。
- 预期结果：余额扣减与 `cost_cny_micros` 均与 `pricing_meters` 实时一致。
- 验证方式与证据：真机 PG + Redis 集成测试（`finally` 还原规则并清缓存）。

### TC-05：追爆拆解/生稿/渲染动态改价与 `PLATFORM_ABSORBED`
- 关联需求：AC-05
- 前提与数据：真机 PG + Redis；Seed 后的 `viral.deconstruct` / `viral.draft_generate` / `viral.video_render`。
- 操作步骤：分别修改 `viral.deconstruct` 单价验证 Hold/Commit 扣分与 `costCnyMicros`；改 `PLATFORM_ABSORBED` 验证 `holdId: null` 零扣分放行。
- 预期结果：动态改价实时生效；测试后无脏数据残留。
- 验证方式与证据：真机 PG + Redis 集成测试（`finally` 还原规则并清缓存）。

### TC-06：管理端计价表单全缺陷修复与 UI 门禁
- 关联需求：AC-06
- 前提与数据：`cacheBenefitMode: 'PASS_THROUGH'` 与 `offPeakBenefitMode: 'PLATFORM_ARBITRAGE'` 的 LLM 规则；`LLM_TOKEN + FIXED_POINTS` 规则；`FLAT_UNIT` 规则。
- 操作步骤：构建提交载荷并验证字段；运行 `AdminMarginSimulatorPanel` 缓存命中试算；执行 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。
- 预期结果：红利归属互不覆盖；三维固定扣分独立保存无 `× 4` 硬编码；`unitStep`/`roundingMode` 正确提交；毛利试算透传 `inputCachedTokens`；门禁与离线审计全绿。
- 验证方式与证据：`apps/web-admin` 单元测试 + `pnpm check:constraints` + 逐行审计记录。

### TC-07：废弃规则平滑归档与商家端中文标签
- 关联需求：AC-07
- 前提与数据：存量库中含 `llm.vision-rpa` 与 `media.video-remix` 的 ACTIVE 行。
- 操作步骤：执行 `seedCatalogAndPricing`；调用 `formatMeterKeyForMerchant`。
- 预期结果：两条旧规则被归档为 `ARCHIVED` 并失效 Redis 缓存；追爆/素材理解/桌面真探针均显示中文名。
- 验证方式与证据：Seed 集成测试 + 检查输出。

## 待确认与补齐事项

- 真机验证前置：当前本地 PostgreSQL `5432` 与 Redis `6379` 端口未启动，执行 TC-04 / TC-05 / `0074` 迁移前需启动本地 PG 与 Redis 服务。
