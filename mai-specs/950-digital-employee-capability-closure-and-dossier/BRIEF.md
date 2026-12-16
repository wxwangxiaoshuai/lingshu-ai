# 950: 数字员工四元能力闭环与职业档案升级

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/agent-runtime,packages/ui,apps/api,apps/agent-worker,apps/web-merchant,apps/web-admin |

## 一句话描述

落地数字员工×技能×连接器×知识库四元能力模型（D1–D4）、修复 3 项 P0 运行时越权/断链缺陷并差异化 11 位官方员工 Seed，同步升级管理端配置面及商家端数字员工团队页、自然眨眼机甲微动效与 4 Tab 真数据职业档案弹窗闭环。

## 背景

现有数字员工团队页与版本配置尚未贯通技能交付示例、连接器权限上界与按员工精准知识库绑定，且存在 skill_load 绕过连接器上界、selectedSkillCodes 误收窄及总管家委派交集误杀等 P0 缺陷。结合定稿的四元能力模型与 V4 职业档案原型，需一期端到端打通底座、运行态与双端体验。

## 关键决策

- **四元能力模型（D1–D4）**：Skill 单源承载 SOP + `sampleOutput` + `starterPrompt`；Connector 为员工权限上界（`NONE`/`ALL`/`ALLOWLIST`）+ 技能软依赖，运行时强制取交集；KB 支持平台默认策略 + 租户精准绑定（`boundKbIds`）；商家端去 ERP 化。
- **先能力、后员工与四元标准分类**：沉淀四组标准字典——员工职责分类（Hero `全局统筹` + 5 个专项能力类：`内容获客` / `客户跟进` / `销售转化` / `经营分析` / `合规风控`）、技能分类（7 类，含 `system_ops` 系统操作不对租户可见、仅管理端维护并默认绑定总管家）、连接器能力分类（7 类单选主类）、知识库业务分类（6+1 下拉标准分类）；管理端支持快速配置化装配或新建数字员工，11 位官方员工保留差异化框架与轻量真实官方技能 Seed，**严禁伪造尚未实现的外部连接器**。
- **总管家系统级中枢锁定**：AI 经营总管家（`orchestrator`）全局视角硬锁定（商家端档案隐藏知识库绑定调整，管理端锁定 `kbPolicy=ALL`/`connectorPolicy=ALL`/`boundSkillCodes=null`），并独占承接未来平台能力下沉的 `system_ops` 系统操作技能（严格受用户 RBAC 与 HITL 红线约束）。
- **官方知识库与行业技能双维正交隔离**：平台官方库（`PLATFORM_SHARED`）新增 `industry`（复用 `TENANT_INDUSTRIES` 8 大行业，或 `null` 表示全行业通用）与标准 `bizScope`；商家端官方库与员工档案列表仅展示同行业或全行业通用库（改行业时已挂载库保留可读、未挂载旧行业库隐藏）；管理端官方库弹窗拆为「所属行业 + 业务分类」双下拉，商家自建门店库「业务分类」统一为 6+1 下拉（默认 `general`）。行业级技能同步按租户行业过滤。
- **RBAC 权限复用与单多店边界**：零新增权限码，Tab 2 调整知识库绑定、私有技能归属与置顶（每员工上限 2 席）、Tab 4 收回渐进授权复用 `agent.config.manage`；连接器去连接复用 `connector.manage`；专员只读，单店隐藏门店概念。
- **防脏数据原子清理**：禁用/删除门店私有技能、删除/卸载知识库、或管理端停用/删除被引用技能与连接器前，弹窗显式列出受影响数字员工名称，确认后后端同事务原子剔除关联与置顶记录（数据库零脏引用，前端招式顺位补齐 / KB 清空回退默认策略）。
- **页面融合与 4 Tab 固定视口档案**：保留 `/agents` 三 Tab + 总管家 Hero 舞台（新增「查看档案」次按钮），下方融合职责筛选、搜索、Top 3 精选招式卡片与机甲自然眨眼微动效（无线上调试按钮）；职业档案采用 951 固定视口居中 `Modal` + Footer 动态主按钮。

## 上下文索引

- **有效需求来源**：[产品需求规格（PRD）](spec/PRD.md)（Profile：`standard`，已定稿）
- **技术设计方案**：[技术方案（TECH_DESIGN）](design/TECH_DESIGN.md) · [代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md) · [HTML 审阅版](design/TECH_DESIGN.html)（已评审）
- **评审记录**：[设计评审](review/design_review.md) · [代码评审](review/code_review.md)（二轮复评通过）
- **交互原型**：[高保真静态 HTML 原型](spec/prototype/index.html)
- [素材索引](context/_INDEX.md)
- [四元能力模型定稿 v1](context/digital-employee-capability-model.md)
