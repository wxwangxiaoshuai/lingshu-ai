# 910: 知识库商家端体验与真实 AI 试问全面重构

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/kb,packages/ui,apps/api,apps/web-merchant |

## 一句话描述

面向中小企业心智全面重构商家端 /knowledge 知识库交互体验：四 Tab 去术语化与 URL 同步、知识库关联数字员工透出与场景模板、多文件批量上传与高级项折叠、资料有效期标签与内容搜索纠错、标准问答搜索/单条删除与 Excel 优先三步批量导入、真实 AI 试问与管家同款句内引用泡泡（取消片段列表）、官方行业库先预览后挂载、使用效果去运维指标与跳转闭环，并清理遗留死代码与裸枚举。

## 背景

商家端知识库当前停留在 RAG 工程师视角（切片/召回/阈值/JSON/P95），中小企业用户理解门槛高、操作断层多（仅单文件上传、问答缺搜索与单删、行业库盲挂、召回测试无真实 AI 回复且暴露算法分数），需要全面升级为可直接面向真实用户的顺手体验。

## 关键决策

1. 顶层结构采用方案 A：保留 4 Tab，统一去术语化为「我的知识库 / 官方行业库 / 提问测试 / 使用效果」并同步 URL 状态。
2. 补齐轻量后端能力：知识库关联数字员工批量透出、资料聚合状态筛选、切片关键词/启用状态筛选、标准问答关键词搜索与单条删除、已发布官方行业库未挂载只读预览、真实 AI 试问接口 `POST /api/v1/merchant/kb/sandbox/ask`。
3. 提问测试升级为真实 AI 试问，右侧复用管家同款句内引用泡泡（`AiMarkdown` + `SourceScope` + `InlineSource`），不平铺切片列表，点击泡泡弹窗支持原位微调（保存自动复测）与转标准问答。
4. 零新建物理表、零破坏既有契约、彻底清理遗留死代码（`KbSidebarList.tsx`）与裸英文枚举。

## 产物索引

- [产品需求规格（PRD）](spec/PRD.md)（有效需求与 AC 唯一维护源）
- [技术设计方案（TECH_DESIGN）](design/TECH_DESIGN.md)（已通过架构评审）
- [方案评审记录（DESIGN_REVIEW）](review/DESIGN_REVIEW.md)
- [业务验收测试计划（TEST_PLAN）](test/TEST_PLAN.md)
- [代码评审与双 UI 审计记录（CODE_REVIEW）](review/CODE_REVIEW.md)

## 上下文索引

- [素材索引](context/_INDEX.md)
