# 935 供评审代码设计附录（CODE_DESIGN）

> 所属方案：[935 技术方案主文](./TECH_DESIGN.md) | 修订版：v3（已对齐真实源码签名，响应第 2 轮评审全部 4 P0 / 5 P1 / 3 P2） | 状态：设计示意（尚未写入生产源码，未编译/未执行测试）
> 用途：供 L4 方案复评（3 位独立评审者）核查多租户隔离、PG 唯一部分索引单槽位串行、跨实例常驻 RPC 路由、两阶段超时与 962 核实降级、`open_desktop` 纯净异步包与 980 合规前置、`DesktopActionDriver` 规范及 A2UI 五类动作边界。

---

## 1. 数据库 Schema 与多租户仓储契约

> 拟新增：`packages/db/src/schema/desktop.ts`、`packages/db/src/repositories/desktop.repo.ts`
> 审查重点：零物理外键（严禁 `.references()`）、强租户 `tenantId` 必填、真实 `createTenantScope` API（`selectFrom/update/insert`）、PG 唯一部分索引 `uq_desktop_executions_active_slot` 取代跨进程 Redis 锁、`revokeDeviceAndCleanup` 纳入 `DISPATCHING` 并在同事务调用 962 核实降级原语。

```ts
// [设计示意] packages/db/src/schema/desktop.ts
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

export const desktopDevices = pgTable(
  'desktop_devices',
  {
    id: text('id').primaryKey(), // ddev_ 前缀
    tenantId: text('tenant_id').notNull(),
    storeId: text('store_id'), // 逻辑外键 -> stores.id（零物理外键）
    deviceName: text('device_name').notNull(),
    platform: text('platform').notNull(), // 'macos' | 'windows'
    osVersion: text('os_version').notNull(),
    appVersion: text('app_version').notNull(),
    tokenHash: text('token_hash').notNull(), // SHA-256 十六进制哈希，零明文
    status: text('status').notNull().default('ACTIVE'), // 'ACTIVE' | 'REVOKED'
    paused: boolean('paused').notNull().default(false),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    boundByUserId: text('bound_by_user_id').notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedByUserId: text('revoked_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_desktop_devices_tenant_status').on(t.tenantId, t.status),
    index('idx_desktop_devices_tenant_store').on(t.tenantId, t.storeId),
  ],
);

export const desktopSlots = pgTable(
  'desktop_slots',
  {
    id: text('id').primaryKey(), // dslot_ 前缀
    tenantId: text('tenant_id').notNull(),
    deviceId: text('device_id').notNull(), // 逻辑外键 -> desktop_devices.id
    storeId: text('store_id'),
    platform: text('platform').notNull(), // 'zhihu' | 'xiaohongshu' | 'douyin' | 'wechat_mp' | 'generic'
    accountLabel: text('account_label').notNull(),
    purpose: text('purpose').notNull().default('GENERAL'), // 'GENERAL' | 'CONTENT_PUBLISH' | 'GEO_PROBE'
    health: text('health').notNull().default('LOGIN_EXPIRED'), // 'READY' | 'BUSY' | 'LOGIN_EXPIRED' | 'NEED_HUMAN'
    lastHealthAt: timestamp('last_health_at', { withTimezone: true }),
    metadataVersion: integer('metadata_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_desktop_slots_tenant_device').on(t.tenantId, t.deviceId),
    index('idx_desktop_slots_tenant_route').on(t.tenantId, t.storeId, t.platform, t.purpose),
    index('idx_desktop_slots_tenant_health').on(t.tenantId, t.health),
  ],
);

export const desktopExecutions = pgTable(
  'desktop_executions',
  {
    id: text('id').primaryKey(), // dexec_ 前缀
    tenantId: text('tenant_id').notNull(),
    deviceId: text('device_id').notNull(),
    slotId: text('slot_id'), // BROWSER_SLOT 必填；DEVICE_LOCAL 可空（预留）
    storeId: text('store_id'),
    turnId: text('turn_id'),
    ledgerEntryId: text('ledger_entry_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    actionScope: text('action_scope').notNull().default('BROWSER_SLOT'),
    actionCode: text('action_code').notNull(), // 'web.probe' | 'zhihu.article'
    dispatchMode: text('dispatch_mode').notNull(), // 'SYNC_REALTIME' | 'OFFLINE_DEFERRED'
    status: text('status').notNull(),
    taskTitle: text('task_title').notNull(),
    argsJson: jsonb('args_json').$type<Record<string, unknown>>().notNull(),
    resultJson: jsonb('result_json').$type<Record<string, unknown> | null>(),
    evidenceRefsJson: jsonb('evidence_refs_json').$type<Record<string, unknown> | null>(),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    queuedExpiresAt: timestamp('queued_expires_at', { withTimezone: true }), // 阶段 1：24h 离线待领上限
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }), // DISPATCHING 30s 滞留兜底
    runningDeadlineAt: timestamp('running_deadline_at', { withTimezone: true }), // 阶段 2：仅 ack 后写入 15m 上限；NEED_HUMAN 置 null
    humanDeadlineAt: timestamp('human_deadline_at', { withTimezone: true }), // 人工接管 10m 上限
    ackedAt: timestamp('acked_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdByUserId: text('created_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_desktop_executions_tenant_idem').on(t.tenantId, t.idempotencyKey),
    // 核心不变量 BR-04：单槽位同一时刻仅允许 1 条活跃任务（取代跨进程 Redis slot_lock）
    uniqueIndex('uq_desktop_executions_active_slot')
      .on(t.tenantId, t.slotId)
      .where(sql`${t.slotId} IS NOT NULL AND ${t.status} IN ('DISPATCHING', 'RUNNING', 'NEED_HUMAN')`),
    index('idx_desktop_executions_tenant_device_status').on(t.tenantId, t.deviceId, t.status),
    index('idx_desktop_executions_offline_sweep')
      .on(t.status, t.queuedExpiresAt, t.id)
      .where(sql`${t.status} = 'QUEUED_OFFLINE'`),
    index('idx_desktop_executions_dispatching_sweep')
      .on(t.status, t.dispatchedAt, t.id)
      .where(sql`${t.status} = 'DISPATCHING'`),
    index('idx_desktop_executions_running_sweep')
      .on(t.status, t.runningDeadlineAt, t.id)
      .where(sql`${t.status} = 'RUNNING'`),
    index('idx_desktop_executions_human_sweep')
      .on(t.status, t.humanDeadlineAt, t.id)
      .where(sql`${t.status} = 'NEED_HUMAN'`),
    index('idx_desktop_executions_tenant_ledger').on(t.tenantId, t.ledgerEntryId),
  ],
);
```

