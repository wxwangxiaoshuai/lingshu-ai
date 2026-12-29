# 905: AI 法务官深度重构与中小企业法务合规工作台

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/billing,packages/compliance,packages/capability-hub,packages/core-domains,packages/agent-runtime,apps/api,apps/agent-worker,packages/ui,apps/web-merchant,apps/web-admin |

## 一句话描述

建设平台内置付费连接器（`SYSTEM_INTERNAL`）统一底座并首批接入北大法宝 MCP 与企查查 MCP，全面重塑 AI 法务官（`legal`）实战能力，并上线商家端一级菜单「法务合规」（`/legal`）首期工作台（合同审查与防篡改比对、签约主体风控背调、营销合规深审留痕与 980 词库反哺、企业词库与红线）。

## 背景

中国中小企业（1–100 人）请不起专职法务，在广告营销行政处罚、商业/租赁/用工合同盲签与阴阳篡改、空壳/老赖合作方踩坑、劳资辞退仲裁、12315/职业打假客诉及 B2B 尾款催收上存在高频刚需。需将 AI 法务官与畅营家既有获客/私域/合规闸门系统深度咬合，以「北大法宝（权威法规/判例/行政处罚）× 企查查（签约主体工商与司法风险）× 经营业务闭环」构建竞品难以复制的护城河。

## 关键决策

- **分期策略**：本 Feature（905）聚焦一期核心闭环（平台内置付费连接器底座 + 北大法宝/企查查 MCP + AI 法务官 8 大实战能力 + `/legal` 首期 3 Tab 工作台）；合同台账与 946/908 到期主动预警、15 套高频模板问答起草、企业法务底线记忆与 927 企微侧边栏客诉直通拆分至二期 [903](../903-legal-ledger-templates-and-proactive-alerts/BRIEF.md)。
- **平台内置付费连接器架构**：复用 `PLATFORM` + `PLATFORM_SHARED` 连接器资产管理，新增 `visibility: SYSTEM_INTERNAL`（商家连接器列表隐藏，管理端统一管密钥/定价/熔断/审计）与统一内部调用通道 `PlatformConnectorInvoker`，由业务域封装 24h Redis 缓存、聚合计费、法源引用标准化与上游故障降级。
- **商家端入口与权限**：新增一级菜单「法务合规」（`/legal`，3 Tab：合同审查与比对 / 营销合规留痕 / 词库与红线，旧 `/settings/compliance` 兼容跳转）；打通「合同档案 → 3 秒快扫 → 纸面外防坑与 Redline 协同改稿 → 留痕/净稿双版 Word 与签前 3 步自查 → 终版一键防篡改验货」全闭环；权限按老板/店长/运营精细隔离（运营开放词库只读与试跑，店长限本门店且可删本人发起记录），全链路强制非执业律师免责标注。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)（有效需求与 AC 唯一维护源）
- [静态高保真交互原型](spec/prototype/index.html)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)（标准版草案，含 V4 专业 UI/UX 架构设计）
- [供评审代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案审阅版 HTML](design/TECH_DESIGN.html)
- [设计评审结论（design_review）](review/design_review.md)
- [业务测试计划（TEST_PLAN）](test/TEST_PLAN.md)
- 后续二期：[903: 法务合同台账主动预警、高频模板引导起草与企微客诉直通](../903-legal-ledger-templates-and-proactive-alerts/BRIEF.md)
