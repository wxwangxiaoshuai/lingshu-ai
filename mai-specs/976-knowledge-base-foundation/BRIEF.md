# 976: 企业级知识库底座与多租户混合检索（@lingshu/kb）

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/kb,packages/db,packages/shared,apps/api,apps/job-worker |

## 一句话描述

建设平台级业务无关知识库底座 @lingshu/kb（对应 W2-4）：复用 993 COS 直传、981 BullMQ 异步管线、978 OCR/Embedding/Rerank/Moderation 与 kb.ingest 聚合结算，一步到位支持文件/纯文本/结构化 Q&A 多源抽象、Parent-Child 父子切片、PG16 pgvector + 应用层中文分词 tsvector 混合召回、RRF 融合与 Rerank 精排，提供双端 API 与跨租户真库隔离验收（后端先行并显式登记前端待补债务）。

## 背景

紧接 977/978/979 全模态 Model Runtime 与 981 异步任务底座，灵枢后续的企微私域客服、追爆内容工厂、无官网 GEO、数字人直播弹幕与 AI 外呼均需要高可信、多租户且多门店隔离的企业级知识检索能力。结合产品规划与现有底座，确立内核自建 @lingshu/kb + 重解析器经 978 插拔开源的架构路线，先交付后端底座与检索端口，前端工作台纳入 Wave 3 统一补债闭环。

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)
