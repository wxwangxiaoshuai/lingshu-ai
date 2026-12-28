# 912: 私域中心、企微侧边栏与工作台卡片 UX 全面重构

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/core-domains,apps/api,packages/ui,apps/web-merchant |

## 一句话描述

零新建物理表、适度后端增强，全面重构商家端 /scrm 私域中心、340px 企微聊天侧边栏 H5 及总管家工作台 8 张私域 A2UI 卡片的交互体验与信息架构

## 背景

私域中心历经 930/928/927 三期迭代叠加，存在信息架构割裂、同步入口重复、活码类型显示错位、唤醒与朋友圈盲发无图预览且批准不自动保存、侧边栏缺发实拍图与灵活跟进预约、工作台卡片文案枚举穿帮等问题，需从用户体验设计师视角整体重构以达到开箱即用、顺手丝滑的经营闭环。

## 关键决策

- 零新建物理表、零破坏既有写契约，辅以适度后端增强（同主体留空凭据合并、在线重测路由 `POST /scrm/connection/reprobe`、唤醒/朋友圈实拍图缩略图批量解析）。
- PC 商家端 `/scrm` 重构为「未接入 3 步迎新画布 + 顶部可联动 4 格 KPI + 唯一动态行动指引条 + 5 个纯净 Tab（实时接待 / 获客活码 / 客户群 / 养熟与复盘 / 企微配置）」。
- 340px 企微侧边栏单聊补齐门店实拍图发送、灵活预约时间与流失原因、历史跟进轨迹；群聊改用面板内二级视图替代居中 Modal 并一键沉淀好问答。
- 总管家工作台 8 张私域 A2UI 卡片统一收口文案、翻译枚举、补齐实拍图缩略图与客户原声。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格 PRD（有效需求来源，AC-01～AC-10）](spec/PRD.md)
- [静态高保真原型](spec/prototype/index.html)
- [技术设计方案 TECH_DESIGN](design/TECH_DESIGN.md)
- [架构方案评审记录](review/design_review.md)
- [测试与验收计划](test/TEST_PLAN.md)
- [代码评审与验收记录](review/code_review.md)
