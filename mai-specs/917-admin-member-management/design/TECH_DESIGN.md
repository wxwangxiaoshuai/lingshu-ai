# 管理端成员管理 技术方案

> Feature：917 | 有效需求来源：[PRD](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`2a0addd` | 状态：已确认

## 需求依据与验收

实现 [PRD](../spec/PRD.md) FR-01～FR-07 与 AC-01～AC-06。不新建表，复用 `users`、管理端会话与审计。

## 1. 方案概述

### 1.1 设计目标和设计原则

平台运营只维护 `tn_platform` 下的 `platform_admin`。权限沿用 `admin.tenants.manage`。列表脱敏，写操作确认后生效。停用最后一名正常管理员必须失败。

### 1.2 整体架构

- `@lingshu/shared`：列表/创建契约与状态文案。
- `@lingshu/db`：`platformAdminRepository` 的 `*Platform` 方法，事务参数为 `PlatformTx`。
- `apps/api`：`/api/v1/admin/members*`，创建/重置返回一次性密码。
- `apps/web-admin`：`/system/members` 列表与居中弹窗；强制下线复用既有 kick 接口。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| 不新建成员表 | 平台管理员已在 `users` | 查询必须同时过滤租户与角色 | 已确认 | §2.1 |
| 停用锁全部正常管理员 | 避免两人并发停用后平台无人可登录 | 管理员数量很少，锁范围可接受 | 已确认 | §2.1.2 |
| 强制下线复用 kick | 已有权限、审计与会话撤销 | 成员页不单独再写一套下线接口 | 已确认 | §2.2 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

继续使用 `users`：`tenant_id=tn_platform`、`role=platform_admin`、`status` 为 `ACTIVE`/`DISABLED`。`uq_users_mobile` 保证手机号全局唯一。

#### 2.1.2 数据流设计

停用：禁止自停用 → 事务内按 `id` 顺序 `FOR UPDATE` 锁住全部正常平台管理员 → 目标不存在则 404 → 已停用则直接返回 → 正常人数 ≤ 1 则冲突 → 更新为停用并写审计 → 撤销管理端会话。

创建/重置：生成可读初始密码并哈希入库；明文只出现在当次响应。

### 2.2 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/admin/members` | 分页列表 |
| POST | `/api/v1/admin/members` | 创建并返回初始密码 |
| POST | `/api/v1/admin/members/:userId/disable` | 停用 |
| POST | `/api/v1/admin/members/:userId/enable` | 启用 |
| POST | `/api/v1/admin/members/:userId/reset-password` | 重置密码 |
| POST | `/api/v1/admin/auth/users/:userId/kick` | 强制下线，复用既有接口 |

## 3. 任务分解

1. 契约、仓储、服务、路由与审计文案。
2. 管理端页面、菜单改名与删除三个占位入口。
3. 真机集成测试、页面测试、门禁与浏览器走查。
