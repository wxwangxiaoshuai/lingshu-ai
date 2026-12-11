# 商家端 AI 总管家验收问题修复 技术方案

> Feature：964 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（FR-01~09 / AC-01~09 / BR-01~02）| Profile：standard | 模板：mai-specs/_templates/TECH_DESIGN.tmpl.md | 代码基线：main | 状态：草案（待评审）

## 需求依据与验收

有效需求来源为 [PRD](./PRD.md)，AC 唯一维护于 PRD 第 9 章。本设计不新增 AC。代码定位来自 2026-12-11 代码探索（file:line 以实现时复核为准）。

## 1. 方案概述

### 1.1 设计目标与原则

- 纯修复 MVP：不改架构、不加依赖、不加表；一切字段/组件先查 `packages/*` 复用。
- UI 修复遵守 `lingshu-ui-ux` 门禁：零原生控件、视觉属性走语义原语、新 UI 导出登记画廊；实施任务包含 `web-design-guidelines` 离线逐行审计。
- 不破坏 966 已交付契约：A2UI 五类动作、SSE 网关协议帧型不变，仅调整终态帧时序与前端状态清理。

### 1.2 整体架构

修改集中在四个切面，无新增模块：

1. **对话流 UI**（`packages/ui/src/ai/ai-chat.tsx`、`workbench-primitives.tsx` + `apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx`）：思考块样式/头像/自动折叠/底部操作行。
2. **会话列表与全局滚动条**（`WorkbenchSidebarPanel.tsx` + `packages/ui` DropdownMenuItem danger 变体 + thin 滚动条 utility）。
3. **运行时序与思考语义**（`packages/agent-runtime`、`apps/agent-worker/src/run-scheduler.ts`、`packages/shared` agent 契约、`useWorkbenchController.ts`、`WorkbenchComposer.tsx`）。
4. **计价表单**（`apps/web-admin` `/llm-gateway`：`WizardStepPricing.tsx` 与共享 `PricingMeterFormDrawer` 两处入口）。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| D1 思考模式语义修正：AUTO=禁用思考，不新增 OFF 档 | 验收反馈明确"未选中即不应思考"；保持 `AUTO \| DEEP` 二档，UI/契约零改动，`engine-prepare` 将 AUTO 映射为关闭各厂商 reasoning 参数 | AUTO 原"模型自决"语义移除；备选三档 OFF/AUTO/DEEP 被否（UI 复杂、无需求方） | PRD 待确认事项已给默认结论，待用户点头 | 2.3.3 |
| D2 终态帧提前：业务流结束即 emit `done`，归档/指标/收尾异步化；前端 `error` 帧对称清理 streaming | 根因是 done 帧被 saveSessionCheckpoint/persistRunMetrics/runAfterRun/finishOrDequeue 阻塞；error 帧前端只记错误不清流导致永久"进行中" | 备选"前端超时兜底"治标不治本，被否；归档失败不影响用户可见终态，失败走守护任务（981） | 无 | 2.3.3 |
| D3 刷新恢复先对齐门店再判 reset | 疑似 `shouldResetWorkbenchOnStoreSwitch` 在 storeId 异步解析后误清已恢复会话；恢复流程改为等 currentStoreId 就绪后执行一次判定 | 无显著代价；跨门店 sessionId 降级为新会话（PRD FR-08） | 实施时以复现路径验证 | 2.3.2 |
| D4 thin 滚动条沉淀为 `@lingshu/ui` 语义 utility，全局复用 | 颜色走 tokens（outline），业务零字面量；一次沉淀全端受益 | 无 | 无 | 2.3.2 |

## 2. 详细设计方案

### 2.3 分模块详细设计

#### 2.3.1 对话流 UI（FR-01/04/06，AC-01/04/06）

- `packages/ui/src/ai/ai-chat.tsx` `AiReasoningBlock`：摘要态字阶 12px、次级色、降低边框重量；流式呼吸态保留；展开态沿用正文层次。已有折叠逻辑（streaming true→false `setOpen(false)`）不动。
- `WorkbenchMessageFeed.tsx:158`：`streaming` 由字面量 `true` 修正为 `!streaming.content`（对照 `ai-chat.tsx:173` 的既有范式），正文首帧到达即自动折叠——此为 FR-04 最小修复。
- `workbench-primitives.tsx` `WorkbenchAssistantTurn`：头像由 `Sparkles` 圆点（`:296-299`）改为复用已 import 的 `AiRobotAvatar size="xs"`（`ai-robot-avatar.tsx`，组件注释即定义 `xs` 为「消息流内嵌」档，与页头 `sm`/首屏 `lg` 同一机器人形象）；底部操作行（`:324-344`）改 12px 次级色，消耗文案对齐「◇ 本轮消耗 N 积分」等宽数字范式（参考 `credit-labels` 轻量样式），复制成功轻提示（复用 AppToaster/toast）。

