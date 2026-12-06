# 983: 商品目录、计价引擎与订阅中心双端前端工作台

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/ui,apps/web-merchant,apps/web-admin,apps/api（仅轻量只读查询扩展） |

## 一句话描述

基于 982 商业模式 v2 底座（“雇佣 AI 增长小队”极简订阅 + 真人/门店/桌面/自媒体全免费 + 统一能量点弹性消耗 + 独立通讯余额边界），承接 985/984/982 双端前端闭环：商家端交付去 ERP 化的 AI 增长小队订阅与权益总览、¥9.9 面试体验礼包、默认月付且带年付 8 折醒目引导的选购/升级/续费/加油包（含 `LITE` 首月特惠 ¥99、`PRO/ENTERPRISE` 85 折或定制折扣、降级无损提示、`ENTERPRISE` 联系专属顾问弹窗及 991 积分桶 50% 结转标识），直连 992 通用收银台；管理端交付 `/billing` 三类 SKU 可视化管理（含大客户内部默认指导价与首月特惠配置）、7 条双轨计量计价规则与改价前毛利试算及 4 类守护任务补偿，以及 `/tenants` 租户订阅与大客户定制覆写人工开通、`/orders` 商业订单退款向导。

## 背景

985（商品目录、计价引擎与用量计量中心）、984（订阅生命周期、商业履约与权益中心）及 982（商业模式 v2 底座重构与业务扩展点位预留）均已完成验收并合入主干：全仓已完成 `TRIAL / LITE / PRO / ENTERPRISE` 四档重构、彻底移除月付 Add-on、落地首月转正特惠 ¥99 防套利、加油包 85 折、月赠能量点 50% 单周期结转、大客户 `CONTACT_SALES` 脱敏与人工定制覆写及 7 条计量规则。需统一承接双端前端对接，复用 992 通用收银台与 `@lingshu/ui` 组件体系，严格遵循 `lingshu-ui-ux` v4 与公用设计稿真源 `docs/design/lingshu-design-v4.html`，打通“平台商品与计价配置 → 商家自助雇佣 AI 小队与算力续充 → 运营大客定制开通/延期/商业退款”全链路闭环。

## 关键决策

- **单 Feature 合一交付与零新增一级菜单**：合并承接 985/984/982 双端全部前端工作台，复用现有导航结构。
- **商家端去 ERP 化「AI 增长小队」订阅卡 + 991 结转桶增强**：`/settings/billing` 顶部以有温度、专业克制的视觉层次呈现当前在编 AI 员工清单（`LITE` 附按次临时雇佣轻提示）、4 项核心权益指标（月赠能量点与 50% 结转、免费素材空间、云端并发、加油包折扣）及底部“门店/成员/桌面/社媒全免费”安心提示，不再绘制门店/成员配额进度条；下方 991 算力积分桶明细顺带增加「上期结转 · 优先消耗」与“未用自动结转 50%”视觉标识。
- **默认月付 + 年付醒目引导 + 零 Add-on 极简购买流**：定价选购抽屉默认选中按月付费（首屏放大 `LITE` 首月转正特惠 ¥99），在年付选项上以醒目徽标引导「8 折 · 赠 1 月」；彻底移除 Add-on 增购与合单勾选，降级强调“零数据与团队影响”的无损体验；`ENTERPRISE` 点击「联系专属顾问」弹出精简顾问联系卡片（二维码/电话 + 一键复制企业信息）。
- **管理端 `/billing` 三类 SKU + 7 计量规则 + 4 守护任务**：激活 `/billing` 双 Tab 工作台，支持 `PLAN / TRIAL_PACK / CREDIT_PACK`（含 `purchaseChannel`、内部默认指导价、首月特惠与 v2 权益配置）、双轨计价与改价前毛利试算，以及 `monthly_grant` / `credit_carryover` / `downgrade_switch` / `lifecycle_expiry` 四项受控周期任务。
- **管理端 `/tenants` 定制覆写开通 + `/orders` 商业退款**：`/tenants`「订阅与权益」Tab 的人工开通默认极简，底部折叠「自定义合同价与权益覆写」（选 `PLAN_ENTERPRISE` 时自动展开）；`/orders` 商业单主支付流水走 984 退款向导（已移除旧 Add-on 超限门禁，双付 `DUPLICATE_PAID` 流水仍走 994 退还）。
- **极轻量后端只读扩展边界**：① `CurrentSubscriptionView`（商家端 `/subscriptions/current` 与管理端 `/subscriptions/:tenantId` 共用）从已查询的订阅与快照中直接透出 `enabledAgents`、`monthlyGrantPoints`、`hasEverSubscribedFormal`，管理端额外透出 `isCustomOverride` 与 `currentPeriodPaidMicros`（合同实收金额）；② `GET /api/v1/admin/subscriptions/:tenantId` 追加 `creditSchedules` 与 `refundRecords` 只读明细数组；③ `GET /api/v1/admin/catalog/skus` 与 `GET /api/v1/admin/pricing/meters` 追加可选 `keyword` 模糊搜索参数（全量零写逻辑/状态机改动）。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，当前有效需求与 AC 维护源）](spec/PRD.md)
- [双端高保真静态 HTML 原型](spec/prototype/index.html)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)（[HTML 图解审阅版](design/TECH_DESIGN.html)）
