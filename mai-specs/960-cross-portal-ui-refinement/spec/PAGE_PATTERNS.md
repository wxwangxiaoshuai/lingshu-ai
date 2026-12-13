# 双端页面设计地图（原型已冻结）

2026-12-13 · **已冻结（v1.0）**。总入口：[双端设计系统总控台](prototype/design-system.html) · 正式需求规格：[PRD.md](PRD.md)。

按用户当下的任务选择六类布局，保留现有路由、页签、权限与后端业务契约。本轮确认的三项冻结边界：
1. 商家端侧栏按 [merchant-shell.js](prototype/merchant-shell.js) 将「经营驾驶舱、内容增长、全域获客、私域客户」4 个未上线入口收敛进「即将上线」弹出菜单；
2. 管理端 8 个已上线运营页完成深化并收口至 [管理端运营画廊（28 场景）](prototype/admin-ops-gallery.html)；
3. 商家端「设置 · 桌面执行端」保留 [desktop.html](prototype/desktop.html) 作为概念稿归档，本轮复刻暂不实现业务页，继续展示统一「即将上线」空态。

## 六类布局

| 类型 | 用户要做的判断 | 首屏与交互 | 窄屏 |
| --- | --- | --- | --- |
| 任务画布 | 从哪开始，谁在做，下一步是什么 | 首访突出输入区，对话中以消息、执行步骤和当前待确认项为主。协作只展示已有事件 | 正文优先，保留会话入口和输入区 |
| 能力目录 | 选谁、选什么工具 | 角色用机甲和职责，工具用紧凑图标、产物或用途、条件与动作。筛选靠近结果 | 卡片按可用宽度换列，动作不依赖悬停 |
| 状态清单 | 哪项有问题，轮到谁处理 | 同列对齐对象、时间、状态和动作。重点只给异常，破坏性操作降权并保留确认，宽表右侧操作列固定可见 | 对象与状态在首行，次要信息下排，保留关键列 |
| 指标概览 | 变化在哪里，如何追溯 | 先范围和时间，再看关键值、趋势和明细。金额、积分分列标单位，零调用不显示虚假 100% | 按阅读顺序堆叠，趋势图保留单位 |
| 表单与流程 | 要填什么，提交影响谁 | 先范围和影响，再分组字段，错误贴近字段，保留已有提交点 | 单列，键盘不遮挡操作 |
| 对照工作区 | 如何验证结果，依据在哪里 | 输入与结果、原文与改写、审批对象与证据形成对应关系 | 先输入后结果，保留原文和定位信息 |

## 商家端逐页冻结清单