#### 2.3.2 会话列表、滚动条与刷新恢复（FR-07/08，AC-07/08）

- `packages/ui` `DropdownMenuItem` 增加 `danger` 变体（红色文字 + danger-bg 悬停），登记画廊与状态矩阵；`WorkbenchSidebarPanel.tsx:182-188` 删除项改用该变体，二次确认 `AlertDialog` 不变。
- thin 滚动条：在 `packages/ui` 语义层新增 thin scrollbar utility（颜色引用 `--outline`），侧栏 `.sess-list` 与全仓滚动容器统一套用；禁止业务端写颜色字面量。
- 刷新恢复：`useWorkbenchController.ts:339-344` 的 `selectSession(initialSessionId)` 调整为在 `currentStoreId` 解析完成后执行；恢复的会话 `storeId` 与当前门店不一致时按 FR-08 安全降级 `startNewSession()`，不误清同门店会话（D3）。

#### 2.3.3 运行时序与思考语义（FR-02/03/05，AC-02/03/05）

- **FR-03（D1）**：`packages/agent-runtime` `engine-prepare.ts` 按 `turn/start` 事件的 `thinkingMode` 分派：`DEEP` → 现行为；`AUTO` → 构造模型请求时显式关闭 reasoning（OpenAI 兼容系 `enable_thinking=false` / `reasoning_effort` 关闭档，DeepSeek 系 `thinking` 关闭；无对应参数的厂商以系统指令兜底并丢弃残留思考帧）。`packages/shared` `AgentThinkingMode` 注释更新语义（枚举值不变，无 breaking）。
- **FR-02（D2）**：`apps/agent-worker/src/run-scheduler.ts` 将 `buildTerminalSseEvent` 的 emit 从"全部收尾完成后"提前到"业务流结束（正文/工具循环完结）"时点；`saveSessionCheckpoint`/`persistRunMetrics`/`pluginPipeline.runAfterRun`/`finishOrDequeue` 改为 emit 后异步执行，失败仅记日志并入 981 守护清扫。前端 `sse-stream.ts`/`useWorkbenchController.ts:281-295` 对 `error` 终态对称清理 `streaming` 并回拉详情。
- **FR-05**：`useWorkbenchController.ts:151-157` `listSkills` 的 `.catch(() => {})` 改为可感知降级：失败置 `skillsLoadError`，Composer `/` 菜单显示空态说明「技能列表加载失败，点此重试」；`WorkbenchComposer.tsx:53-68` 匹配逻辑不变。

#### 2.3.4 计价表单（FR-09，AC-09）

- `apps/web-admin` 两处计价入口（`WizardStepPricing.tsx:94-153` 与共享 `PricingMeterFormDrawer`）补齐 Schema 已有字段：`inputCachedPricePerMillionMicros`（缓存命中）、`cacheWritePricePerMillionMicros`（写缓存）、`offPeakSchedule`（峰谷时段 + `offPeakDiscountBps` + 假日），以及 `PricingChargeConfigSchema` 的 `cacheBenefitMode`/`offPeakBenefitMode` 受益方式。
- 金额输入沿用现有人话元字符串 + `yuanStringToMicros` 整数换算；峰谷留空 = 保持现行为（BR-02）。引擎 `calculateLlmTokenMetering` 已支持，零引擎改动。

### 2.4 供评审的代码设计（for review check）

**D1 AUTO 禁用思考（拟改 `engine-prepare.ts`，语义示意）**：

```ts
// 现状：thinkingMode 仅随 turn/start 事件透出，无任何消费方
// 拟新增：构造模型请求前的映射（纯函数，便于单测）
export function applyThinkingMode(
  mode: AgentThinkingMode,           // 'AUTO' | 'DEEP'（BR-01：AUTO = 关闭）
  request: ModelChatRequest,
): ModelChatRequest {
  if (mode === 'DEEP') return request;            // 深度思考：现行为
  return disableReasoning(request);               // 关闭各厂商 reasoning 参数；
                                                  // 无参数厂商兜底：系统指令 + 丢弃残留思考帧
}
```

