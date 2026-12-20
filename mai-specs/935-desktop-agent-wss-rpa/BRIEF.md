# 935: 桌面端 WSS 信令网关与 Electron 指纹浏览器执行端

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/api,apps/desktop-agent,apps/agent-worker,apps/web-merchant,packages/shared,packages/db,packages/agent-runtime,packages/ui |

## 一句话描述

交付跨实例加密 WSS 信令网关、Electron 指纹浏览器执行端与轻量 open_desktop 能力包，为 GEO 端侧探针与多平台矩阵发布提供统一本地执行底座

## 背景

国内主流获客与 AI 搜索平台缺少面向中小商家的官方发布/查询 API 且对云端机房 IP 强风控，亟需在商家本地电脑通过独立指纹槽位、持久化登录态与 Brain-Hands 强事务 WSS 网关打通获客执行最后一公里

## 关键决策

- **风险分级**：**L4**（设备签名凭证鉴权、跨实例 WSS 网关、多租户隔离与 Brain–Hands 核心执行协议；方案与代码评审须各派发 3 位独立评审者，同步执行双 UI 门禁）。
- **底座与 Driver 范围**：交付跨实例 WSS 网关 + Electron 指纹浏览器底座 + `DesktopActionDriver` 插件规范 + 2 个标杆 Driver（通用网页探测 `web.probe` + **知乎**图文 `zhihu.article` `DRAFT`/`PUBLISH` 双模式）。
- **槽位资产化**：槽位元信息纳入门店归属（`storeId`，单店自动折叠）与用途标签（`GENERAL` / `CONTENT_PUBLISH` / `GEO_PROBE`），凭据严格零上云。
- **离线待领队列**：同步工作台任务离线直接原位拦截；已确认/已审批后台任务进入 **24 小时**有界待领队列，电脑上线按幂等键自动静默执行并播报结果，超期作废。
- **计费与配额梯度**：桌面端动作走 `PLATFORM_ABSORBED`（0 扣分）；套餐设备/槽位软上限调整为 `TRIAL` 1/3、`LITE` 3/15、`PRO` 15/60、`ENTERPRISE` 50/300（支持定制覆写）。
- **有效需求来源**：[PRD：桌面端 WSS 信令网关与 Electron 指纹浏览器执行端](spec/PRD.md)（已同步整合 `context/REQUIREMENTS.md` 全部基线）。

## 上下文索引

- [PRD 产品规格](spec/PRD.md)
- [交互高保真原型](spec/prototype/index.html)
- [技术方案](design/TECH_DESIGN.md)（[HTML 审阅版](design/TECH_DESIGN.html) | [代码设计附录](design/CODE_DESIGN.md)）
- [素材索引](context/_INDEX.md)
- [原始需求与决策](context/REQUIREMENTS.md)
