# 919 方案评审

## 结论

**通过。** 方案以最少复杂度补齐管理端运维闭环：零新表、复用 935 心跳与强踢、管理端路由隔离、详情脱敏。评审中发现的 3 项 P1 已回写方案并复核关闭。无剩余 P0/P1。

依据：PRD FR-01～07 / AC-01～07；现有 `desktop.service.ts` 商家解绑、`admin-overview.routes.ts` 空指标、`audit_logs.tenant_id` 语义。

## 已关闭发现

| ID | 级别 | 问题 | 修复 |
|---|---|---|---|
| P1-1 | P1 | 审计若写平台租户，商家维度无法追溯紧急解绑 | TECH_DESIGN §2.1.2 / T3 明确审计 `tenantId` 取设备所属商家 |
| P1-2 | P1 | 平台解绑若漏 GEO 结算，探测任务会悬挂 | 解绑提交后与商家端同一 `enqueueGeoDesktopSettled` 出口 |
| P1-3 | P1 | `revokeDeviceAndCleanup` 改签名会打断商家解绑 | T2 要求同步改 `unbindDevice` 调用点并回归 |

## 保持现状

- 在线筛选采用「候选键 + MGET + 服务层分页」，在 NFR 2000 台上限内可接受，不提前上 Redis 在线索引。
- 不新增权限码，沿用 `admin.overview.read` / `admin.tenants.manage`。
- 不做版本灰度。

## 验证安排

接口与解绑走真机 PG + Redis；页面覆盖只读隐藏解绑、概览跳转与空态。测试计划在实施前补齐。
