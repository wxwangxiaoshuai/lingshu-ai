# 素材索引 — 918

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|
| [lingshu-admin-audit-requirements.md](./lingshu-admin-audit-requirements.md) | md | 2026-12-27 产品讨论确认 | 管理端审计日志可见范围、补写清单、保留与交互结论 | 2026-12-26 | — |

## 关键发现

- 管理端 /audit-logs 仍为即将上线占位，权限码 admin.audit.read 已存在，但没有查询接口。
- audit_logs 已有大量写入，仓储仅支持追加与密码通知回查。
- 架构要求登录、计价变更、解绑、L2 审批与 IP，现状不完整。
- 密码通知把 PENDING/SENT/FAILED 写入同一张审计表。

## 开放问题


