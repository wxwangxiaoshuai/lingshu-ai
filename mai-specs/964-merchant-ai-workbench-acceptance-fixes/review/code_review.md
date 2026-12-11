# 代码评审报告 · 964 商家端 AI 总管家验收问题修复

> 评审基线：HEAD `47f441d`，工作区 12 个修改文件 + 2 个未跟踪目录（`.workbuddy/`、`mai-specs/964-.../`）
> 需求来源：[spec/PRD.md](../spec/PRD.md)（FR-01~09 / AC-01~09）；设计：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)（T1~T8）
> 评审方法：逐文件 diff 审查 + 双 UI Skill（lingshu-ui-ux + web-design-guidelines 离线逐行审计）+ 已有验证证据复核

## 1. 总体结论

**有条件合并**。无 P0/P1 阻断项；静态验证（`pnpm typecheck` 27/27、`pnpm check:constraints` 16/16、`runtime-hardening.test.ts` 9/9）全部通过。存在 3 项 P2 建议与 4 项真机验证缺口，需在合并前补齐真机走查证据或明确接受为后续跟进。

## 2. 范围与证据

| 验收项 | 实现位置 | 证据 |
|---|---|---|
| FR-01 头像复用机器人图标 | `workbench-primitives.tsx` | diff 核对：Sparkles→`AiRobotAvatar size="xs"`，与页头/首屏同形象；typecheck 通过 |
| FR-04 思考自动折叠 | `WorkbenchMessageFeed.tsx:158` | diff 核对：`streaming` 字面量 true→`!streaming.content`；与 `ai-chat.tsx` `AiMessageBubble` 范式一致 |
| FR-06 复制/消耗轻量化 | `workbench-primitives.tsx` | diff 核对：`text-caption`→`text-label` + `◇` accent 点缀；U4 门禁通过 |
| FR-07 删除危险态 + 滚动条 | `WorkbenchSidebarPanel.tsx`、`tokens.css` | diff 核对：`tone="danger"`；全局 thin 滚动条走 `--color-outline` 无字面量（U1 通过） |
| FR-08 刷新恢复 | `useWorkbenchController.ts` | diff 核对：恢复前加 `currentStoreId` 就绪门禁 |
| FR-02 终止时序 | `useWorkbenchController.ts`（error 回拉）、`engine.ts`（并行） | diff 核对 + 单测 |
| FR-03 AUTO 禁思考 | `step-loop.ts` | diff 核对 + 新增单测（`runtime-hardening.test.ts` 9/9 通过） |
| FR-05 `/` 技能降级 | `useWorkbenchController.ts`、`WorkbenchComposer.tsx` | diff 核对：错误态 + `Text` 原语空态 |
| FR-09 计价峰谷 | `PricingMeterFormDrawer.tsx` | diff 核对：峰谷时段编辑 + `buildOffPeakSchedule` 校验 |

未覆盖/不能静态判断：FR-02/03/07/08/09 的真实用户旅程需真机浏览器观察（见待验证事项）。

## 3. 关键发现

### P2-1：峰谷前端校验不完整（`PricingMeterFormDrawer.tsx` `buildOffPeakSchedule`）—— ✅ 已修复

- **位置**：`buildOffPeakSchedule`（约 :328-360）
- **机制**：只校验 `HH:mm` 格式（`/^\d{2}:\d{2}$/`），未校验 ①`endTime > startTime`、②小时/分钟合法范围（如 `25:99` 可通过）、③谷折数过小导致 `Math.round(discount*1000)=0` 违反后端 `offPeakDiscountBps min 1`。以上缺陷由后端 Zod 兜底（保存时报错），无数据损坏，但错误提示不够前置。
- **归因**：本次新增。
- **是否阻断**：否。
- **复核依据**：已修复——严格时间正则 `^([01]\d|2[0-3]):[0-5]\d$`、`endTime <= startTime` 校验、`discount < 0.001` 下限、`Math.max(1, Math.round(...))` 兜底；`web-admin` typecheck 通过。

