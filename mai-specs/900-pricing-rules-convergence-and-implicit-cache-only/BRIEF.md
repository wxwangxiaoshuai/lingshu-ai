# 900: 积分规则全业务收口、隐式前缀缓存精简与计价表单修复

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | shared,billing,db,model-runtime,agent-runtime,core-domains,api,agent-worker,web-admin,web-merchant |

## 一句话描述

移除全栈显式写缓存逻辑与表字段仅保留隐式前缀缓存；修复总管家 agent.llm_step 断层、收口 GEO/追爆硬编码计费至 pricing_meters，并修复管理端计价表单红利覆盖与固定扣分残缺问题。

## 背景

当前积分规则模块存在工具 meterKey 缺失、GEO/追爆硬编码绕过计价表、表单覆盖缓存红利策略等闭环漏洞，且显式写缓存未在国产模型渠道启用反而增加系统复杂度与双算风险。

## 关键决策

- **移除显式写缓存（D-01）**：迁移 `0074_drop_model_cache_write_tokens.sql` 安全删除 `model_invocation_logs.cache_write_tokens` 并裁剪现行 `pricing_meters` JSONB 写缓存键，保留不可变 `pricing_meter_versions` 历史快照；Zod Schema 不加 `.strict()`。全栈仅保留隐式前缀缓存（含 Google Gemini `cachedContentTokenCount` 提取）。
- **工具层去双扣（D-02）**：5 个总管家工具（`geo_trigger_probe`、`geo_draft_syndicate_content`、`viral_feed_and_deconstruct`、`viral_generate_drafts`、`sys_routine_run_now`）改为 `meterKey: null, billingOwnership: 'DOWNSTREAM_SERVICE'`。
- **GEO/追爆计费收口（D-03/D-05）**：新增 `viral.deconstruct` / `viral.draft_generate` / `viral.video_render` 种子规则及 `createGeoMeteringCreditAdapter` / `createViralMeteringSettlementAdapter`，完整支持动态改价、套餐折扣与 `PLATFORM_ABSORBED`（0 分跳过 Hold，TTS 走 `PLATFORM_WAIVED` 仅记 COGS）。
- **平滑归档旧规则（D-04）**：归档零生产调用的 `llm.vision-rpa` / `media.video-remix` 并失效 Redis 缓存；保留 `agent.temp_hire` / `storage.overage`。
- **管理端表单与复评闭环**：拆分 `cacheBenefitMode` 与 `offPeakBenefitMode`、补全 `LLM_TOKEN + FIXED_POINTS` 三维独立输入与 `FLAT_UNIT` `unitStep`/`roundingMode`、修复 `AdminMarginSimulatorPanel` 缓存命中试算与 `0%` 红线输入；补齐渲染早退终态闭合、追爆 `persisted` 守卫与 GEO 扣费异常终态闭合。

## 验证摘要

- 残余检索：`packages,apps` 仅剩 `0013` / `0074` 迁移与反向断言测试。
- 门禁与构建：`pnpm check:constraints` 通过（SQL 75 / TS 2320 / UI 970，30/30 约束测试 + UI 规范校验）；10 个受影响包构建通过，5 个应用 `tsc --noEmit` 全绿。
- 单元与真机集成测试：`billing` 8/8、`agent-runtime` 8/8、`system-packs-billing` 1/1、`model-runtime`（含 Redis）22 文件 125/125、`web-admin` 定价 3 文件 7/7；本地 PG 16 + Redis 7 完成 `0022..0074` 迁移，API 5 套件 16/16 + 新增 `business-metering-convergence.pg-redis.integration.test.ts` 1/1 + `viral-video-render.idempotency.pg-redis.integration.test.ts` 4/4 全绿，测试租户零残留（本地 `agent_presets` 为空属环境未初始化，可通过 `pnpm official:seed -- --allow-missing-embedding` 补齐）。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [PRD](spec/PRD.md)
- [技术方案](design/TECH_DESIGN.md)
- [业务测试计划](test/TEST_PLAN.md)
- [架构评审](review/design_review.md)
- [代码评审](review/code_review.md)
