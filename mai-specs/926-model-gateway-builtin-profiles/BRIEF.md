# 926: 模型网关内置策略体系重构与多模态契约极简化

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/model-runtime,packages/kb,packages/core-domains,apps/api,apps/agent-worker,apps/job-worker,apps/web-admin |

## 一句话描述

收敛模型网关为固定系统内置策略（4 档数字员工对话策略 + 13 条系统专用功能策略），彻底移除自定义策略维护；以多模态履行契约四态（关闭/全链原生/仅强链原生/桥接）与深度思考契约作为唯一真源，删除重复冲突的强链专属附加能力与基础能力手勾选框，并收口数字员工仅关联内置对话策略与存量回迁。

## 背景

当前模型网关存在 chat.default 与 chat.general 定位重叠、自定义策略维护负担重且易导致碎片化、配置表单中「多模态履行契约与深度思考」与「强链专属附加能力」功能重叠且语义冲突等问题。需梳理全系统模型调度场景，固化简洁精准的内置策略体系并消除契约配置冲突，提升配置易用性与前后端能力自省一致性。

## 关键决策

- **固定 17 条内置策略体系**：4 档数字员工对话策略（`chat.standard` 默认档、`chat.deep`、`chat.fast`、`chat.multimodal`）+ 13 条系统专用功能策略，彻底移除自定义策略维护；`chat.multimodal` 图片锁定必须原生（仅 `NATIVE`/`PRO_NATIVE`），`chat.fast` 禁止设置 `always_on` 深度思考。
- **后台非对话调用归口**：企微客服/养熟/线索抽取 → `chat.fast`；GEO 一稿多态长文改写 → `chat.standard`；知识库图片理解与企微客户发图描述 → `chat.multimodal`；`agent.utility` 空链回退 `chat.fast`。
- **多模态四态唯一真源**：新增 `PRO_NATIVE`（仅强链原生），4 档对话策略系统锁定基础能力 `['chat', 'tool_use']`（强结构化系统策略如 `compliance.rewrite` 继续锁定 `['chat', 'structured']`），彻底移除表单基础/强链两排能力手勾选框；运行时按实际 `messages` 含 `PRO_NATIVE` 原生块升档并优先于思考关闭态（严禁向 `always_on` 模型下发 `enable_thinking: false`）。
- **双档智能分级重构（方案 A）**：物理移除静态工具数升档（`upgradeOnToolsMinCount`）与旧视觉硬升档（`upgradeOnVision`），输入长度阈值仅统计本轮用户消息正文（默认 1500 字，剔除 System Prompt 与工具定义），保留硬能力升档（`PRO_NATIVE` / 深度思考）与可选 JEV 轻量语义分流。
- **零技术债彻底清理原则**：不做历史兼容壳，一次性物理删除 `model_routing_profiles` 废弃列（`pro_required_capabilities`、`profile_type` 与索引）、旧策略行、废弃枚举/接口及旧 Key 回退分支，同步更新 `agent_preset_versions.model_profile_key` 列默认值为 `'chat.standard'`。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格 PRD（有效需求与 AC 来源）](spec/PRD.md)
- [管理端高保真静态原型](spec/prototype/index.html)
- [技术方案 TECH_DESIGN](design/TECH_DESIGN.md)
- [代码设计附录 CODE_DESIGN](design/CODE_DESIGN.md)
- [方案评审报告](review/design_review.md)
- [代码评审报告（复评通过）](review/code_review.md)
