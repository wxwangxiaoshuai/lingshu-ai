# 933: 其余内容渠道桌面端自动发布扩展（头条/小红书/搜狐号/抖音图文）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P2 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,apps/desktop-agent,apps/api,apps/agent-worker,apps/web-merchant |

## 一句话描述

承接 935 与 934，基于 DesktopActionDriver 插件规范补齐今日头条、小红书、搜狐号、抖音图文等内容渠道的桌面端拟人自动发布、草稿/发布双模式与回链追踪，供 GEO 寄生分发与追爆矩阵共用

## 背景

934 首期聚焦知乎、百家号与微信公众号三个核心高权重渠道的桌面端自动发布，其余渠道先以合规图文包一键复制+链接回填闭环。待 934 跑通后，由本 Feature 按统一 Driver 规范一次性补全其余主流内容分发渠道。

## 关键决策

- **风险分级**：**L4**（涉及一稿多态真实模型改写与最前置余额预检/积分扣减、935 桌面端核心执行协议 4 渠道扩展、行业合规与小红书/抖音反导流硬闸门、两级行业体系存量兼容及多租户脱敏图谱隔离；方案与代码评审须各派发 3 位独立评审者并执行双 UI 门禁）。
- **两级行业闭环（8 大行业全覆盖 + 二级细分赛道）**：保留 `tenants.industry` 8 大类 SSOT 零破坏兼容，新增可选 `tenants.subIndustry` 细分赛道，升级声明式 `GeoIndustryPlaybookRegistry`（100% 覆盖 8 大类并精调高价值细分赛道），统一 `/directory`、980 行业合规词库与平台信源图谱编码；**不在管理端做行业模板可视化配置后台**。
- **4 大扩展渠道与一稿多态闭环**：补齐今日头条、小红书、搜狐号、抖音图文 4 个桌面端 `DesktopActionDriver`（均支持 `PUBLISH`/`DRAFT` 双模式、`NEED_HUMAN` 接管与 24h 离线待领），接入 `@lingshu/model-runtime` 真实模型一稿多态改写（余额预检最前置）、无实拍图自动渲染 3:4 干货信息卡 PNG、小红书/抖音反导流硬拦截、单槽位日频软护栏，以及 934 探针命中我方 `publishedUrl` 自动回流标。
- **素材库节奏**：完整「商家视觉与品牌素材库」不在 933 硬塞，留待后续追爆内容工厂前置独立立项。

## 上下文索引

- [产品规格 PRD（有效需求与 AC 真源）](spec/PRD.md)
- [技术方案（L4 已评审）](design/TECH_DESIGN.md) · [图解审阅版 HTML](design/TECH_DESIGN.html)
- [代码设计附录（for review check）](design/CODE_DESIGN.md)
- [L4 业务测试计划](test/TEST_PLAN.md)
- [静态高保真原型](spec/prototype/index.html)
- [原始需求与 Stage 0 决策](context/REQUIREMENTS.md)
- [素材索引](context/_INDEX.md)

## 结项记录

按用户确认的当前交付范围结项。四个渠道的桌面驱动、审批与错峰派发、合规制卡和回链追踪已交付。934 行业口径统一为 8 个主行业和 19 个细分赛道，旧 12 项编码保留兼容映射。

- [设计评审](review/design_review.md)及[代码复评与验证边界](review/code_review.md)已记录。原 9 项阻断已关闭，48 项测试通过，含真实 PG、Redis 和 0052 临时表迁移验证。
- 真实第三方发布、付费模型调用、浏览器上传与读屏尚未验收。API 全量测试类型检查仍有其他模块错误。首次图谱测试对本地共享数据的潜在影响见复评报告。