```ts
// [设计示意] packages/db/src/repositories/desktop.repo.ts（严格对齐 createTenantScope 真实签名）
import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { DesktopDeviceId, DesktopExecutionId, TenantId } from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { withSavepoint } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { desktopDevices, desktopExecutions } from '../schema/desktop.js';

export const desktopRepository = {
  /** 仅用于 WSS 握手与设备签名 HTTP 鉴权：按 deviceId 查租户归属与 tokenHash（平台只读事务） */
  async findDeviceForAuthPlatform(tx: PlatformTx, deviceId: DesktopDeviceId) {
    const [row] = await tx
      .select({
        id: desktopDevices.id,
        tenantId: desktopDevices.tenantId,
        storeId: desktopDevices.storeId,
        tokenHash: desktopDevices.tokenHash,
        status: desktopDevices.status,
        paused: desktopDevices.paused,
        boundByUserId: desktopDevices.boundByUserId,
      })
      .from(desktopDevices)
      .where(and(eq(desktopDevices.id, deviceId), isNull(desktopDevices.deletedAt)))
      .limit(1);
    return row ?? null;
  },

  /** 离线待领队列入队：先锁设备行，原子校验 20 条上限并按 idempotencyKey 幂等落库 */
  async enqueueOfflineExecution(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly id: DesktopExecutionId;
      readonly deviceId: DesktopDeviceId;
      readonly idempotencyKey: string;
      readonly maxQueuePerDevice: number; // 默认 20
      readonly queuedExpiresAt: Date; // now + 24h
      readonly payload: Omit<typeof desktopExecutions.$inferInsert, 'tenantId'>;
    },
  ): Promise<{ readonly accepted: true; readonly rowId: string } | { readonly accepted: false; readonly reason: 'QUEUE_FULL' | 'DEVICE_REVOKED' }> {
    const scope = createTenantScope(tx, tenantId);
    // 1. 行锁目标设备，串行化同一设备的离线入队与解绑竞争
    const [device] = await scope
      .selectFrom(desktopDevices, eq(desktopDevices.id, input.deviceId), isNull(desktopDevices.deletedAt))
      .for('update')
      .limit(1);
    if (!device || device.status !== 'ACTIVE') {
      return { accepted: false, reason: 'DEVICE_REVOKED' };
    }

    // 2. 幂等查重：同租户同幂等键直接返回既有记录
    const [existing] = await scope
      .selectFrom(desktopExecutions, eq(desktopExecutions.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing) {
      return { accepted: true, rowId: existing.id };
    }

    // 3. 原子计数当前 QUEUED_OFFLINE 条数，满 20 条直接拒单（绝不淘汰旧任务）
    const [{ count }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(desktopExecutions)
      .where(
        scope.where(
          desktopExecutions,
          eq(desktopExecutions.deviceId, input.deviceId),
          eq(desktopExecutions.status, 'QUEUED_OFFLINE'),
        ),
      );
    if (count >= input.maxQueuePerDevice) {
      return { accepted: false, reason: 'QUEUE_FULL' };
    }

    await scope.insert(desktopExecutions, {
      ...input.payload,
      status: 'QUEUED_OFFLINE',
      queuedExpiresAt: input.queuedExpiresAt,
      runningDeadlineAt: null, // 严禁在未 ack 前写入在线执行截止时间
    });
    return { accepted: true, rowId: input.id };
  },

  /**
   * 原子占领单槽位进入 DISPATCHING（依赖 uq_desktop_executions_active_slot 唯一部分索引）：
   * 1) 幂等查重：若原 idempotencyKey 已 COMPLETED 直接幂等返回；若遇 ManualReconcile -> RETRY 复用原 ledgerEntryId，
   *    当既有行处于 RECONCILE_REQUIRED/FAILED/CANCELLED/EXPIRED 时派生带重试序号的新 idempotencyKey，避免撞 uq_desktop_executions_tenant_idem；
   * 2) 插入必须在 PG SAVEPOINT（withSavepoint）内执行，避免 23505 触发外层事务 25P02 中止；
   * 3) 仅当 err.constraint === 'uq_desktop_executions_active_slot' 时返回 SLOT_BUSY，其余异常原样上抛。
   */
  async claimSlotForDispatch(
    tx: TenantTx,
    tenantId: TenantId,
    input: Omit<typeof desktopExecutions.$inferInsert, 'tenantId' | 'status' | 'dispatchedAt'>,
    now: Date,
  ): Promise<
    | { readonly acquired: true; readonly id: string; readonly alreadyCompleted?: boolean }
    | { readonly acquired: false; readonly reason: 'SLOT_BUSY' }
  > {
    const scope = createTenantScope(tx, tenantId);
    const [existing] = await scope
      .selectFrom(desktopExecutions, eq(desktopExecutions.idempotencyKey, input.idempotencyKey))
      .limit(1);

    let effectiveIdemKey = input.idempotencyKey;
    if (existing) {
      if (existing.status === 'COMPLETED') {
        return { acquired: true, id: existing.id, alreadyCompleted: true };
      }
      if (existing.status === 'DISPATCHING' || existing.status === 'RUNNING' || existing.status === 'NEED_HUMAN') {
        return { acquired: false, reason: 'SLOT_BUSY' };
      }
      // 人工核实 RETRY（旧行为 RECONCILE_REQUIRED 等终态）复用同一 ledgerEntryId：派生重试序号幂等键
      const [{ priorCount }] = await tx
        .select({ priorCount: sql<number>`count(*)::int` })
        .from(desktopExecutions)
        .where(
          scope.where(
            desktopExecutions,
            existing.ledgerEntryId
              ? eq(desktopExecutions.ledgerEntryId, existing.ledgerEntryId)
              : eq(desktopExecutions.idempotencyKey, input.idempotencyKey),
          ),
        );
      effectiveIdemKey = `${input.idempotencyKey}:r${priorCount}`;
    }

    try {
      await withSavepoint(tx, 'desktop_claim_slot', async (spTx) => {
        const spScope = createTenantScope(spTx, tenantId);
        await spScope.insert(desktopExecutions, {
          ...input,
          idempotencyKey: effectiveIdemKey,
          status: 'DISPATCHING',
          dispatchedAt: now,
          runningDeadlineAt: null,
        });
      });
      return { acquired: true, id: input.id };
    } catch (err) {
      const pgErr = (err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } });
      const code = pgErr?.code ?? pgErr?.cause?.code;
      const constraint = pgErr?.constraint ?? pgErr?.cause?.constraint;
      if (code === '23505' && constraint === 'uq_desktop_executions_active_slot') {
        return { acquired: false, reason: 'SLOT_BUSY' };
      }
      throw err;
    }
  },

  /** 解绑设备事务内原子状态收口：置 REVOKED + 作废离线待领 + 将 DISPATCHING/RUNNING/NEED_HUMAN 标 RECONCILE_REQUIRED */
  async revokeDeviceAndCleanup(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    operatorUserId: string,
    now: Date,
  ) {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      desktopDevices,
      { status: 'REVOKED', revokedAt: now, revokedByUserId: operatorUserId, updatedAt: now },
      eq(desktopDevices.id, deviceId),
    );

    // 未下发过的待领任务直接取消
    const cancelledOffline = await scope
      .update(
        desktopExecutions,
        { status: 'CANCELLED', errorCode: 'DEVICE_UNBOUND', errorMessage: '设备已解绑，待领任务自动取消', finishedAt: now, updatedAt: now },
        eq(desktopExecutions.deviceId, deviceId),
        eq(desktopExecutions.status, 'QUEUED_OFFLINE'),
      )
      .returning({ id: desktopExecutions.id, turnId: desktopExecutions.turnId, ledgerEntryId: desktopExecutions.ledgerEntryId });

    // DISPATCHING / RUNNING / NEED_HUMAN 均已可能下发至端侧，严禁静默重发，统一转人工核实
    const inFlight = await scope
      .update(
        desktopExecutions,
        { status: 'RECONCILE_REQUIRED', errorCode: 'DEVICE_UNBOUND_IN_FLIGHT', errorMessage: '任务执行期间设备被解绑，请人工核实平台状态', updatedAt: now },
        eq(desktopExecutions.deviceId, deviceId),
        inArray(desktopExecutions.status, ['DISPATCHING', 'RUNNING', 'NEED_HUMAN']),
      )
      .returning({ id: desktopExecutions.id, turnId: desktopExecutions.turnId, ledgerEntryId: desktopExecutions.ledgerEntryId });

    // 注：调用方 desktop.service.unbindDevice 在同一 TenantTx 内对 cancelledOffline 调 signalTurn(FAILED, DEVICE_UNBOUND)，
    // 对 inFlight 调 downgradeHandsEntryToReconcileInTx，并在事务提交后发布 agentSessionCommittedChannel / turn_wake + 写 120s revoked 黑名单键 + Pub/Sub KICK。
    return { cancelledOffline, inFlightReconcile: inFlight };
  },
};
```

