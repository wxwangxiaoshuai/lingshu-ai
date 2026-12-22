# 932: 商家端 AI 创意素材库与多模态资产中枢

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/billing,packages/core-domains,packages/model-runtime,packages/compliance,packages/agent-runtime,packages/ui,apps/api,apps/agent-worker,apps/job-worker,apps/web-merchant,apps/web-admin |

## 一句话描述

建设面向追爆、GEO 与私域复用的商家端独立素材库（/assets）及总管家 sys_assets 能力包，支持图片/短视频/音频三源入库、积分制 AI 多模态语义理解与前置合规体检、四档套餐容量配额防穿仓，并暴露供追爆内容工厂调用的标准检索、冷却与效果回流端口

## 背景

934 无官网 GEO 三明治与 935 桌面端执行端已结项，下一趴将进入追爆内容工厂与多平台矩阵发布。为解决纯 AIGC 内容塑料感强转化差、对话生图用完即弃、多平台矩阵发布撞车限流及合规后置返工等核心痛点，需先行建设 AI 原生商家端素材库，形成「收→懂→用→证」自转闭环与数据/资产壁垒。

## 关键决策

- **风险分级**：L4（涉及 978 聚合算分扣费、四档套餐存储硬配额并发防穿仓、多租户媒体隔离与权限边界、异步多模态解析与合规体检状态机、新增独立一级页面与 A2UI 卡片；方案与代码评审须各派发 3 位独立评审者并执行双 UI 门禁）。
- **四档存储配额**：沿用 `PLAN_CATALOG[*].freeStorageGb` 真源（`TRIAL` 2 GB / `LITE` 20 GB / `PRO` 100 GB / `ENTERPRISE` 500 GB，企业版支持单租户定制覆写），首期采用硬上限并发防穿仓拦截。
- **AI 理解计费**：采用 978 复合业务聚合结算（`settleAggregatedCommit`），按真实多模态模型调用消耗单笔多退少补，最前置只读余额预检且余额不足时自动降级为 0 积分纯存不阻断上传，失败零净扣。
- **品牌视觉锚点**：首期内置 7 类固定槽位（品牌 Logo / 门店门头与环境 / 主推产品与服务 / 创始人 IP 形象 / 客户案例与效果对比 / 资质与口碑背书 / 品牌视觉参考）。
- **短视频理解粒度**：首期采用整段视频级理解（封面与关键帧抽取 + 视觉打标 + 音轨 ASR 口播全文转写），暂不做镜头时间轴硬切片。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [原始需求与决策](context/REQUIREMENTS.md)
- [产品需求规格（PRD，有效需求源）](spec/PRD.md)
- [静态高保真原型（V4 明亮科技蓝）](spec/prototype/index.html)

- [技术方案](design/TECH_DESIGN.md) · [HTML 审阅版](design/TECH_DESIGN.html)
- [L4 三方独立方案评审（复评通过）](review/design_review.md)
- [L4 五轮独立代码评审（建议合并）](review/code_review.md)
