# 素材索引 — 980

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 架构定位：本 Feature 属于 Wave 2（W2-2）领域护栏与跨端交互契约底座层，由 packages/compliance（DDD 域 #6 全域合规闸门引擎与 Port）、packages/db（词库持久化表与 Seed）、packages/shared（双轨 A2UI / HITL / Handoff / Compliance SSOT 契约）与 apps/api（双端词库与合规自检 API）组成。
- 词表能力在本 Feature 完整建库落地：落地 compliance_dictionaries 与 compliance_word_entries（零物理外键 + FORCE RLS + 中文 COMMENT + 显式 tenantId），支持平台基础库/行业库/渠道库/租户黑名单/租户持证白名单五层叠加，Redis 版本号驱动多实例 DFA 快照热刷新，并提供管理端（/api/v1/admin/compliance/*）与商家端（/api/v1/merchant/compliance/*）物理隔离 API；严禁提供绕过平台红线词库的后门。
- 高性能 DFA 引擎需支持抗变体归一化（全半角、大小写、零宽字符、插空符号）并精确映射回原文字符区间 { start, end }，区分 BLOCK / WARN 分级并输出法规/平台依据与建议替换词；同步实现合规触达时段（默认东八区 08:30-20:00）与 AI 标识强制校验。
- 语义复核定位：本 Feature 仅在 packages/compliance 定义 ComplianceSemanticReviewPort 与 ComplianceRewritePort 接口及两阶段编排钩子（含改写后二次 DFA 复检闭环），具体 LLM 适配器留待 W2-3（llm-runtime-layer）实现并做好登记。
- A2UI 协议升级为双轨统一 Surface 架构（对齐 A2UI v0.9 规范 + ChatGPT 对话流交互范式）：底层采用 createSurface / updateComponents / updateDataModel / deleteSurface 与客户端回传 A2UIUserAction（含 JSON Pointer 数据绑定与结构/状态解耦）；轨道 A 为强事务内置业务卡片（step_rail、hitl_approval、compliance_rewrite、credit_insufficient、temp_hire_confirm、lead_handoff、content_preview）；轨道 B 为 LLM 自主生成声明式 UI（基于受控 lingshu.basic.v1 Catalog 的扁平邻接表组件树，零 HTML/JS 注入，零紫色语义属性，服务端 Zod 护栏校验与安全降级）。
- 原生支持结构化多字段对象合规检查（如笔记 title/body/tags/firstComment），返回全局摘要与按字段分组的高亮区间；交互体验遵循单卡收敛、顶部总览与问题字段跳转、合规字段默认折叠、原文内联高亮解说、三档改写自由度（AI 全篇改写 / 单字段改写 / 行内手动微调自动重检），并同步沉淀至 lingshu-ui-ux/references/a2ui-patterns.md。
- 本 Feature 按 Wave 2 后端与契约先行策略，不包含 web-merchant / web-admin 前端页面开发（留待 Wave 3 消费）。

## 开放问题

- 管理端词库批量导入的格式约定（JSON 数组 vs CSV）及单批条数/单租户自定义词条上限阈值，待技术设计阶段拍板。
- A2UI 自主生成模式（lingshu.basic.v1 Catalog）组件数上限、最大嵌套深度与允许触发的客户端 action 类别白名单，待技术设计/PRD 阶段细化。
- ComplianceRewritePort 与 ComplianceSemanticReviewPort 在 W2-3 落地前，是否需要内置确定性本地 Mock/规则改写适配器供本 Feature 集成测试与联调验证。
