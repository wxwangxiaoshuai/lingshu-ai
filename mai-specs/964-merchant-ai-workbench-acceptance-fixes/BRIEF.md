# 964: 商家端 AI 总管家验收问题修复

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-merchant、packages/ui、packages/shared、apps/api、packages/agent-runtime |

## 一句话描述

修复灵枢验收反馈中商家端 AI 总管家的 9 项 bug 与 UI 问题：深度思考样式与正文输出自动折叠、聊天结束后 agent 终止延迟、未选深度思考仍思考、/ 技能唤起失效、复制与本轮消耗轻量化、会话列表操作按钮与删除危险态、原生滚动条治理、刷新后 URL sessionId 会话恢复失效、模型计价补齐写缓存/命中缓存/峰谷字段。

## 背景

来源为飞书《灵枢验收问题》文档未勾选的「商家端 AI 总管家」区块（revision 324）。966 已交付的商家端多会话 AI 工作台与管理端模型计价配置在验收中发现以上问题，需集中修复并通过真机验收。

## 关键决策

- 范围：仅「商家端 AI 总管家」9 项（用户 2026-12-11 确认）；知识库交互重构单独立项。
- BR-01：「深度思考」关闭（AUTO）= 完全禁用模型思考，依据验收反馈修正 AUTO 档语义，不新增枚举档位。
- FR-02：终态帧提前至业务流结束时点，归档/指标/收尾异步化；前端 error 帧对称清理流状态。
- FR-09：计价引擎已支持缓存/峰谷维度，纯表单缺口，零引擎改动。
- 产物：PRD（FR-01~09 / AC-01~09）、技术设计（T1~T8）、静态原型。

## 实施记录（T1~T8）

- T1 对话流：`workbench-primitives.tsx` 头像改 `AiRobotAvatar size="xs"`、复制/消耗改 `text-label` + 青绿 ◇；`WorkbenchMessageFeed.tsx` 思考自动折叠 streaming 参数修正。
- T2 菜单/滚动条：删除项 `tone="danger"`；`tokens.css` 全局 thin 滚动条。
- T3 刷新恢复：恢复会话前加 `currentStoreId` 就绪门禁。
- T4 AUTO 禁思考：`step-loop.ts` 丢弃 reasoning-delta（AUTO 档），配套单测。
- T5 终止时序：前端 error 终态回拉详情；后端归档与指标持久化并行。
- T6 `/` 技能：listSkills 失败置错误态，Composer 空态/错误态可感知（用 Text 原语）。
- T7 计价峰谷：`PricingMeterFormDrawer` 新增峰谷时段编辑（窗口/折数/节假日）；缓存命中/写入价字段原已在高级项。
- T8 验证：全仓 `pnpm typecheck` 27/27 通过、`pnpm check:constraints` 16/16 通过（含 U4/U7/U8 + UI 规范）、`runtime-hardening.test.ts` 9/9 通过（新增 FR-03 用例）。
- 代码评审：`review/code_review.md` 结论「有条件合并」；P2-1/P2-2 已修复，P2-3 接受现状。
- **结项说明（2026-12-11）**：静态验证与代码评审全绿，无 P0/P1 阻断，按用户指令结项。**遗留缺口**——真机浏览器走查（FR-02 终态时序 / FR-03 思考开关 / FR-07 滚动条 / FR-08 刷新恢复 / FR-09 峰谷计价）尚未执行，建议本地验收后跟进。技术债（独立）：`reasoningEffort` 未在 openai-compat-driver 序列化（DEEP 档无效）、全仓 `text-caption` 幽灵类、`PricingMeterFormDrawer` 超 300 行待拆分。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品规格 PRD](spec/PRD.md)（有效需求来源与 AC）
- [技术设计](design/TECH_DESIGN.md)（草案，待评审）
- [静态原型](spec/prototype/index.html)（对话流 + 会话列表修复态）
