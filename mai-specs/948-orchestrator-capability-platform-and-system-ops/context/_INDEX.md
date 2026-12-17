# 素材索引 — 948

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 先聚焦商家端 AI 经营总管家（orchestrator），管理端运维总管家留待后续。
- 采用一次性规划、可插拔演进架构：沉淀 SystemCapabilityPack 插件注册与渐进式加载框架（system_pack_load），同步支持同步 ToolPack 与异步 Hands ToolPack 两条标准通道，后续新业务模块与开放执行能力均可按契约快速装配。
- 安全红线：严格继承当前操作人 ROLE_PERMISSIONS 与多店 storeId 作用域交集，复用 ToolPlane 四级 HITL（L0~L3，资金/删权硬红线不可降级）并写入 audit_logs 标注 AI 总管家代操作。
- 总管家需具备运行时全局自省（团队花名册 INCLUDED/TEMP_HIRE_ALLOWED/DENIED、技能/连接器就绪度、用户权限与单多店上下文）以及基于 agent_thread_states 的多步任务规划白板（Planning）。
- 本 Feature 为 4 期演进规划的 Phase 1，首批验证 4 类标杆能力包：全域只读自省（sys_overview）、知识库对话治理（sys_kb）、审批中心对话办理（sys_approval）、页面深链导航（sys_nav）。

## 开放问题

- 【重点待讨论】知识库内置工具（sys_kb）的具体能力边界、操作粒度（入库/Q&A/切片微调/挂载行业库/检索诊断）与对话流交互形态，需在进入 PRD/技术设计前与用户继续深入讨论确认。
- 多步任务规划白板在商家端工作台步骤轨中的展示形态（折叠/展开、失败单步重试交互）需在 PRD 阶段对照设计稿真源确认。