---

## 2. 跨实例 WSS 路由与 `DesktopHandsGatewayPort`

> 拟新增：`packages/agent-runtime/src/adapters/redis-desktop-hands.gateway.ts`（单向依赖，零循环）、`apps/api/src/modules/desktop/desktop-wss.gateway.ts`
> 审查重点：进程常驻回执频道 `ls:sys:desktop:rpc_reply:{callerInstanceId}` + `Map<reqId>` 零监听器泄漏；`sendQuery`/`sendCancel` 先查 DB 再按 `row.deviceId` 路由；WSS 握手写 `online` 键后复验 DB + Lua 校验 `connectionSeq`。

```ts
// [设计示意] packages/agent-runtime/src/adapters/redis-desktop-hands.gateway.ts
import crypto from 'node:crypto';
import { AppError, RedisKeys, type DesktopDeviceId, type DesktopSlotId, type ErrorCode, type HandsWsAckPayload, type TenantContext } from '@lingshu/shared';
import type { Redis } from 'ioredis';
import type { DesktopHandsGatewayPort } from '../ports/hands-dispatch.port.js';

export interface DesktopOnlineRoute {
  readonly instanceId: string;
  readonly connectionSeq: string;
  readonly paused: boolean;
  readonly appVersion: string;
  readonly lastHeartbeatAtIso: string;
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: unknown) => void;
  readonly timer: NodeJS.Timeout;
}

/**
 * 跨实例桌面端 WSS 协议网关（运行于 apps/agent-worker 与 apps/api）：
 * - 每进程启动订阅单一常驻回执频道 ls:sys:desktop:rpc_reply:{callerInstanceId}，彻底消除动态 SUBSCRIBE 与监听器泄漏；
 * - 单槽位串行互斥由 PG uq_desktop_executions_active_slot 强一致保证，不再使用跨进程 Redis 锁。
 */
export async function createRedisDesktopHandsGateway(deps: {
  readonly callerInstanceId: string;
  readonly redis: Redis;
  readonly pubSubSubscriber: Redis; // 独立 pubsub 连接（createRedisClient('pubsub')）
  readonly store: {
    readonly prepareDispatchInTx: (
      ctx: TenantContext,
      input: { executionId: string; turnId: string; deviceId: DesktopDeviceId; slotId?: DesktopSlotId; actionCode: string; args: Record<string, unknown> },
    ) => Promise<{ readonly ok: true; readonly desktopExecutionId: string } | { readonly ok: false; readonly errorCode: string; readonly errorMessage: string }>;
    readonly markRunningAfterAck: (tenantId: string, executionId: string, timeoutMs: number) => Promise<void>;
    readonly rollbackDispatchBeforeAck: (tenantId: string, executionId: string, errorCode: string, errorMessage: string) => Promise<void>;
    readonly findExecutionByLedgerId: (tenantId: string, ledgerEntryId: string) => Promise<{
      readonly id: string;
      readonly deviceId: DesktopDeviceId;
      readonly status: string;
      readonly resultJson: Record<string, unknown> | null;
      readonly evidenceRefsJson: Record<string, unknown> | null;
      readonly errorCode: string | null;
    } | null>;
    readonly cancelQueuedOfflineIfStillQueued: (
      tenantId: string,
      ledgerEntryId: string,
      reason?: string,
    ) => Promise<{ readonly cancelled: boolean; readonly wakeTurnId?: string; readonly committedSession?: { sessionId: string; lastSeq: number } }>;
  };
  readonly rpcTimeoutMs?: number; // 默认 5000ms
}): Promise<DesktopHandsGatewayPort & { close(): Promise<void> }> {
  const rpcTimeoutMs = deps.rpcTimeoutMs ?? 5_000;
  const replyChannel = RedisKeys.desktopRpcReply(deps.callerInstanceId);
  const pending = new Map<string, PendingRpc>();

  const onMessage = (channel: string, raw: string) => {
    if (channel !== replyChannel) return;
    let parsed: { reqId?: string; payload?: unknown; errorCode?: ErrorCode; errorMessage?: string };
    try {
      parsed = JSON.parse(raw) as { reqId?: string; payload?: unknown; errorCode?: ErrorCode; errorMessage?: string };
    } catch {
      return;
    }
    if (!parsed.reqId) return;
    const entry = pending.get(parsed.reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(parsed.reqId);
    if (parsed.errorCode || parsed.errorMessage) {
      // 原样透传 errorCode（含 SOCKET_NOT_FOUND），确保 sendDispatch 立即回退分支生效
      entry.reject(
        AppError.of({
          code: parsed.errorCode ?? 'DESKTOP_RPC_FAILED',
          httpStatus: 503,
          message: parsed.errorMessage ?? '桌面端 RPC 调用失败',
          retryable: true,
        }),
      );
    } else {
      entry.resolve(parsed.payload);
    }
  };

  deps.pubSubSubscriber.on('message', onMessage);
  await deps.pubSubSubscriber.subscribe(replyChannel);

  async function publishAndWaitRpc<T>(targetInstanceId: string, envelope: Record<string, unknown>): Promise<T> {
    const reqId = crypto.randomUUID();
    const instChannel = RedisKeys.desktopInstanceChannel(targetInstanceId);

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(reqId);
        reject(AppError.of({ code: 'DESKTOP_RPC_TIMEOUT', httpStatus: 504, message: '等待桌面端响应超时，请稍后重试', retryable: true }));
      }, rpcTimeoutMs);

      pending.set(reqId, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      deps.redis
        .publish(instChannel, JSON.stringify({ ...envelope, reqId, replyChannel }))
        .catch((err) => {
          const entry = pending.get(reqId);
          if (entry) {
            clearTimeout(entry.timer);
            pending.delete(reqId);
            entry.reject(err);
          }
        });
    });
  }

  return {
    async sendDispatch(ctx, payload): Promise<HandsWsAckPayload> {
      const deviceId = payload.args['deviceId'] as DesktopDeviceId;
      const slotId = payload.args['slotId'] as DesktopSlotId | undefined;
      const actionCode = String(payload.args['actionCode'] ?? payload.toolName);

      // 1. 查设备在线态与急停状态
      const rawRoute = await deps.redis.get(RedisKeys.desktopOnline(ctx.tenantId, deviceId));
      if (!rawRoute) {
        throw AppError.desktopOffline('目标桌面端当前离线，请检查电脑开机与客户端在线状态');
      }
      const route = JSON.parse(rawRoute) as DesktopOnlineRoute;
      if (route.paused) {
        return { executionId: payload.executionId, accepted: false, errorCode: 'DESKTOP_PAUSED', errorMessage: '该电脑已开启暂停接单，请先在桌面端恢复接单' };
      }

      // 2. 在 TenantTx 中二次复核门店/设备/权限并原子占领单槽位（PG 唯一部分索引 uq_desktop_executions_active_slot）
      const prep = await deps.store.prepareDispatchInTx(ctx, {
        executionId: payload.executionId,
        turnId: payload.turnId,
        deviceId,
        slotId,
        actionCode,
        args: payload.args,
      });
      if (!prep.ok) {
        return { executionId: payload.executionId, accepted: false, errorCode: prep.errorCode, errorMessage: prep.errorMessage };
      }

      // 3. 经目标 API 实例通道派发并等待 5s ack
      try {
        const ack = await publishAndWaitRpc<HandsWsAckPayload>(route.instanceId, {
          kind: 'DISPATCH',
          tenantId: ctx.tenantId,
          deviceId,
          payload,
        });
        if (ack.accepted) {
          await deps.store.markRunningAfterAck(ctx.tenantId, payload.executionId, payload.timeoutMs);
          return ack;
        }
        await deps.store.rollbackDispatchBeforeAck(ctx.tenantId, payload.executionId, ack.errorCode ?? 'DESKTOP_REJECTED', ack.errorMessage ?? '桌面端拒绝受理');
        return ack;
      } catch (err) {
        // 若为 SOCKET_NOT_FOUND（未实际发出帧）可回退；若为 RPC_TIMEOUT（无法确定端侧是否已收到）保留 DISPATCHING 交 30s 清扫器转核实
        if (err instanceof AppError && err.code === 'SOCKET_NOT_FOUND') {
          await deps.store.rollbackDispatchBeforeAck(ctx.tenantId, payload.executionId, 'DESKTOP_OFFLINE', '桌面端连接已断开');
        }
        throw err;
      }
    },

    async sendQuery(ctx, payload) {
      const row = await deps.store.findExecutionByLedgerId(ctx.tenantId, payload.executionId);
      if (!row) return { status: 'NOT_FOUND' };
      if (row.status === 'COMPLETED') {
        return { status: 'COMPLETED', output: JSON.stringify(row.resultJson ?? {}), evidenceRefs: row.evidenceRefsJson ?? undefined };
      }
      if (row.status === 'FAILED' || row.status === 'CANCELLED' || row.status === 'EXPIRED') {
        return { status: 'FAILED', errorCode: row.errorCode ?? row.status };
      }
      if (row.status === 'QUEUED_OFFLINE') {
        return { status: 'RUNNING' }; // 仍在 24h 离线待领队列中，未失联
      }
      const rawRoute = await deps.redis.get(RedisKeys.desktopOnline(ctx.tenantId, row.deviceId));
      if (!rawRoute) return { status: 'RUNNING' };
      const route = JSON.parse(rawRoute) as DesktopOnlineRoute;
      return publishAndWaitRpc(route.instanceId, { kind: 'QUERY', tenantId: ctx.tenantId, deviceId: row.deviceId, payload });
    },

    async sendCancel(ctx, payload) {
      const row = await deps.store.findExecutionByLedgerId(ctx.tenantId, payload.executionId);
      if (!row) return { status: 'UNREACHABLE' };
      if (row.status === 'COMPLETED') return { status: 'ALREADY_COMPLETED', output: JSON.stringify(row.resultJson ?? {}) };
      if (row.status === 'RECONCILE_REQUIRED') return { status: 'UNREACHABLE' }; // 已入人工核实，严禁向端侧误发 CANCEL
      if (row.status === 'CANCELLED' || row.status === 'FAILED' || row.status === 'EXPIRED') return { status: 'CANCELLED' };
      if (row.status === 'QUEUED_OFFLINE') {
        // 事务内 CAS CANCELLED + signalTurn(FAILED, USER_CANCELLED) + card/state_updated；事务外发布 turn_wake 防 24h 孤立挂起
        const res = await deps.store.cancelQueuedOfflineIfStillQueued(ctx.tenantId, payload.executionId, payload.reason);
        if (res.cancelled) {
          if (res.committedSession) {
            await deps.redis
              .publish(RedisKeys.agentSessionCommittedChannel(ctx.tenantId, res.committedSession.sessionId), String(res.committedSession.lastSeq))
              .catch(() => {});
          }
          if (res.wakeTurnId) {
            await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), res.wakeTurnId).catch(() => {});
          }
          return { status: 'CANCELLED' };
        }
      }
      const rawRoute = await deps.redis.get(RedisKeys.desktopOnline(ctx.tenantId, row.deviceId));
      if (!rawRoute) return { status: 'UNREACHABLE' };
      const route = JSON.parse(rawRoute) as DesktopOnlineRoute;
      return publishAndWaitRpc(route.instanceId, { kind: 'CANCEL', tenantId: ctx.tenantId, deviceId: row.deviceId, payload });
    },

    async close() {
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(AppError.internal('桌面端网关正在关闭'));
      }
      pending.clear();
      deps.pubSubSubscriber.off('message', onMessage);
      await deps.pubSubSubscriber.unsubscribe(replyChannel);
    },
  };
}
```