| 模块 | 状态 | 原型与设计说明 |
| --- | --- | --- |
| 壳层与通用状态 | 已冻结 | [merchant-shell.js](prototype/merchant-shell.js) · [feedback.js（20 场景含即将上线/独立收银台/OAuth 回调）](prototype/feedback.js) |
| 身份入口 | 已冻结 | [auth.html](prototype/auth.html) · [12 个场景](prototype/auth-gallery.html)（登录、注册、找回密码、邀请加入） |
| AI 经营总管家 | 已冻结 | [workbench.html](prototype/workbench.html) · [WORKBENCH_UI.md](WORKBENCH_UI.md)（含 11 类 A2UI 块与跨 Agent 原生对话复用规范） |
| 数字员工 · 技能库 · 连接器 | 已冻结 | [digital-team.html](prototype/digital-team.html) · [DIGITAL_TEAM_UI.md](DIGITAL_TEAM_UI.md)（含连接器授权详情与 OAuth 回调态） |
| 知识库 | 已冻结 | [knowledge.html](prototype/knowledge.html) · [14 个场景](prototype/knowledge-gallery.html) · [KNOWLEDGE_UI.md](KNOWLEDGE_UI.md) |
| 审批中心 | 已冻结 | [approvals.html](prototype/approvals.html) · [14 个场景](prototype/approvals-gallery.html) |
| 直播与外呼 | 已冻结 | [reach.html](prototype/reach.html)（KYB 实名门禁入口与按需认证弹窗） |
| 设置 · 门店与团队 | 已冻结 | [organization.html](prototype/organization.html) · [18 个场景](prototype/organization-gallery.html) |
| 设置 · 企业认证 | 已冻结 | [verification.html](prototype/verification.html) · [21 个场景](prototype/verification-gallery.html) |
| 设置 · 订阅与账本 | 已冻结 | [billing.html](prototype/billing.html) · [23 个场景](prototype/billing-gallery.html) |
| 设置 · 订单与账单 / 独立收银台 | 已冻结 | [orders.html](prototype/orders.html) · [17 个场景](prototype/orders-gallery.html) · [独立页收银台](prototype/organization.html?feedback=cashierPage) |
| 设置 · 合规与词库 | 已冻结 | [compliance.html](prototype/compliance.html) · [17 个场景](prototype/compliance-gallery.html) |
| 设置 · 桌面执行端 | 概念稿归档 | [desktop.html](prototype/desktop.html) · [9 个场景](prototype/desktop-gallery.html)（本轮复刻保持统一即将上线空态） |
| 未上线 4 模块（驾驶舱/内容/获客/私域） | 已冻结（空态） | 侧栏收敛至「即将上线」菜单，页面统一复用 [ComingSoonState](prototype/organization.html?feedback=comingSoon) |

## 管理端逐页冻结清单

| 模块 | 状态 | 原型与设计说明 |
| --- | --- | --- |
| 管理员登录与壳层 | 已冻结 | [admin-login.html（5 态）](prototype/admin-login.html) · [admin.html](prototype/admin.html)（Ctrl+K 全局搜索、账号菜单、未上线模块统一即将上线空态） |
| 系统概览 | 已冻结 | [admin.html](prototype/admin.html) · [7 个场景](prototype/admin-gallery.html)（当前接口与完整示意分开，未接入指标用横线） |
| 模型网关 | 已冻结 | [gateway.html](prototype/gateway.html) · [74 个场景](prototype/gateway-gallery.html)（运行大盘、统一厂商与模型、路由策略、全模态试跑、调用明细、异步任务） |
| 租户管理 | 已冻结 | [admin.html#tenants](prototype/admin.html#tenants) · 详情含算力积分双账本占比条与全局手动账务校准 |
| 企业认证 | 已冻结 | [admin.html#kyb](prototype/admin.html#kyb) · 详情页 [kyb/0/0](prototype/admin.html#kyb/0/0) 证照原件与申报资料左右对照 |
| 订阅与计费 | 已冻结 | [admin.html#billing](prototype/admin.html#billing) · 商品 SKU、计价规则（含倍率/峰谷时段）、结构化版本 Diff 与周期守护任务 |
| 订单与退款 | 已冻结 | [admin.html#orders](prototype/admin.html#orders) · 异常快捷视图、按支付流水精准退款与未支付改价 |
| 知识库 | 已冻结 | [admin.html#kb](prototype/admin.html#kb) · 平台官方行业库与跨租户脱敏运维/重建索引 |
| 插件与连接器 | 已冻结 | [admin.html#connectors](prototype/admin.html#connectors) · 官方连接器、平台技能与 720px 结构化表单沙箱试跑 |
| 任务与队列 | 已冻结 | [admin.html#jobs](prototype/admin.html#jobs) · 队列观测暂停、定时守护任务与死信队列批量重放 |
| 合规与风控 | 已冻结 | [admin.html#compliance](prototype/admin.html#compliance) · 三层词库 Master-Detail 双栏、白名单巡检与改写进化原文对照审批 |
| 管理端运营总览与未上线 10 模块 | 已冻结 | [admin-ops-gallery.html（28 场景）](prototype/admin-ops-gallery.html) · 含空态/加载/失败/只读与统一管理端即将上线空态 |
