# 930: 企微官方接入、活码归因与微信客服 7×24 AI 自动承接

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/billing,packages/core-domains,packages/compliance,packages/agent-runtime,packages/ui,apps/api,apps/agent-worker,apps/job-worker,apps/web-merchant,apps/web-admin |

## 一句话描述

建设商家端独立一级「私域中心」（/scrm）与总管家 sys_wecom 能力包，交付企微官方连接器、渠道活码/微信客服强归因入池 944、微信客服 7×24 带上下文自动多轮聊天、新好友 0 积分变量模板欢迎语、无感 CRM 意向与企微原生标签回写、三层防线转人工（同步企微会话转接 + 原生应用消息推送至手机）及四档套餐配额与 -50 点私域应急透支闭环。

## 背景

GEO（934）、追爆内容工厂（931）、素材库（932）与统一线索池（944）已全面交付，需合拢「公域获客 → 私域自动承接 → 线索沉淀转化」商业闭环。针对中小企业用不转重型 SCRM 及企微官方不开放好友 1v1 静默代发的真实边界，采用「微信客服 7×24 全自动深聊初筛 + 企微活码/记忆欢迎语合规沉淀 + 企微原生应用消息手机接管」双轨官方方案，将原规划拆分为 Feature A/B/C 与独立压测加固任务分期交付，本 Feature 为首期核心闭环。

## 关键决策

- **风险分级**：L4（涉及四档套餐配额与 `-50` 点应急透支计费边界、免登录企微官方回调验签与多租户路由隔离、跨 944/946/980/976/932 联动及独立一级页面 `/scrm`）；方案评审与代码评审须各派发 3 位独立评审者并执行双 UI 门禁。
- **Stage 0 与 PRD 复审拍板（2026-12-23）**：
  1. `/scrm` 采用「实时托管 / 活码与入口 / 接入与规则」三 Tab 轻工作台（零 `Drawer`，新建/编辑/接入统一居中 `Modal`）；
  2. 首期 `prod` 聚焦「企业自建应用」打通真机闭环（含分项权限与互斥探测），同时预留「代开发扫码授权」架构/UI 扩展口与 `mock`；
  3. 转人工必须同步调用企微 `kf/service_state/trans`（`2/3 ↔ 1`），默认静音 2 小时（收到 `origin=5` 员工原生回复自动顺延 2 小时），到期前 15 分钟发 1 次企微应用消息提醒，支持随时一键交回 AI 托管；
  4. 微信客服 3 秒连发防抖合并；图片直走 956、`.amr` 语音经项目内置 `ffmpeg` 转码走 956（失败或非支持类型回复 `COPY-06` 降级）；
  5. 新好友欢迎语首期收敛为 0 积分变量模板（AI 动态记忆欢迎语延后 Feature B）；首期保留企微原生 `mark_tag` 同步并在 Tab 3 提供 AI 智能打标。企业限定标签组，AI 在授权范围内匹配多个已有标签，固定规则作为可选补充（AC-09）。欢迎语按活码预览与维护福利，转人工支持无副作用关键词试测（PRD v1.4，AC-10）。
- **有效需求来源**：[产品规格 PRD](spec/PRD.md)（v1.2 已通过二轮独立复评，P0/P1 清零）。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [原始需求与决策](context/REQUIREMENTS.md)
- [产品规格 PRD](spec/PRD.md)
- [静态高保真原型](spec/prototype/index.html)
- [技术方案 TECH_DESIGN](design/TECH_DESIGN.md)
- [供评审代码设计附录 CODE_DESIGN](design/CODE_DESIGN.md)
- [技术方案 HTML 审阅版](design/TECH_DESIGN.html)