> **WSS 握手 TOCTOU 与闪断防护（`desktop-wss.gateway.ts` 关键顺序）**：
> 1. 校验 `Authorization: Device <deviceId>:<secret>`（常量时间哈希比对）且 DB `status === 'ACTIVE'`；
> 2. 生成 `connectionSeq = crypto.randomUUID()`，写 Redis `online:{deviceId}`（TTL 65s）；
> 3. **立即复验一次 DB `status === 'ACTIVE'` 且无 `revoked:{deviceId}` 黑名单键**；若已被解绑，执行 Lua 按 `connectionSeq` 删除 `online:{deviceId}` 并 `socket.close(4001)`；
> 4. 心跳续期采用单条原子 Redis Lua：先查 `EXISTS KEYS[2]`（`revoked:{deviceId}`，命中返回 `REVOKED` 并自毁 `close(4001)`），再比较 `cjson.decode(val).connectionSeq == ARGV[1]` 后 `EXPIRE`；`close` 清理同样校验 `connectionSeq` 一致后才 `DEL`，杜绝闪断切实例后旧连接误删新路由。
> 5. 同步修正 `packages/agent-runtime/src/adapters/desktop-hands.adapter.ts`：`!ack.accepted` 时透传 `ack.errorCode`（如 `DESKTOP_SLOT_BUSY` / `DESKTOP_PAUSED`），不覆写为 `AGENT_TOOL_CIRCUIT_OPEN`。

