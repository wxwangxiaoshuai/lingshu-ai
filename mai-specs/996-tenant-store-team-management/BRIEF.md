# 996: 租户治理与门店/团队管理

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | apps/api,apps/web-admin,apps/web-merchant,packages/db,packages/shared |

## 一句话描述

实现商家端团队成员管理（老板直接建号、改角色/换店、停用强踢、重置密码）、门店 CRUD 与最后活跃门店保护、entitlements_snapshot 套餐配额强校验，以及管理端租户列表/筛选/详情与冻结/解冻（强踢全租户会话并写审计日志）。

## 背景

依赖 Feature 997（认证、自助注册、短信与多租户 RLS 底座）。在鉴权与多租户隔离底座就绪后，补齐商家端日常组织与门店管理闭环以及平台管理端的租户风控治理能力。

## 关键决策

待补充。

## 上下文索引

- [素材索引](context/_INDEX.md)
