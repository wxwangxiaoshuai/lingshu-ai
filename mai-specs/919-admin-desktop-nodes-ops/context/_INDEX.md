# 素材索引 — 919

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [image-2aead85b-68ed-4175-8624-8ca9ed9ae439.png](./image-2aead85b-68ed-4175-8624-8ca9ed9ae439.png) | png | 用户提供的管理端 /desktop-nodes 占位页截图 | 管理端「桌面端与节点」当前为即将上线占位，系统概览入口仍在。 | 2026-12-26 | — |
| [REQUIREMENTS.md](./REQUIREMENTS.md) | md | 2026-12-26 讨论确认 | 运维观测台范围、权限、紧急解绑与不做项。 | 2026-12-26 | 会话确认 |

## 关键发现

- 商家端 /settings/desktop 已交付真实设备与槽位管理；管理端 /desktop-nodes 仍为 ComingSoon。
- 系统概览 onlineDesktopNodes 与待处理「桌面端离线」尚未接入真实数据。
- desktop_devices / desktop_slots / desktop_executions 与 Redis 在线心跳已存在；管理端无跨租户查询 API。
- 桌面客户端 APP_VERSION 仍为 0.1.0，935 明确不做安装包分发与 auto-updater，版本灰度本期不做。
- WSS 强踢协议已预留 UNBOUND_BY_ADMIN；商户解绑链路可复用，但管理端须走 PlatformTx 与审计。
- 2026-12-26 用户确认：现在做平台运维观测台；首期只读观测 + 概览 KPI + 紧急解绑/强踢；交互为健康大盘 + 设备表 + 居中详情弹窗。

## 开放问题

- 无。紧急解绑原因/审计、详情不展示截图与凭据，已写入 [REQUIREMENTS.md](./REQUIREMENTS.md)。