---

## 3. 两阶段超时守护任务与 962 核实降级

> 拟新增：`packages/agent-runtime/src/core/reconcile-downgrade.ts`、`apps/job-worker/src/handlers/desktop-sweeper.handler.ts`
> 拟修改：`apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts`
> 审查重点：严格对齐 `SignalTurnInput` 真实签名（无 `turnId`/`payload` 字段）；24h 离线过期走 `signalTurn(targetStatus: 'FAILED', errorCode: 'DESKTOP_OFFLINE_EXPIRED_24H')` 并发布 `turn_wake`；在线 15m 超时与 30s `DISPATCHING` 滞留**严禁调 `signalTurn`**，同事务调用 `downgradeHandsEntryToReconcileInTx` 并发布 `agentSessionCommittedChannel`；按租户分组批处理 + 稳定排序 + 单轮批次数上限。

```ts
// [设计示意] apps/job-worker/src/handlers/desktop-sweeper.handler.ts
import type { Redis } from 'ioredis';
import { RedisKeys, SignalKeys, type AgentLedgerEntryId, type AgentTurnId, type TenantId } from '@lingshu/shared';
import { agentSignalRepository, withPlatformAdminTransaction, withTenantTransaction } from '@lingshu/db';
import { downgradeHandsEntryToReconcileInTx } from '@lingshu/agent-runtime';

const MAX_BATCHES_PER_TICK = 5;
const BATCH_SIZE = 100;

/** 守护任务 1（每 5 分钟）：扫描离线待领超过 24h 的任务 -> EXPIRED + signalTurn(FAILED) + 管家播报（绝不触 ManualReconcile） */
export async function runDesktopOfflineQueueSweeper(deps: { db: DbPool; redis: Redis; pushBriefNotification: Function }) {
  const now = new Date();
  for (let round = 0; round < MAX_BATCHES_PER_TICK; round++) {
    // 平台事务仅检索过期候选（按 queued_expires_at ASC, id ASC 稳定排序）
    const expiredBatch = await withPlatformAdminTransaction(deps.db, (tx) =>
      desktopRepository.listExpiredOfflineExecutionsPlatform(tx, now, BATCH_SIZE),
    );
    if (expiredBatch.length === 0) break;

    // 按 tenantId 分组批处理，减少跨租户事务切换
    const byTenant = groupByTenant(expiredBatch);
    for (const [tenantId, items] of byTenant) {
      const wakes: AgentTurnId[] = [];
      const expiredForBrief: typeof items = [];

      await withTenantTransaction(deps.db, tenantId, async (tx) => {
        for (const item of items) {
          const updated = await desktopRepository.markOfflineExpiredIfStillQueued(tx, tenantId, item.id, now);
          if (!updated) continue; // 已被设备上线抢先拉走，幂等跳过
          expiredForBrief.push(item);

          if (updated.ledgerEntryId) {
            // 严格对齐 SignalTurnInput 真实签名（turn-recovery.ts:397 消费 COMPLETED/FAILED）
            const sig = await agentSignalRepository.signalTurn(tx, tenantId, {
              signalKey: SignalKeys.exec(updated.ledgerEntryId as AgentLedgerEntryId),
              idempotencyKey: `desktop_expired:${updated.id}`,
              targetStatus: 'FAILED',
              resultJson: {
                ok: false,
                errorCode: 'DESKTOP_OFFLINE_EXPIRED_24H',
                output: '桌面端超过 24 小时未上线，离线待领任务已自动作废，未向目标平台发送任何操作',
              },
              now,
            });
            if (sig.shouldPublishWake && sig.turnId) wakes.push(sig.turnId);
          }
        }
      });

      for (const turnId of wakes) {
        await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), turnId).catch(() => {});
      }
      for (const item of expiredForBrief) {
        await deps.pushBriefNotification(tenantId, { code: 'DESKTOP_OFFLINE_EXPIRED', deviceName: item.deviceName, taskTitle: item.taskTitle });
      }
    }
    if (expiredBatch.length < BATCH_SIZE) break;
  }
}

/** 守护任务 2（每 1 分钟）：扫描 NEED_HUMAN 超 10m、RUNNING 超 15m 及滞留 DISPATCHING 超 30s 的任务 */
export async function runDesktopRunningTimeoutSweeper(deps: { db: DbPool; redis: Redis }) {
  const now = new Date();
  for (let round = 0; round < MAX_BATCHES_PER_TICK; round++) {
    const timedOutBatch = await withPlatformAdminTransaction(deps.db, (tx) =>
      desktopRepository.listTimedOutActiveExecutionsPlatform(tx, now, BATCH_SIZE),
    );
    if (timedOutBatch.length === 0) break;

    const byTenant = groupByTenant(timedOutBatch);
    for (const [tenantId, items] of byTenant) {
      const wakes: AgentTurnId[] = [];
      const committedSessions: Array<{ sessionId: string; lastSeq: number }> = [];

      await withTenantTransaction(deps.db, tenantId, async (tx) => {
        for (const item of items) {
          if (item.status === 'NEED_HUMAN') {
            // 人工接管超 10m：明确失败终态，不进入 ManualReconcile（自动释放唯一部分索引）
            const failed = await desktopRepository.markHumanTakeoverTimeout(tx, tenantId, item.id, now);
            if (failed?.ledgerEntryId) {
              const sig = await agentSignalRepository.signalTurn(tx, tenantId, {
                signalKey: SignalKeys.exec(failed.ledgerEntryId as AgentLedgerEntryId),
                idempotencyKey: `desktop_human_timeout:${failed.id}`,
                targetStatus: 'FAILED',
                resultJson: { ok: false, errorCode: 'DESKTOP_HUMAN_TAKEOVER_TIMEOUT', output: '本机人工验证超时，任务已安全终止' },
                now,
              });
              if (sig.shouldPublishWake && sig.turnId) wakes.push(sig.turnId);
            }
          } else {
            // 已派发/已 ack 进入 RUNNING 超 15m 或滞留 DISPATCHING 超 30s：严禁重发，同事务调用 962 核实降级原语
            // 严禁调用方预先锁 Ledger！downgradeHandsEntryToReconcileInTx 内部严格按「先 Turn 后 Ledger」固定锁序（防 40P01 死锁）
            // 并放行 turn.status ∈ WAITING | CANCELLING | PAUSED（统一置 WAITING 并清 pausedAt）
            const reconciled = await desktopRepository.markActiveReconcileRequired(tx, tenantId, item.id, now);
            if (reconciled?.turnId && reconciled.ledgerEntryId) {
              const downgraded = await downgradeHandsEntryToReconcileInTx(
                tx,
                tenantId,
                reconciled.turnId as AgentTurnId,
                reconciled.ledgerEntryId as AgentLedgerEntryId,
                now,
                {
                  reason: 'DESKTOP_EXECUTION_TIMEOUT_15M',
                  summary: '已下发至桌面端执行后失联超时，请核对目标平台是否已发布后再选择处理方式',
                },
              );
              if (downgraded) committedSessions.push(downgraded);
            }
          }
        }
      });

      for (const s of committedSessions) {
        await deps.redis.publish(RedisKeys.agentSessionCommittedChannel(tenantId, s.sessionId), String(s.lastSeq)).catch(() => {});
      }
      for (const turnId of wakes) {
        await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), turnId).catch(() => {});
      }
    }
    if (timedOutBatch.length < BATCH_SIZE) break;
  }
}
```

