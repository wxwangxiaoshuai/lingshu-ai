# 素材索引 — 950

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [digital-employee-capability-model.md](./digital-employee-capability-model.md) | md | 2026-12-16 架构与产品审查定稿结论 v1 | 定义数字员工（AgentPreset）× 技能（Skill）× 连接器（Connector）× 知识库（KB）四元能力模型（D1–D4）、职业档案 4 Tab 真数据对照清单及 3 项 P0 存量运行时漏洞清单。 | 2026-12-16 | — |

## 关键发现

- 设计稿原型真源：docs/design/dossier/index.html（含 motion.js、portrait.js）与 docs/design/scenes/digital-team.html，默认灵动版（studio）+ 明亮科技蓝规范。
- 已确认决策 1（页面布局融合）：保留商家端 /agents 顶部「数字员工 / 技能库 / 连接器」三 Tab 外壳与「AI 经营总管家 Hero 协作舞台」，下方「我的团队」区域融合 dossier/index.html 的职责分类筛选（全部 / 内容获客 / 客户跟进 / 经营支持）+ 关键词搜索 + 新版员工卡片（套餐三态点、3 个精选招式标签、「查看档案」+「让总管家安排」）与机甲自然眨眼/唤醒/悬停微动效（遵循 prefers-reduced-motion，线上不放「预览眨眼/重播眨眼/暂停动效」调试按钮）。
- 已确认决策 2（试用与安排路径）：点击卡片「让总管家安排」或档案弹窗「试用『XX』示例」后，直接跳转 /workbench，通过 location.state 一次性预填该招式的 starterPrompt 并自动挂载对应 selectedSkillCodes 胶囊（不自动发送、不扣次，尊重冻结/只读态）。
- 已确认决策 3（商家端写操作闭环）：档案弹窗 Tab 2「技能与资料」支持有权限角色（老板/店长）原位绑定/解绑该员工关联的门店知识库（boundKbIds），连接器未连接态支持原位「去连接 / 发起 OAuth」，门店私有技能支持指定归属员工及「设为常用招式」置顶至 Tab 1（上限 1–2 席）；Tab 4「权限与费用」展示该员工下的渐进授权自动信任项并支持一键收回。
- 已确认决策 4（管理端同步纳入）：apps/web-admin 同步补齐技能编辑（sampleOutput 交付物标题与示例正文、starterPrompt 试用指令）与数字员工版本工作台（featuredSkillCodes 精选招式、connectorPolicy 三态 NONE/ALL/ALLOWLIST 与白名单、kbPolicy 三态 NONE/ALL/SCOPED 与推荐官方库/分类、档案开始前说明摘要），并完成 11 位官方员工 Seed 的工具/技能/协作/示例差异化。
- 已确认决策 5（单 Feature 端到端交付）：按单个 standard Feature 一次性打通 DB 迁移、四元能力模型与 3 项 P0 运行时缺陷修复、管理端配置面、商家端团队页与 4 Tab 固定视口职业档案居中弹窗。
- 待修 P0 存量运行时缺陷：① skill_load 动态挂载连接器绕过员工连接器权限上界（packages/agent-runtime/src/core/step-loop-tools.ts）；② selectedSkillCodes 误收窄 boundSkillCodes=null 且 loadSkillContent 未校验白名单（engine-prepare.ts / db-skill-catalog.ts）；③ 总管家 delegate_to_agent 未透传 selectedSkillCodes/selectedConnectorIds 且 pg-delegation-handoff.adapter.ts 的 intersectTools 误杀专项员工自身工具能力。

## 开放问题

- 11 位官方数字员工的差异化默认配置清单（各自职责分类、Top 3–4 精选招式与 sampleOutput/starterPrompt、connectorPolicy 上界、kbPolicy 推荐分类、delegate/handoff 协作搭档与 HITL 人话说明）需在 PRD 中逐一拍板。
- 商家端 Tab 2 原位调整员工知识库绑定与 Tab 4 收回渐进授权对应的精确 RBAC 权限码（对齐 ROLE_PERMISSIONS）及单店/多店作用域规则需在 PRD 中明确。
- 当门店私有技能被置顶为「常用招式」后若被禁用/删除、或所绑门店知识库被归档/删除时的降级回退策略需在 PRD 中约定。
