# Feature 900 架构方案评审报告

- **评审对象**：[PRD](../spec/PRD.md)、[TECH_DESIGN](../design/TECH_DESIGN.md)
- **初评结论**：需要修改（2 P0 / 4 P1 / 3 P2）
- **复核状态**：全部 P0 / P1 与 P2-2 / P2-3 已在 `PRD.md` 与 `TECH_DESIGN.md` 中完整闭环（待编码与测试验证）

## 关键发现与闭环记录

| 编号 | 级别 | 问题摘要 | 处理状态与修正位置 |
|---|---|---|---|
| P0-1 | P0 | `viral.video_render` 为 `PLATFORM_ABSORBED`（`holdId: null`）时，`viral-video-render.handler.ts` 会因 `!holdId` 抛错、TTS 硬传 `AGGREGATE_TO_PARENT`、且失败/取消分支无法退出 `PENDING` | 已关闭：TECH_DESIGN §2.4/T5 明确放宽 `holdId: string \| null`，无 Hold 时 TTS 走 `billingContext: { mode: 'PLATFORM_WAIVED', reason: 'VIRAL_VIDEO_RENDER_PLATFORM_ABSORBED' }`，`settlementStatus` 初始/终态正确落 `SETTLED` / `RELEASED` |
| P0-2 | P0 | `viral.*` 计费收口遗漏 `apps/agent-worker/src/worker-app.ts:877-903` 与 `sharedViralModule` 双路径统一接入 | 已关闭：TECH_DESIGN §2.4/T5 明确 `apps/api/src/app.ts`（`sharedViralModule` 与 `reserveRenderHold`）和 `apps/agent-worker/src/worker-app.ts` 均统一复用 `createViralMeteringSettlementAdapter` |
| P1-1 | P1 | `geo-probe.service.ts` 两处预检仍传裸 `ctx.tenantId` 跳过退款暂停桶校验，且调用处仍传硬编码 `points` | 已关闭：TECH_DESIGN §2.4 明确两处预检均传完整 `ctx` 且仅 `requiredPoints > 0` 时预检；`createGeoMeteringCreditAdapter` 忽略硬编码 `points`，严格按 `pricing_meters` + `keywordCount` 实算 |
| P1-2 | P1 | 5 个待改 `web-admin` 文件超或贴近 300 行红线，且 `AdminMarginSimulatorPanel` 缺 `supportsPromptCache` prop 透传 | 已关闭：TECH_DESIGN §2.5/T6 明确拆分 `pricing-meter-form.model.ts`、`PricingMeterFormModal.tsx` 等并透传 `supportsPromptCache`；按 `pnpm check:constraints` 门禁验收 |
| P1-3 | P1 | `pricing-meter-form.builders.ts` 用 `\|\| 200` / `\|\| 1` 会吞掉 `0` 值；`hasCustomAdvanced` 漏判新字段；`UpdatePricingMeterInputSchema` 缺 `getChargeConfigModeViolation` | 已关闭：TECH_DESIGN §2.2/§2.5 明确严格非负整数解析、补全 `hasCustomAdvanced` 并在 `UpdatePricingMeterInputSchema` 补齐 `mode` 与 `chargeConfig` 校验 |
| P1-4 | P1 | `model-gateway-api.ts` 路径归属与 Seed 归档复用说明修正 | 已关闭：TECH_DESIGN §2.5 修正为 `apps/web-admin/src/api/model-gateway-api.ts` |
| P2-1 | P2 | 移除 `meterKey` 后跳过 ToolPlane Step ① 单轮预算检查 | 接受（MVP）：原 `agent.llm_step` 本就不存在，总余额仍由下游预检保护 |
| P2-2 | P2 | `PricingMeterBasicFields` / `AdminMarginSimulatorPanel` / `InvocationDetailModal` 残留「能量点」 | 已关闭：T6 顺手统一为「积分」 |
| P2-3 | P2 | 澄清 `PLATFORM_ABSORBED` 不写 0 分 `credit_ledgers` | 已关闭：PRD FR-03 明确仅记观测日志/结构化日志 |
