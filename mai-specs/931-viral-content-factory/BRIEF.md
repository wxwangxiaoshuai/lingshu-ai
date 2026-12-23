# 931: 一键追爆内容工厂与多平台矩阵发布闭环

| 项 | 值 |
|---|---|
| Phase | done |
| PRD | 已冻结 v1.0 · 2026-12-22 · 负责人确认全部参数及 AC-01～33 |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/billing,packages/core-domains,packages/compliance,packages/agent-runtime,packages/ui,apps/api,apps/agent-worker,apps/job-worker,apps/desktop-agent,apps/web-merchant,apps/web-admin |

## 一句话描述

建设商家端独立「追爆中心」一级工作台与总管家 sys_viral 能力包双轨闭环，支持手动投喂链接/截图与行业对标定时巡检双入口发现爆款、结构化拆解爆款基因、结合品牌知识库与 932 实拍素材库生成多平台差异化图文/口播脚本及零时间轴轻量自动合成短视频、过 980 合规闸门与 HITL 审批后派发桌面端安全矩阵发布（补齐抖音短视频与视频号 Driver），并打通桌面端互动数据回采与 944 线索 ROI 归因反哺飞轮

## 背景

944 统一线索池、935/933 桌面端执行端、934 无官网 GEO 与 946 主动托管已交付，932 AI 创意素材库已立项待建。为破除市面 AI 洗稿工具追泛热点无转化、纯 AIGC 塑料感强、只生不发易撞车、发完不知 ROI 四大断层，需建设面向中小企业的获客级一键追爆内容工厂，形成「探→拆→造→审→发→证→进」自转闭环与四道复合壁垒。

## 关键决策

- **风险分级**：L4（涉及积分计量与逾额前置预检、多租户与门店权限边界、桌面端新增抖音短视频/视频号发布与互动数据回采协议、异步轻量自动成片与定时巡检状态机、新增独立一级页面与 A2UI 卡片；方案与代码评审须各派发 3 位独立评审者并执行双 UI 门禁）。
- **内容形态与零门槛短视频成片**：聚焦图文笔记/多图轮播 + 口播分镜脚本 + **零时间轴轻量级模板自动成片**（`job-worker` FFmpeg + `977` TTS/ASR，自动覆盖①实拍图动态口播、②碎毛片一键混剪配音加字幕、③真人原片一键字幕封面包装，前端仅做分镜卡片流微调），明确排除多轨道在线非线性剪辑器。
- **双入口与双发现源**：商家端独立一级菜单「追爆中心」+ 总管家 `sys_viral` 对话流并行；手动投喂链接/截图与行业对标账号/关键词定时巡检（复用 `946` 主动托管播报）双入口同步建设。
- **全渠道与全闭环**：复用现有桌面端渠道并**首期补齐抖音短视频与视频号发布 Driver**；同步打通 `944` 线索 ROI 归因与桌面端衰减窗口（`24h / 72h / 7d` + 手动刷新）互动数据回采反哺飞轮。
- **双模巡检与套餐配额**：行业关键词热点走云端 `open_web`（零门槛开机即用），精准对标账号走桌面端低频拟人巡检；四档套餐上限分别为 `2/5/15/50` 词与号，发现列表包干不扣零碎积分，拆解/成稿/轻量成片按统一算力积分计费（最前置余额预检）。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [原始需求与决策](context/REQUIREMENTS.md)
- [产品需求规格（PRD，有效需求源）](spec/PRD.md)
- [静态高保真原型（V4 明亮科技蓝）](spec/prototype/index.html)
- [技术设计方案（TECH_DESIGN，待评审 · L4）](design/TECH_DESIGN.md)
- [供评审代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案图解审阅版（HTML）](design/TECH_DESIGN.html)
- [方案评审记录（design_review · L4 复评通过）](review/design_review.md)
- [业务测试计划（TEST_PLAN · AC-01～33）](test/TEST_PLAN.md)
- [代码评审记录（code_review · L4 三轮三方复评通过）](review/code_review.md)
