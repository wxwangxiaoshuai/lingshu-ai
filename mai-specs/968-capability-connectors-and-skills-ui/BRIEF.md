# 968: 专家·技能·连接器双端工作台与对话流原位授权 UI

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-merchant, apps/web-admin, packages/ui, packages/shared, apps/api |

## 一句话描述

承接 969 能力层底座的双端前端闭环：面向商家端交付极简「专家·技能·连接器」工作台、官方连接器一键 OAuth 授权、对话框左下角连接器快选、A2UI 对话流原位授权卡及全档位自定义连接器向导；面向管理端交付官方连接器/MCP/HTTP-to-MCP/Skill 2.0 运营台与 720px 沙箱试跑抽屉。

## 背景

969 沉淀了 @lingshu/capability-hub 能力层底座（连接器、MCP、HTTP-to-MCP、OAuth 2.1 挂起授权与 Skill 2.0 工具联动）。为让中小商家零技术门槛使用外部系统能力，需要基于「专家 · 技能 · 连接器」极简范式与 lingshu-ui-ux v4 规范，将底层复杂协议收口为可视化卡片、一键授权与对话流原位闭环，并为平台运营提供统一配置与试跑台。

## 关键决策

- **推进依赖与排期顺位**：前置等待 `972 + 971`「商家端多会话 AI 工作台与审批中心」落地后再启动 968，直接复用其真实多会话对话流、输入框扩展位与 A2UI 渲染底座挂接连接器快选器与 `connector_auth` 原位授权卡，避免先写临时 MVP 对话流再返工。
- **商家端信息架构**：复用侧栏现有 `/agents`（统一精简定名为 **「数字员工」**，与同组「审批中心」「知识库」并列），内部采用「数字员工 · 技能库 · 连接器」三 Tab 统一工作台，不新增一级侧栏菜单；自定义连接器 3 步向导采用居中 `Modal`（`size="lg"`），对话框左下角连接器快选采用「默认自动发现 + 轻 Popover 按需干预」，`connector_auth` 动作收口到白名单 `DIRECT_API`（零破坏五类动作与 U7/U8 门禁）。
- **自定义连接器与权限边界（与 969 底座 100% 对齐）**：全档位（`TRIAL`/`LITE`/`PRO`/`ENTERPRISE`）均可创建自定义连接器（不卡套餐，仅默认收敛在二级「自定义连接器向导」入口，首屏优先呈现官方连接器一键启用体验）；`USER` 私有连接器与 `USER_PERSONAL` 凭证/OAuth 面向全员（`workspace.chat`）自助管理，`TENANT` 共享连接器/凭证/启用开关限 `connector.manage`（老板/店长），租户自建 Skill 2.0 限 `agent.config.manage`（老板/店长），执行专员对团队级配置保持只读。
- **管理端落位与边界**：激活 `/connectors`（官方连接器 Native/MCP/HTTP-to-MCP 全生命周期运营、985 `meterKey` 计费绑定、紧急下线与复用 979 范式的 720px 沙箱试跑抽屉）及平台/行业 Skill 2.0（`requiredConnectors`/`requiredTools` 联动）管理；数字员工 Prompt 多版本灰度与会话回放观测归属独立管理端观测台 Feature。
- **OAuth 2.1 原位授权与降级闭环**：Web 端采用受控弹窗（`window.open`）+ 同域回调页调用 `/connectors/oauth/callback`（强校验 `ls_sid`）→ `BroadcastChannel`/`postMessage` 通知父窗口 + 2s 状态轮询兜底（兼容拦截弹窗与未来桌面端外跳浏览器）；授权完成后对话流原位刷新卡片并自动衔接 `resumeRunId` SSE 流无感续跑，覆盖 24h 过期重授权、`API_KEY` 按权限原位补齐（`complete-key`）与 402 算力不足原位充值引导。

## 上下文索引

- [产品规格 PRD](spec/PRD.md)（有效需求与 AC 维护源，Profile: standard）
- [静态高保真原型](spec/prototype/index.html)（双端交互演示，file:// 可直接打开）
- [技术设计方案](design/TECH_DESIGN.md)（[HTML 审阅版](design/TECH_DESIGN.html) · [代码设计附录](design/CODE_DESIGN.md)，状态：待评审）
- [业务测试计划与真机验收记录](test/TEST_PLAN.md)（本轮 TC-06、TC-10 通过）
- [代码评审与复评](review/code_review.md)
- [素材索引](context/_INDEX.md)