### P2-2：峰谷时间字段 `inputMode="numeric"` 不适合 HH:mm —— ✅ 已修复

- **位置**：`PricingMeterFormDrawer.tsx` 峰谷窗口开始/结束时间 `TextInput`（约 :962、:980）
- **机制**：`inputMode="numeric"` 唤起无冒号数字键盘，移动端难输入 `09:00`。
- **归因**：本次新增（沿用了价格字段的 inputMode 习惯）。
- **是否阻断**：否。
- **复核依据**：已修复——两处时间字段改 `inputMode="text"`，`web-admin` typecheck 通过。

### P2-3：engine.ts 并行化在归档失败时指标可能重复写入

- **位置**：`packages/agent-runtime/src/core/engine.ts`（约 :334-357）
- **机制**：`Promise.all([saveSessionCheckpoint, persistRunMetrics])` 中，若归档(COS)失败而指标(PG)成功，`Promise.all` reject → 进入 catch 再次 `persistRunMetrics(FAILED, forceAllWasted)`。`completeRun` 为按 `runId` 的幂等 UPDATE（`agent-run.repo.ts:128`），两次写最终以 FAILED 覆盖，无数据损坏，仅多写一次。原代码在 `persistRunMetrics` 自身失败时同样存在 catch 重试，本改动放大了触发面。
- **归因**：本次改动放大（原逻辑在归档失败时仅一次写入）。
- **是否阻断**：否。
- **最小修复**：用 `Promise.allSettled` 并在归档失败时单独标记；或接受现状并在注释注明幂等性。

## 4. 待验证事项（合并前置）

| 项 | 验证动作 | 完成条件 |
|---|---|---|
| FR-02 终止时序 | 真机对话，正文完成后观察「进行中」呼吸点/输入框恢复时延；制造模型断连验证 error 终态回拉 | ≤ 数秒恢复；error 终态呼吸点熄灭 |
| FR-03 思考开关 | 真机对话，关闭深度思考发消息，确认无思考块、归档无 thinking；开启后有思考 | 双模式对比通过 |
| FR-07 滚动条/菜单 | 浏览器走查会话列表滚动条（thin+悬停加深）与删除菜单危险红 | 无原生粗滚动条；删除项红色 |
| FR-08 刷新恢复 | 真机刷新 `?sessionId=...`，单店/多店两种租户确认选中态恢复 | 选中态与内容区一致；跨门店安全降级 |
| FR-09 峰谷计价 | 管理端配置峰谷时段保存回显，触发带缓存命中/峰外时段的调用验证计价与毛利试算一致 | 配置回显正确；计价断言一致；零脏数据 |

## 5. 其他建议

- **技术债（独立跟进，不在本次）**：`reasoningEffort` 未在 `openai-compat-driver.buildRequestBody` 序列化，DEEP 档的 `reasoningEffort:'high'` 实际未下发，深度思考增强未真正生效。建议单独开 model-runtime 驱动层修复。
- **技术债（独立跟进）**：全仓 `text-caption` 为 Tailwind 未定义幽灵类（字号不生效），本次涉及处已改 `text-label`，建议单独立项全仓清理。
- **体量提示**：`PricingMeterFormDrawer.tsx` 已 1100 行（U6 仅提示不阻断），建议后续按峰谷/折扣拆分子组件。

## 6. 双 UI Skill 审计结论

- **lingshu-ui-ux**：零紫色、零字面量（颜色走 token）、零原生控件（峰谷用 `Switch/Button/TextInput/FormField/Surface/Text`）、文案去研发化（「峰谷时段计价」「谷时段折扣」等人话表述）——通过。
- **web-design-guidelines 离线逐行**：峰谷星期多选 `aria-pressed` 语义正确；FormField `id` 关联正确；装饰 ◇ `aria-hidden`；开关 `aria-label` 齐全；无 `<div onClick>`、无 `outline-none` 无替代、无 `transition:all`。P2-2 的 inputMode 见关键发现。