---

## 4. `open_desktop` 能力包与 980 合规前置

> 拟新增：`apps/agent-worker/src/system-packs/open-desktop.pack.ts`（纯净 `executionMode: 'async_hands'` 包）
> 拟修改：`apps/agent-worker/src/system-packs/sys-overview.pack.ts`（挂入 `SYNC` 工具 `desktop_list_slots`）、`packages/agent-runtime/src/core/system-pack-governance.ts`
> 审查重点：严格对齐 `ToolSpec`、`assertPermission(ctx, ...)`、`complianceGuard.checkFields`、`AppError.complianceBlocked`、`AsyncHandsDispatchMarker.timeoutMs` 与 `AgentToolGovernanceRegistry` 真实签名。

```ts
// [设计示意] apps/agent-worker/src/system-packs/open-desktop.pack.ts
import type { AsyncHandsDispatchMarker, HitlCustomCardBuilder, SystemCapabilityPack, ToolSpec } from '@lingshu/agent-runtime';
import { AppError, assertPermission } from '@lingshu/shared';

const OFFLINE_WAIT_TIMEOUT_MS = 24 * 60 * 60 * 1000 + 15 * 60 * 1000; // 24h + 15m 缓冲（防离线清扫积压）
const ONLINE_WAIT_TIMEOUT_MS = 15 * 60 * 1000 + 2 * 60 * 1000;        // 15m + 2m 缓冲

export function createOpenDesktopPack(deps: CreateOpenDesktopPackDeps): SystemCapabilityPack {
  const desktopWebProbeTool: ToolSpec<typeof WebProbeInputSchema> = {
    name: 'desktop_web_probe',
    displayName: '本机网页探测与存证',
    description: '通过商家本地指纹浏览器打开指定网页提取正文并留存全页截图',
    parameters: WebProbeInputSchema,
    requiredPermission: 'desktop.operate',
    isReadOnly: true, // 显式声明只读，946 无人值守主动巡检通过 isAllowedInUnattendedReadOnlyMode 放行
    isWriteExternal: false,
    hitlLevel: 'L1_AUTO',
    executionMode: 'ASYNC_HANDS',
    recoveryPolicy: 'SAFE_RETRY',
    defaultTimeoutMs: ONLINE_WAIT_TIMEOUT_MS,
    meterKey: null,
    async execute(ctx, args, _signal, execCtx): Promise<AsyncHandsDispatchMarker> {
      if (!execCtx?.executionId || !execCtx.turnId) {
        throw AppError.internal('缺少异步执行上下文，无法提交桌面端探测任务');
      }
      // 依赖 ToolExecuteContext.isHeadless（tool-plane.ts:323 透传）区分实时工作台与 946 无人值守托管
      const allowOfflineQueue = Boolean(execCtx.isHeadless);
      const dispatchRes = await deps.desktopDispatcher.dispatchOrQueueProbe(ctx, {
        executionId: execCtx.executionId,
        turnId: execCtx.turnId,
        slotId: args.slotId,
        url: args.url,
        allowOfflineQueue,
      });
      return {
        __asyncDispatched: true,
        externalJobId: dispatchRes.desktopExecutionId,
        billingHoldId: null,
        timeoutMs: dispatchRes.queuedOffline ? OFFLINE_WAIT_TIMEOUT_MS : ONLINE_WAIT_TIMEOUT_MS,
        ...(dispatchRes.queuedOffline ? { evidenceRefs: { desktopOfflineQueued: true, desktopExecutionId: dispatchRes.desktopExecutionId } } : {}),
        a2uiCard: buildDesktopExecutionCard({
          executionId: execCtx.executionId,
          actionCode: 'web.probe',
          lifecycle: dispatchRes.queuedOffline ? 'QUEUED_OFFLINE' : 'RUNNING',
          taskTitle: args.taskTitle ?? `探测网页：${args.url}`,
          deviceName: dispatchRes.deviceName,
          slotLabel: dispatchRes.slotLabel,
          storeName: dispatchRes.storeName,
        }),
      };
    },
  };

  const desktopZhihuArticleTool: ToolSpec<typeof ZhihuArticleInputSchema> = {
    name: 'desktop_zhihu_article',
    displayName: '知乎图文草稿/发布',
    description: '通过商家本地桌面执行端将合规图文保存至知乎草稿箱或直接发布',
    parameters: ZhihuArticleInputSchema,
    requiredPermission: 'desktop.operate', // 整包前置剪枝：store_operator 不可见
    isReadOnly: false,
    isWriteExternal: true,
    hitlLevel: 'L2_INLINE_CONFIRM', // 严格对齐 HITL_LEVELS 枚举
    actionType: 'desktop.zhihu_article', // 对齐 agent-hitl.service.ts cardKind='desktop_execution' 映射
    executionMode: 'ASYNC_HANDS',
    recoveryPolicy: 'VERIFY_BEFORE_RETRY',
    defaultTimeoutMs: ONLINE_WAIT_TIMEOUT_MS,
    meterKey: null, // 桌面端动作走 PLATFORM_ABSORBED（0 扣分，ToolPlane 跳过 Hold/Commit）

    async verifyHandler(ctx, input) {
      return mapHandsQueryToVerifyResult(await deps.handsDispatcher.queryExecution(ctx, input.executionId));
    },

    async beforeHitlGuard(ctx, args) {
      // 1. 复核发布权限（store_manager / tenant_owner 具备 content.publish）
      assertPermission(ctx, 'content.publish');

      // 2. 980 合规闸门强前置（早于 L2 HITL 确认卡，走 GENERAL + scene 口径）
      const compliance = await deps.complianceGuard.checkFields(ctx, {
        channel: 'GENERAL',
        scene: args.mode === 'PUBLISH' ? 'public_publish' : 'internal_draft',
        fields: { title: args.title, body: args.bodyMarkdown },
      });
      if (compliance.decision === 'BLOCK') {
        const words = [...new Set(compliance.fields.flatMap((f) => f.hits).filter((h) => h.severity === 'BLOCK').map((h) => h.word))].slice(0, 5);
        throw AppError.complianceBlocked(
          words.length > 0 ? `内容包含违禁词「${words.join('、')}」，请调整后再试` : '内容触发广告法或平台合规拦截，请调整后再试',
          { compliance },
        );
      }

      // 3. 校验目标门店 ACTIVE 与知乎槽位权限
      await deps.desktopService.assertSlotAccessible(ctx, args.slotId);
    },

    async execute(ctx, args, _signal, execCtx): Promise<AsyncHandsDispatchMarker> {
      if (!execCtx?.executionId || !execCtx.turnId) {
        throw AppError.internal('缺少异步执行上下文，无法提交桌面端任务');
      }
      // 已过 L2 审批：二次复核门店/设备/权限（防审批等待期内撤权或冻店）；在线实时派发，离线入 24h 待领队列
      const dispatchRes = await deps.desktopDispatcher.dispatchOrQueueApproved(ctx, {
        executionId: execCtx.executionId,
        turnId: execCtx.turnId,
        slotId: args.slotId,
        actionCode: 'zhihu.article',
        args: { mode: args.mode, title: args.title, bodyMarkdown: args.bodyMarkdown, imageFileIds: args.imageFileIds },
      });
      const approvalId = execCtx.approvedHitlContext?.approvalId;
      const lifecycle = dispatchRes.queuedOffline ? 'QUEUED_OFFLINE' : 'RUNNING';
      const stepLabel = dispatchRes.queuedOffline ? '已入 24h 待领队列，电脑上线后自动执行' : '已下发至本地电脑，正在启动槽位';
      return {
        __asyncDispatched: true,
        externalJobId: dispatchRes.desktopExecutionId,
        billingHoldId: null,
        timeoutMs: dispatchRes.queuedOffline ? OFFLINE_WAIT_TIMEOUT_MS : ONLINE_WAIT_TIMEOUT_MS,
        ...(dispatchRes.queuedOffline ? { evidenceRefs: { desktopOfflineQueued: true, desktopExecutionId: dispatchRes.desktopExecutionId } } : {}),
        ...(approvalId
          ? {
              cardStateUpdate: {
                cardKind: 'desktop_execution',
                refId: approvalId,
                status: lifecycle,
                desktopPatch: { executionId: execCtx.executionId, lifecycle, stepLabel },
              },
            }
          : {
              a2uiCard: buildDesktopExecutionCard({
                executionId: execCtx.executionId,
                actionCode: 'zhihu.article',
                publishMode: args.mode,
                lifecycle,
                taskTitle: args.title,
                deviceName: dispatchRes.deviceName,
                slotLabel: dispatchRes.slotLabel,
                storeName: dispatchRes.storeName,
                stepLabel,
              }),
            }),
      };
    },
  };

  return {
    packCode: 'open_desktop',
    displayName: '本地桌面执行端',
    description: '通过商家本地电脑指纹浏览器执行网页探测存证与知乎图文草稿/发布',
    executionMode: 'async_hands', // 纯净 async_hands 包（desktop_list_slots 挂在 sys_overview）
    preload: false,
    requiredPermissions: ['workspace.chat', 'desktop.operate'],
    minPlanCode: 'TRIAL',
    usageGuide: '当需要本机网页探测或知乎发布时先调用 desktop_list_slots 核对可用槽位，再按需加载本包调用对应工具。',
    tools: [desktopWebProbeTool, desktopZhihuArticleTool],
  };
}

/** 构造 L2 知乎发布自定义 HITL 确认卡构建器（与 open-media.pack.ts 同模式，输出 desktop_execution 确认卡） */
export function createOpenDesktopCardBuilders(
  deps: Pick<CreateOpenDesktopPackDeps, 'desktopService'>,
): ReadonlyArray<readonly [string, HitlCustomCardBuilder]> {
  const zhihuBuilder: HitlCustomCardBuilder = async (ctx, input) => {
    const parsed = ZhihuArticleInputSchema.safeParse(input.args);
    const slotInfo = parsed.success ? await deps.desktopService.getSlotDisplayMeta(ctx, parsed.data.slotId) : null;
    return buildDesktopExecutionCard({
      approvalId: input.approvalId,
      actionCode: 'zhihu.article',
      publishMode: parsed.success ? parsed.data.mode : 'DRAFT',
      lifecycle: 'AWAITING_CONFIRM',
      taskTitle: parsed.success ? parsed.data.title : '知乎图文发布',
      deviceName: slotInfo?.deviceName ?? '本地电脑',
      slotLabel: slotInfo?.accountLabel ?? '知乎账号槽位',
      storeName: slotInfo?.storeName,
      compliancePassed: true,
      canDecide: true,
    });
  };
  return [['desktop_zhihu_article', zhihuBuilder]];
}
```

