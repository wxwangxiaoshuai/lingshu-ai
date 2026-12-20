# 素材索引 — 935

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [原始需求与决策](./REQUIREMENTS.md) | Markdown | 建包清单 | 讨论依据与验收基线 | 2026-12-20 | — |

## 关键发现

- packages/shared/src/agent-durable.ts 已预定义 HandsWsMessagePayloads（hands.dispatch / ack / result / query / cancel）与 WsMessage 静态工厂
- packages/agent-runtime 已预留 DesktopHandsGatewayPort 与 createDesktopHandsAdapter，本 Feature 补齐云端 WSS 网关与跨实例路由即可无缝合龙 Brain-Hands
- apps/web-merchant/src/pages/SettingsDesktopPage.tsx 已按 957 设计稿落地完整演示态页面（设备配额、配对弹窗、设备与槽位列表、门店筛选），本期可直接替换为真实 API 数据源
- apps/api/src/app.ts 中 946 主动托管已预留 desktopStatusPort（proactiveDesktopPort），本期可同步接入真实设备在线态查询
- apps/desktop-agent 目录尚未建立，需在本 Feature 新建并纳入 pnpm workspace 与 Monorepo 构建校验

## 开放问题

- 首期标杆内容平台发布 Driver 具体选择哪一个平台（如知乎、小红书或微信公众号）作为端到端真机验证样本？
- 后台定时任务的离线待领队列默认 TTL 设为 12 小时还是 24 小时，以及设备开机上线后是自动静默执行还是先在托盘轻提示确认？
- 桌面端执行的动作是否需要独立计费计量项（如按次计费或 PLATFORM_ABSORBED 0 扣分），以及套餐各档位的默认最大绑定设备数配额如何映射？
