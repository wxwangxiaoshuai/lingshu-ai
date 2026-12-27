# 918 代码设计附录

[返回技术方案](TECH_DESIGN.md)

以下片段均为拟议代码，尚未实现，未运行。

## 1. 追加审计

文件：`packages/db/src/repositories/audit.repository.ts`（修改）、`packages/shared/src/audit-log.ts`（新增）。

```ts
// 拟议。写入前去掉敏感键，避免新记录落入口令、令牌和完整手机号。
export async function writeAudit(
  tx: AnyDbTx,
  ctx: TenantContext,
  input: {
    readonly tenantId: TenantId;
    readonly action: string;
    readonly targetType: string;
    readonly targetId: string;
    readonly beforeSnapshot?: Record<string, unknown>;
    readonly afterSnapshot?: Record<string, unknown>;
  },
): Promise<void> {
  await auditRepository.append(tx, {
    tenantId: input.tenantId,
    actorUserId: ctx.userId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    traceId: ctx.traceId,
    clientIp: ctx.clientIp ?? null,
    beforeSnapshot: redactAuditSnapshot(input.beforeSnapshot),
    afterSnapshot: redactAuditSnapshot(input.afterSnapshot),
  });
}
```

敏感键：`password`、`token`、`secret`、`mobile`、`phone`、`idCard`、`credential`、`cookie`、`authorization`，大小写不敏感，命中则删除该键。字符串值匹配大陆手机号时改为 `138****8000` 这种脱敏形态。嵌套对象递归处理，数组只处理其中的对象。

审查点：登录成功没有 `TenantContext`，必须走 `append` 而不是 `writeAudit`，并由路由传入 IP。快照只允许 `{ mode, result: 'succeeded' }`。已有 HTTP 调用点继续用 `append`，但必须带上 `clientIp`。

## 2. 平台查询

文件：`packages/db/src/repositories/audit.repository.ts`。

```ts
// 拟议。只接受平台事务，避免商家事务扫全表。
async listPlatform(tx: PlatformTx, query: {
  readonly from: Date;
  readonly to: Date;
  readonly action?: string;
  readonly keyword?: {
    readonly auditId?: string;
    readonly traceId?: string;
    readonly exactId?: string;
    readonly tenantIds?: readonly TenantId[];
    readonly actorIds?: readonly UserId[];
    readonly targetIds?: readonly string[];
    readonly snapshotNames?: readonly string[];
  };
  readonly limit: number;
  readonly offset: number;
}): Promise<{ rows: AuditLogRow[]; total: number }> {
  const filters = [
    gte(auditLogs.createdAt, query.from),
    lte(auditLogs.createdAt, query.to),
  ];
  if (query.action) filters.push(eq(auditLogs.action, query.action));
  if (query.keyword) filters.push(keywordWhere(query.keyword));
  const where = and(...filters);
  const rows = await tx.select().from(auditLogs).where(where)
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(query.limit).offset(query.offset);
  const totalRows = await tx.select({ total: sql<number>`count(*)::int` }).from(auditLogs).where(where);
  return { rows, total: totalRows[0]?.total ?? 0 };
}
```

`keywordWhere` 把审计 ID、追踪号、精确对象 ID、租户 ID 集合、操作人 ID 集合、对象 ID 集合，以及快照白名单字段等值，收成一个 `or(...)`。空集合不加入条件。全部为空时返回恒假，避免关键词落空后变成全表。

审查点：文本关键词不得进入这里做 JSON 模糊匹配。租户名、用户名、门店名先在各自表解析成 ID。本页 ID 去重后各查一次，不用循环 `findById`。

名称查询新增 `findTenantNamesByIdsPlatform`、`findUserNamesByIdsPlatform`、`findStoreNamesByIdsPlatform`，参数都是 `PlatformTx` 与 ID 列表，只返回 `id` 和可读名称。

## 3. 字段对比

文件：`packages/shared/src/audit-log.ts`。

```ts
// 拟议。只比较脱敏后的顶层键。嵌套对象不展开，避免把大快照铺成主内容。
export function diffAuditSnapshots(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): readonly { key: string; label: string; before: string; after: string }[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys]
    .filter((key) => stable(before?.[key]) !== stable(after?.[key]))
    .map((key) => ({
      key,
      label: AUDIT_FIELD_LABELS[key] ?? key,
      before: show(before?.[key]),
      after: show(after?.[key]),
    }));
}
```

`stable` 用稳定 JSON。`show` 把空值显示为「—」，对象显示为「已变更」，标量显示为字符串。已知字段如 `isFrozen`、`status`、`reason`、`deltaPoints` 进入 `AUDIT_FIELD_LABELS`。未知键保留原键名，因为运营仍要看到变了什么。

摘要由动作中文名、操作人名称、商家名称和第一条原因类字段拼成一句。没有原因时只保留「谁对哪个对象做了什么」。

## 4. 团队按入口写入

文件：`packages/core-domains/src/org/team.service.ts`、`store.service.ts`、`invite.service.ts`；`apps/agent-worker/src/system-packs/sys-store-team.pack.ts` 保留现有 `appendOrchestratorAudit`。

```ts
// 拟议。设置页重置密码成功后只记版本，不记新密码。
// 总管家调用时传入 skipAudit，由能力包继续写 sys_store_team.reset_password。
async function resetMemberPassword(
  ctx: TenantContext,
  userId: UserId,
  opts?: { readonly skipAudit?: boolean },
): Promise<{ userId: UserId; smsSent: boolean; revokedSessions: number }> {
  const res = await deps.teamStore.resetSubAccountPassword(ctx.tenantId, userId, passwordHash, {
    actorUserId: ctx.userId,
    traceId: ctx.traceId,
  });
  if (!opts?.skipAudit) {
    await writeAuditAfterSuccess(ctx, {
      tenantId: ctx.tenantId,
      action: 'team.member.password_reset',
      targetType: 'user',
      targetId: userId,
      afterSnapshot: { version: res.version },
    });
  }
  return { userId, smsSent, revokedSessions };
}
```

审查点：设置页不传 `skipAudit`，只产生 `team.member.password_reset`。总管家必须传 `skipAudit`，并继续写原来的 `sys_store_team.*`。邀请创建的返回值仍可含链接，但审计快照不得含 `token`。`writeAuditAfterSuccess` 表示业务提交成功后的追加；若存储方法已持有事务，优先把审计放进同一事务。