---

## 5. `DesktopActionDriver` 插件规范与 `zhihu.article` 骨架

> 拟新增：`apps/desktop-agent/src/drivers/types.ts`、`apps/desktop-agent/src/drivers/zhihu-article.driver.ts`
> 审查重点：预留 `DEVICE_LOCAL` 作用域；截图采用 PNG → JPEG 阶梯降质（`nativeImage.toJPEG`，零不存在的 `toWebP`）+ `presign` / `confirmUpload` 闭环；`AbortSignal` 主动 `page.close()` 保障秒级急停；严禁任何滑块/验证码破解。

```ts
// [设计示意] apps/desktop-agent/src/drivers/types.ts
import type { BrowserContext, Page } from 'playwright-core';

export type DesktopActionScope = 'BROWSER_SLOT' | 'DEVICE_LOCAL';

export type ScreenshotCompressor = (
  pngBuffer: Buffer,
  maxBytes: number,
) => Promise<{ readonly buffer: Buffer; readonly mimeType: 'image/png' | 'image/jpeg' }>;

export interface DesktopDriverContext {
  readonly executionId: string;
  readonly idempotencyKey: string;
  readonly slotId?: string; // DEVICE_LOCAL 场景可空
  readonly signal: AbortSignal; // 触发 abort 时引擎立即执行 page.close() 秒级中断
  readonly page?: Page; // BROWSER_SLOT 动作由引擎注入独立持久化槽位页面
  readonly browserContext?: BrowserContext;
  reportProgress(stage: 'RUNNING' | 'NEED_HUMAN', stepLabel: string): Promise<void>;
  /** 检测到登录过期/滑块/短信验证时调用：弹出窗口、上报 NEED_HUMAN 并挂起等待运营点击「继续」或超时 */
  requestHumanTakeover(reason: 'LOGIN_EXPIRED' | 'CAPTCHA_REQUIRED' | 'SMS_REQUIRED', hint: string): Promise<'RESUMED' | 'ABORTED' | 'TIMEOUT'>;
  /** 下载 COS 素材至本机临时目录（任务结束后引擎在 finally 统一清理） */
  downloadCosAsset(presignedUrl: string, ext: string): Promise<string>;
  /**
   * 全页截图并完成 993 存证闭环：
   * 1) page.screenshot({ fullPage: true, type: 'png' })；
   * 2) 若 > 10MB，用 Electron nativeImage.createFromBuffer(buf).toJPEG(85 -> 70) + resize({ width }) 阶梯压缩至 <= 10MB；
   * 3) 调用 POST /api/v1/public/desktop/evidence/presign -> PUT COS -> POST /api/v1/public/desktop/evidence/confirm 置 CONFIRMED。
   */
  captureAndUploadEvidence(label: string): Promise<{ readonly fileId: string; readonly mimeType: 'image/png' | 'image/jpeg'; readonly bytes: number }>;
}

export interface DesktopActionDriver<TArgs = Record<string, unknown>, TOutput = Record<string, unknown>> {
  readonly actionCode: string;
  readonly scope: DesktopActionScope;
  execute(ctx: DesktopDriverContext, args: TArgs): Promise<{
    readonly summary: string;
    readonly data: TOutput;
    readonly evidenceFileIds: readonly string[];
  }>;
}
```

