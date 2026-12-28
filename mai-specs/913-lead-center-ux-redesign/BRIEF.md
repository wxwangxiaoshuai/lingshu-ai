# 913: 线索中心商家端体验与交互全面重构

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/core-domains,apps/api,apps/web-merchant |

## 一句话描述

以零摩擦销售跟进心流重构商家端 /crm 线索中心：主列表做减法（场景快捷视角+折叠更多筛选+时间范围联动+可点击4卡+批量指派/改状态/重派+视觉降噪与整行点击）、详情升级为居中xl左看右办双栏工作台（AI破冰置顶+意向/跟进人修改+快捷下次跟进时间+未保存防护）、录入升级为中文Excel模板下载+拖拽上传.xlsx/.csv+导入前预览校验、复盘开放多维聚合与下钻、设置支持规则编辑与全站文案口语化去研发化。

## 背景

现有线索中心（944）偏传统ERP字段堆砌：筛选栏9控件折行挤压首屏、指标卡与列表时间范围割裂、满屏彩色徽章噪声大、详情单栏竖排导致AI破冰话术藏在二级Tab且推进保存需大幅滚动、后端已支持的意向等级与跟进人修改未露出、批量导入仅支持手粘CSV文本不符合中国中小商家Excel使用习惯。本次零DDL重构全面提升日常跟进顺手度。

## 关键决策

- 零 DDL、零破坏既有写契约，前端采用居中 `xl` 左看右办双栏弹窗（严守无 Drawer 铁律）。
- 批量导入复用仓库已有 `exceljs`（`^4.4.0`），支持中文 `.xlsx` 模板下载 + 拖拽上传 `.xlsx`/`.csv` + 导入前预览标错确认。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD）](spec/PRD.md)
- [高保真静态原型](spec/prototype/index.html)
- [技术方案](design/TECH_DESIGN.md)
- [方案评审报告](review/design_review.md)
- [测试计划](test/TEST_PLAN.md)
- [代码评审报告](review/code_review.md)
