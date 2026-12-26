# 919 代码设计附录

> 对应主文：[TECH_DESIGN.md](TECH_DESIGN.md)。以下均为拟议代码，尚未实现。

## 1. 共享 DTO（拟新增 `packages/shared/src/admin-desktop.ts`）

```ts
export const AdminDesktopDeviceListQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  status: z.enum(['all', 'online', 'offline']).default('all'),
  paused: z.enum(['all', 'paused', 'active']).default('all'),
  platform: z.enum(['macos', 'windows']).optional(),
  appVersion: z.string().trim().max(32).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export interface AdminDesktopDeviceListItemDto {
  readonly id: string;
  readonly deviceName: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly storeId: string | null;
  readonly storeName: string | null;
  readonly platform: string;
  readonly osVersion: string;
  readonly appVersion: string;
  readonly online: boolean;
  readonly paused: boolean;
  readonly lastSeenAt: string | null;
  readonly slotCount: number;
  readonly unhealthySlotCount: number;
}
```

审查点：列表 DTO 不含 token、任务原文。

## 2. 平台解绑清理（拟修改 `revokeDeviceAndCleanup`）

现有实现绑定 `TenantTx` + `createTenantScope`。拟改为：

```ts
async revokeDeviceAndCleanup(
  tx: AnyDbTx,
  tenantId: TenantId,
  deviceId: DesktopDeviceId,
  operatorUserId: string,
  now: Date,
) {
  await tx.update(desktopDevices)
    .set({ status: 'REVOKED', revokedAt: now, revokedByUserId: operatorUserId, updatedAt: now })
    .where(and(
      eq(desktopDevices.id, deviceId),
      eq(desktopDevices.tenantId, tenantId),
      isNull(desktopDevices.deletedAt),
    ));
  // 槽位软删、待领取消、在途转 RECONCILE_REQUIRED 同样叠加 tenantId + deviceId
}
```

审查点：平台调用必须带设备所属 tenantId；商家端调用签名保持传入 ctx.tenantId，行为不变。

## 3. 在线筛选分页（拟新增 service 逻辑）

```ts
async function listDevices(query: AdminDesktopDeviceListQuery) {
  const candidates = await withPlatformAdminTransaction(db, (tx) =>
    desktopRepository.listActiveDeviceKeysPlatform(tx, {
      q: query.q,
      paused: query.paused,
      platform: query.platform,
      appVersion: query.appVersion,
    }),
  );
  const onlineMap = await mgetOnline(candidates);
  const filtered = candidates.filter((row) => {
    if (query.status === 'online') return onlineMap.get(row.id) === true;
    if (query.status === 'offline') return onlineMap.get(row.id) !== true;
    return true;
  });
  const pageItems = filtered.slice((query.page - 1) * query.pageSize, query.page * query.pageSize);
  return hydrateListItems(pageItems, onlineMap, filtered.length);
}
```

审查点：禁止对每台设备单独 Redis GET；MGET 一次完成。

## 4. 详情脱敏投影

```ts
function toAdminExecutionDto(row: DesktopExecutionRow) {
  return {
    id: row.id,
    taskTitle: row.taskTitle,
    actionLabel: DESKTOP_ACTION_LABELS[row.actionCode] ?? row.taskTitle,
    status: row.status,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}
```

审查点：不得展开 `argsJson` / `resultJson` / `evidenceRefsJson` / `humanVerifyMediaJson`。

## 5. 紧急解绑入口

```ts
app.post('/desktop/devices/:deviceId/force-unbind', {
  preHandler: [guards.requireAdminAuth({ permission: 'admin.tenants.manage' })],
}, async (req) => {
  const body = ForceUnbindBodySchema.parse(req.body ?? {});
  return ApiResult.ok(
    await adminDesktopService.forceUnbind({
      deviceId: req.params.deviceId,
      reason: body.reason,
      actorUserId: req.authUser.id,
      traceId: req.traceId,
    }),
    req.traceId,
  );
});
```

审查点：原因 4～200 字；审计 `tenantId` 取设备所属商家，action=`admin.desktop.force_unbind`；提交后复用 kick，并对 GEO 动作入队结算。