```ts
// [设计示意] apps/desktop-agent/src/drivers/zhihu-article.driver.ts（关键人工接管、急停与双模式逻辑）
export const zhihuArticleDriver: DesktopActionDriver<ZhihuArticleArgs, { articleUrl: string; mode: 'DRAFT' | 'PUBLISH' }> = {
  actionCode: 'zhihu.article',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    const page = ctx.page!;
    const onAbort = () => { void page.close().catch(() => {}); };
    ctx.signal.addEventListener('abort', onAbort, { once: true });

    try {
      await ctx.reportProgress('RUNNING', '正在打开知乎写作页');
      await page.goto('https://zhuanlan.zhihu.com/write', { waitUntil: 'domcontentloaded', timeout: 30_000 });

      // 1. 登录态与风控检测循环（严禁破解，命中即唤人接管）
      while (await detectLoginOrCaptcha(page)) {
        const reason = (await isLoginPage(page)) ? 'LOGIN_EXPIRED' : 'CAPTCHA_REQUIRED';
        const decision = await ctx.requestHumanTakeover(reason, '请在弹出的浏览器窗口中完成知乎登录或安全验证，完成后点击「继续执行」');
        if (decision !== 'RESUMED') {
          throw new Error(decision === 'TIMEOUT' ? 'DESKTOP_HUMAN_TAKEOVER_TIMEOUT' : 'DESKTOP_HUMAN_TAKEOVER_ABORTED');
        }
        await page.waitForLoadState('domcontentloaded');
      }

      // 2. 拟人节奏填充标题、正文与 COS 插图（随机停顿 120~380ms，支持 AbortSignal 中断）
      await ctx.reportProgress('RUNNING', '正在填充文章标题与正文');
      await fillHumanLike(page, '[placeholder*="请输入标题"]', args.title, ctx.signal);
      await fillHumanLike(page, '[contenteditable="true"]', args.bodyMarkdown, ctx.signal);

      // 3. DRAFT / PUBLISH 双模式收口
      if (args.mode === 'PUBLISH') {
        await ctx.reportProgress('RUNNING', '正在提交发布知乎文章');
        await page.getByRole('button', { name: '发布' }).click();
      } else {
        await ctx.reportProgress('RUNNING', '正在等待知乎草稿箱自动保存');
        await page.getByText(/已保存|草稿已保存/).waitFor({ timeout: 20_000 });
      }

      const evidence = await ctx.captureAndUploadEvidence(args.mode === 'PUBLISH' ? 'zhihu_published' : 'zhihu_draft');
      return {
        summary: args.mode === 'PUBLISH' ? '知乎文章已发布并完成全页存证' : '知乎图文已保存至草稿箱并完成存证',
        data: { articleUrl: page.url(), mode: args.mode },
        evidenceFileIds: [evidence.fileId],
      };
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
    }
  },
};
```

---

## 6. A2UI 单卡契约与五类动作边界

> 拟修改：`packages/shared/src/a2ui-actions.ts`、`packages/shared/src/a2ui-catalog.ts`、`packages/shared/src/agent-durable.ts`
> 拟新增：`packages/ui/src/ai/desktop-execution-card.tsx`
> 审查重点：`.strict()` 严格校验、`executionId` 可选、`FileIdSchema`、`isSafeExternalHttpUrl` 校验、`adapter.resolveMediaUrl`（过门禁 U8）、零第 6 类动作、零抽屉。

```ts
// [设计示意] packages/shared/src/a2ui-actions.ts（增量登记）
export const A2UI_DIRECT_API_KEYS = [
  // ...既有 14 个键
  'desktop.cancel_execution', // 935 新增：中止在途或排队中的桌面端任务
] as const;

// [设计示意] packages/shared/src/a2ui-catalog.ts（增量登记 desktop_execution 单卡 Schema）
export const DesktopExecutionCardPropsSchema = z
  .object({
    executionId: z.string().min(1).optional(), // L2 审批前允许缺省，审批通过派发后经 desktopPatch 回填
    approvalId: z.string().min(1).optional(),
    lifecycle: z.enum(['AWAITING_CONFIRM', 'QUEUED_OFFLINE', 'RUNNING', 'NEED_HUMAN', 'COMPLETED', 'FAILED', 'CANCELLED']),
    actionCode: z.enum(['web.probe', 'zhihu.article']),
    publishMode: z.enum(['DRAFT', 'PUBLISH']).optional(),
    taskTitle: z.string().min(1).max(160),
    deviceName: z.string().min(1).max(80), // 强制可读名称，不裸露 ID
    slotLabel: z.string().min(1).max(80),
    storeName: z.string().min(1).max(80).optional(),
    compliancePassed: z.boolean().optional(),
    stepLabel: z.string().max(120).optional(),
    summary: z.string().max(1000).optional(),
    evidenceFileId: FileIdSchema.optional(), // 组件内经 adapter.resolveMediaUrl 解析，严禁直调网络（门禁 U8）
    externalUrl: z
      .string()
      .refine((v) => isSafeExternalHttpUrl(v), { message: '仅允许安全的 http/https 外链' })
      .optional(),
    offlineBlocked: z.boolean().optional(),
    canDecide: z.boolean().optional(),
    cannotDecideReason: z.string().max(160).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(), // 对齐 agent-hitl.service.ts 审批回放对象形态
    errorMessage: z.string().max(300).optional(),
  })
  .strict();
```
