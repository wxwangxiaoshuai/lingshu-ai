# 953: Agent Runtime Harness 配置与数字员工能力编排闭环

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/agent-runtime,apps/agent-worker,apps/api,apps/web-admin,apps/web-merchant |

## 一句话描述

打通 Agent Runtime Harness 策略、全量内置与协同工具、外部连接器开关、分级 HITL 覆写与管理端数字员工版本配置、结构化 Diff 及草稿沙箱试跑闭环。

## 背景

当前 agent-runtime 底座已支持 9 项受天花板钳制的 Harness 策略、8 个内置与协同工具、allowExternalConnectors 与 hitlActionOverrides，但 API 校验偏松、协同工具对所有员工无条件开放、管理端数字员工表单仅暴露基础字段且缺少版本 Diff 与草稿试跑验证。需先完成平台侧能力配置与验证闭环（现有 9 项 Harness 策略 + memoryEnabled + keepRecentMessages；delegate_to_agent/handoff_to_agent 纳入 allowedTools 并支持协同目标白名单；管理端全量配置表单、版本结构化 Diff 与草稿版零扣费 Dry-Run 试跑；平台统一维护不向商家开放 Preset 覆盖；11 位官方员工精配留待能力闭环后处理），为后续 954 商家端独立对话空间奠定真源底座。

## 关键决策

- 管理端数字员工详情升级为独立页面 `/agents/:agentCode`，页头展示档案摘要与「编辑基础档案」居中模态弹窗，主体固定 3 Tab：「版本与能力编排 → 对话试跑 → 版本对比」。
- 每位员工全平台最多一个草稿，版本配置变更静默自动保存。无草稿时修改正式版自动生成新版本，已有草稿时仅继续编辑该草稿。
- `DRAFT` 草稿版本支持原地编辑（`PATCH`）与删除（`DELETE`）；`PUBLISHED` / `ARCHIVED` 版本严格不可变。
- 协同工具（`delegate_to_agent` / `handoff_to_agent`）纳入 `allowedTools` 管控，分别支持可选目标员工白名单（留空不限，内核防自调）；无存量数据兼容包袱，完成后重建数字员工。
- 模型路由策略选择器仅展示启用的对话类（`CHAT`）策略，以中文名称、描述与能力摘要为主展示。
- 草稿试跑直接按真实对话链路模拟，租户固定为 `PLATFORM_TENANT_ID`、会话归属平台，不做额外假沙箱拦截，与 960 历史回放 Fork 正交。

- 先正式发布再灰度，切换前先关闭已有灰度。退出灰度即归档，仅无草稿时可克隆，已有草稿时继续原草稿。配置修改后旧试跑会话只读，旧审批失效，新建会话重测。

## 上下文索引

- [产品规格 PRD](spec/PRD.md)（有效需求来源）
- [技术方案 TECH_DESIGN](design/TECH_DESIGN.md) · [图解审阅版 HTML](design/TECH_DESIGN.html) · [代码设计附录 CODE_DESIGN](design/CODE_DESIGN.md)
- [高保真交互原型](spec/prototype/index.html)
- [设计复审、走查路径与已确认决策](spec/PRD.md#10-设计复审与原型走查)
- [素材索引](context/_INDEX.md)