**D2 终态帧提前（拟改 `run-scheduler.ts`，时序示意）**：

```ts
// 现状：executor.executeRun() 全量返回（含归档+指标+afterRun）后才 emit done
// 拟改：业务流结束即 emit 终态帧；收尾异步
const businessResult = await executor.executeBusinessStream(/* 正文/工具循环完结 */);
emit(buildTerminalSseEvent(businessResult));      // 用户可见终态，NFR-01 ≤1s
void finalize(businessResult)                     // 归档/指标/afterRun/finishOrDequeue
  .catch(err => logger.warn('run_finalize_failed', { traceId, runId, err })); // 981 守护兜底
```

**FR-04 一行修复（`WorkbenchMessageFeed.tsx:158`）**：

```diff
- <AiReasoningBlock content={streaming.thinking} streaming defaultOpen />
+ <AiReasoningBlock content={streaming.thinking} streaming={!streaming.content} defaultOpen />
```

**FR-09 计价表单字段（复用 `PricingCostConfigSchema`，不改引擎）**：新增三个受控输入 + 一个峰谷规则编辑块，提交前 `yuanStringToMicros` 换算，回显 `microsToYuanString`；`offPeakSchedule` 为可选对象，空值不写入配置。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| D2 终态提前后归档与用户可见状态短暂不一致（详情回拉拿到旧状态） | 会话列表状态闪动 | 终态帧携带终态摘要；回拉失败保留本地终态 | 真机观察 + 集成测试断言 |
| D1 各厂商关闭 reasoning 参数名不一致，个别渠道残留思考帧 | 关闭态仍见思考 | 丢弃残留思考帧兜底；真机按已接入渠道走查 | AC-03 双模式对比 |
| FR-08 竞争根因若另有他因（非 store 切换），D3 修复不生效 | 刷新仍失效 | 实施前先按探索路径复现验证，根因不符则回补设计 | AC-08 真机复现 |
| 计价新增字段被旧配置数据误读 | 计价漂移 | 字段可选、空值=现行为；集成测试覆盖留空/配置两态 | AC-09 集成断言 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版 |
|---|---|---|---|
| 商家端 ↔ API SSE 协议 | 兼容：帧型集合不变，仅 done/error 到达时点提前与 error 清流语义补齐 | 无 | 同仓同版 |
| shared `AgentThinkingMode` | 兼容：枚举值不变，仅 AUTO 语义修正 | 旧行为（AUTO 可思考）按验收要求移除 | 同仓同版 |
| 计价配置 Schema | 兼容：仅消费 Schema 已有可选字段，旧配置缺字段=现行为 | 无 | 同仓同版 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件 | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1 思考块样式+自动折叠+头像+操作行 | 2.3.1 | `ai-chat.tsx`、`workbench-primitives.tsx`、`WorkbenchMessageFeed.tsx` | 无 | AC-01/04/06；画廊无新增导出外的 U 门禁全绿 |
| T2 菜单 danger 变体+thin 滚动条 | 2.3.2（D4） | `packages/ui`（DropdownMenuItem、滚动 utility、registry.ts）、`WorkbenchSidebarPanel.tsx` | 无 | AC-07；新导出已登记画廊 |
| T3 刷新恢复时序修复 | 2.3.2（D3） | `useWorkbenchController.ts`、`workbench-rules.ts` | 复现验证 | AC-08 单店/多店通过 |
| T4 AUTO 禁用思考 | 2.3.3（D1） | `engine-prepare.ts`、shared 注释 | 无 | AC-03 双模式；纯函数单测 |
| T5 终态帧提前+error 清流 | 2.3.3（D2） | `run-scheduler.ts`、`sse-stream.ts`、`useWorkbenchController.ts` | 无 | AC-02；真机 PG+Redis 集成 |
| T6 `/` 技能降级修复 | 2.3.3 | `useWorkbenchController.ts`、`WorkbenchComposer.tsx`、`ai-chat-composer.tsx` | 无 | AC-05 正常/空态/失败态 |
| T7 计价表单补字段 | 2.3.4 | `WizardStepPricing.tsx`、`PricingMeterFormDrawer` | 无 | AC-09 集成测试，零脏数据 |
| T8 web-design-guidelines 离线逐行审计 + check:constraints + 受影响包 typecheck | 1.1 | 全部变更文件 | T1-T7 | P0/P1 缺陷清零，门禁全绿 |
