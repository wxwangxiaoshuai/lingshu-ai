# 素材索引 — 944

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- Wave 4 路线图重排已确定本需求为顺位 1（P0），是 GEO 三明治、追爆内容工厂与企微私域承接的共同前置依赖（见 docs/planning/phase1-sdd-roadmap.md 与 docs/planning/geo-sandwich-discussion-and-roadmap-replan.md）。
- 代码库已预置部分底座可直接复用，避免重复造轮子：packages/db 已有 agent_handoffs（0025 迁移，9 态防环交接状态机、hop_count、visited_agents_json、packet_json、outcome_json、idempotency_key）；packages/shared 已有 lead.view / lead.follow / lead.handoff 三级权限包、LEAD_TRANSFER 交接类型（含 refs.leadIds）与 lead_handoff A2UI 卡片契约；packages/ui 已有 lead_handoff 业务卡注册；apps/web-merchant 侧栏已预留 /crm（私域客户，lead.view 权限）与 /growth（全域获客）占位入口。

## 开放问题

- 统一线索池在商家端的落点：是复用并点亮 /crm（升级为「线索与客户」），还是新增独立入口，同时支持在 AI 总管家对话流内通过系统能力包（sys_lead）与 A2UI 卡原位查/建/跟进/交接？
- 线索生命周期状态机与字段粒度：MVP 覆盖哪些状态（如 NEW → CONTACTED → QUALIFIED → WON / LOST / INVALID）、联系方式脱敏与去重合并策略（手机号 / 企微 externalUserId / 平台昵称）如何界定？
- 强归因与软归因（暗号 / 独立活码 / 页面参数）的规则引擎归属与数据结构：暗号匹配与活码映射表是否在本期统一落库并暴露标准归因解析端口，供 GEO 与企微直接复用？
- 跨 Agent 线索交接总线与已有 agent_handoffs（Feature 960）的关系：是在 agent_handoffs 上扩展 lead_id 索引并构建业务事件层（lead/captured + 《线索交接单》），还是独立建表？
- 无企微/GEO 上游时的本期端到端验收闭环：如何通过手工录入/导入、总管家对话建线索、公开留资测试入口或模拟渠道事件，完整验证 入池 → 归因 → 交接唤醒 → 跟进 → ROI 聚合？
