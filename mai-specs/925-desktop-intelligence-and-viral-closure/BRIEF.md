# 925: 桌面执行端智能调度底座与公域内容情报回采闭环

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/desktop-agent,apps/agent-worker,apps/api,packages/shared,packages/core-domains,packages/ui,apps/web-merchant |

## 一句话描述

压实桌面执行端实时在线感知、按平台自动选槽与网络 JSON 抗脆采集底座，消除联网搜索 mock 假数据误导，盘活豆包/DeepSeek/元宝 GEO 即兴实测，全量打通抖音/小红书/视频号/知乎站内搜爆款、单条深挖、对标巡检与真实效果回采，形成总管家对话流直连 931 追爆与 946 定时雷达的完整闭环。

## 背景

当前桌面执行端已建成 WSS 与 17 个 Driver 底座，但总管家 open_desktop 仅暴露 web.probe 与 zhihu.article，desktop_list_slots 缺失 Redis 实时在线态，viral.benchmark_sweep 与 viral.metrics_collect 仍为空壳且参数错位，open_web 开发缺省返回假数据误导用户。商家在对话中让总管家搜抖音爆款并追爆时无法调度本机账号，导致 931 追爆与 934 GEO 前端入口悬空。

## 关键决策

- **平台采集稳态边界**：抖音、小红书、知乎支持站内搜爆款、单条深挖、对标账号低频巡检与已发作品效果回采；微信视频号务实聚焦创作者后台自家已发作品的真实互动数据回采。
- **未绑端/离线平滑降级**：实时搜爆款在无在线桌面端时自动降级至真实 `open_web` 公开检索（彻底移除开发缺省 mock 假数据），并在底部附带克制的绑定桌面端引导条；后台定时巡检与回采保持 24h 离线待领队列。
- **0 额外工具费策略**：所有桌面端只读采集能力 0 额外工具费，仅按正常对话与 LLM 拆解/生成消耗积分。
- **入口分工（方案 A）**：以总管家对话工作台（`/workbench`）为爆款探索与即兴 AI 搜店实测主战场；`/viral` 追爆中心不重造第二套独立异步搜索表单，仅在顶栏新增「让总管家搜全网爆款」轻入口直达 `/workbench` 预填引导语；未指定平台时默认按「抖音 > 小红书 > 知乎」优先单平台快出（Top 8~10 条），并无缝衔接 931 追爆与 946 定时雷达。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求来源）](spec/PRD.md)
- [静态高保真交互原型](spec/prototype/index.html)
- [技术设计方案（TECH_DESIGN）](design/TECH_DESIGN.md)
- [供评审代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案 HTML 审阅版](design/TECH_DESIGN.html)
