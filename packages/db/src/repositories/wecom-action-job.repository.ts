import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import {
  IdFactory,
  type StoreId,
  type TenantId,
  type WecomActionJobId,
  type WecomActionJobKind,
  type WecomActionJobStatus,
  type WecomConnectionId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { tenantWhere } from '../tenant-scope.js';
import { wecomActionJobs, type WecomActionJobRow } from '../schema/wecom.js';

export interface ScannedWecomActionJobRow {
  readonly id: WecomActionJobId;
  readonly tenantId: TenantId;
  readonly connectionId: WecomConnectionId;
  readonly kind: WecomActionJobKind;
  readonly status: WecomActionJobStatus;
  readonly expiresAt: Date | null;
}

/** 企微持久任务与不可变回执仓储（WELCOME / INGEST / TAG / ENRICH / CONFIG_RECEIPT） */
export const wecomActionJobRepository = {
  /** 幂等登记持久任务；若同 (tenantId, connectionId, kind, idempotencyKey) 已存在则返回原记录 */
  async createOrGet(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly storeId?: StoreId | null;
      readonly subjectId: string;
      readonly kind: WecomActionJobKind;
      readonly sourceSeq?: number;
      readonly idempotencyKey: string;
      readonly status?: WecomActionJobStatus;
      readonly snapshotCipher?: string | null;
      readonly expiresAt?: Date | null;
      readonly nextRunAt?: Date;
    },
  ): Promise<{ readonly row: WecomActionJobRow; readonly created: boolean }> {
    const inserted = await tx
      .insert(wecomActionJobs)
      .values({
        id: IdFactory.wecomActionJob(),
        tenantId,
        connectionId: input.connectionId,
        storeId: input.storeId ?? null,
        subjectId: input.subjectId,
        kind: input.kind,
        sourceSeq: input.sourceSeq ?? 0,
        idempotencyKey: input.idempotencyKey,
        status: input.status ?? 'PENDING',
        snapshotCipher: input.snapshotCipher ?? null,
        expiresAt: input.expiresAt ?? null,
        nextRunAt: input.nextRunAt ?? new Date(),
      })
      .onConflictDoNothing()
      .returning();

    if (inserted[0]) {
      return { row: inserted[0], created: true };
    }

    const [existing] = await tx
      .select()
      .from(wecomActionJobs)
      .where(
        tenantWhere(
          wecomActionJobs,
          tenantId,
          eq(wecomActionJobs.connectionId, input.connectionId),
          eq(wecomActionJobs.kind, input.kind),
          eq(wecomActionJobs.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1);
    return { row: existing!, created: false };
  },

  async findById(
    tx: TenantTx,
    tenantId: TenantId,
    jobId: WecomActionJobId,
  ): Promise<WecomActionJobRow | null> {
    const [row] = await tx
      .select()
      .from(wecomActionJobs)
      .where(tenantWhere(wecomActionJobs, tenantId, eq(wecomActionJobs.id, jobId)))
      .limit(1);
    return row ?? null;
  },

  async findByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    kind: WecomActionJobKind,
    idempotencyKey: string,
  ): Promise<WecomActionJobRow | null> {
    const [row] = await tx
      .select()
      .from(wecomActionJobs)
      .where(
        tenantWhere(
          wecomActionJobs,
          tenantId,
          eq(wecomActionJobs.connectionId, connectionId),
          eq(wecomActionJobs.kind, kind),
          eq(wecomActionJobs.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  /** 四列精准命中 uq_wecom_action_jobs_conn_kind_idem 唯一索引并加行锁（P1-4B / P2-5B） */
  async lockByIdempotencyKeyForUpdate(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    kind: WecomActionJobKind,
    idempotencyKey: string,
  ): Promise<WecomActionJobRow | null> {
    const [row] = await tx
      .select()
      .from(wecomActionJobs)
      .where(
        tenantWhere(
          wecomActionJobs,
          tenantId,
          eq(wecomActionJobs.connectionId, connectionId),
          eq(wecomActionJobs.kind, kind),
          eq(wecomActionJobs.idempotencyKey, idempotencyKey),
        ),
      )
      .for('update')
      .limit(1);
    return row ?? null;
  },

  /** CAS 领取持久任务（校验状态、租约到期并递增 attempts） */
  async claimLeaseAtomically(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly jobId: WecomActionJobId;
      readonly allowedStatuses: readonly WecomActionJobStatus[];
      readonly nextStatus: WecomActionJobStatus;
      readonly leaseToken: string;
      readonly leaseMs: number;
      readonly now: Date;
    },
  ): Promise<WecomActionJobRow | null> {
    const leaseUntil = new Date(input.now.getTime() + input.leaseMs);
    const [row] = await tx
      .update(wecomActionJobs)
      .set({
        status: input.nextStatus,
        leaseToken: input.leaseToken,
        leaseUntil,
        attempts: sql`${wecomActionJobs.attempts} + 1`,
        updatedAt: input.now,
      })
      .where(
        tenantWhere(
          wecomActionJobs,
          tenantId,
          eq(wecomActionJobs.id, input.jobId),
          inArray(wecomActionJobs.status, [...input.allowedStatuses]),
          or(isNull(wecomActionJobs.leaseUntil), lte(wecomActionJobs.leaseUntil, input.now))!,
        ),
      )
      .returning();
    return row ?? null;
  },

  /** 完成、跳过、失败或清除短期密文快照 */
  async updateStatus(
    tx: TenantTx,
    tenantId: TenantId,
    jobId: WecomActionJobId,
    patch: {
      readonly status: WecomActionJobStatus;
      readonly expectedLeaseToken?: string;
      readonly snapshotCipher?: string | null;
      readonly nextRunAt?: Date;
      readonly lastErrorCode?: string | null;
      readonly clearLease?: boolean;
    },
  ): Promise<WecomActionJobRow | null> {
    const conds = [eq(wecomActionJobs.id, jobId)];
    if (patch.expectedLeaseToken) {
      conds.push(eq(wecomActionJobs.leaseToken, patch.expectedLeaseToken));
    }
    const [row] = await tx
      .update(wecomActionJobs)
      .set({
        status: patch.status,
        ...(patch.snapshotCipher !== undefined ? { snapshotCipher: patch.snapshotCipher } : {}),
        ...(patch.nextRunAt !== undefined ? { nextRunAt: patch.nextRunAt } : {}),
        ...(patch.lastErrorCode !== undefined ? { lastErrorCode: patch.lastErrorCode } : {}),
        ...(patch.clearLease ? { leaseToken: null, leaseUntil: null } : {}),
        updatedAt: new Date(),
      })
      .where(tenantWhere(wecomActionJobs, tenantId, ...conds))
      .returning();
    return row ?? null;
  },

  /** 将同主体的 WAIT_SETTLE / WAIT_FRIEND 任务唤醒为 READY */
  async wakeBySubject(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly subjectId: string;
      readonly kind: WecomActionJobKind;
      readonly fromStatus: WecomActionJobStatus;
      readonly sourceSeq?: number;
    },
  ): Promise<WecomActionJobRow[]> {
    const conds = [
      eq(wecomActionJobs.connectionId, input.connectionId),
      eq(wecomActionJobs.subjectId, input.subjectId),
      eq(wecomActionJobs.kind, input.kind),
      eq(wecomActionJobs.status, input.fromStatus),
    ];
    if (input.sourceSeq !== undefined) {
      conds.push(eq(wecomActionJobs.sourceSeq, input.sourceSeq));
    }
    return tx
      .update(wecomActionJobs)
      .set({ status: 'READY', nextRunAt: new Date(), updatedAt: new Date() })
      .where(tenantWhere(wecomActionJobs, tenantId, ...conds))
      .returning();
  },

  async hasNewerJobForSubject(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly subjectId: string;
      readonly kind: WecomActionJobKind;
      readonly afterSourceSeq: number;
    },
  ): Promise<boolean> {
    const [row] = await tx
      .select({ id: wecomActionJobs.id })
      .from(wecomActionJobs)
      .where(
        tenantWhere(
          wecomActionJobs,
          tenantId,
          eq(wecomActionJobs.connectionId, input.connectionId),
          eq(wecomActionJobs.subjectId, input.subjectId),
          eq(wecomActionJobs.kind, input.kind),
          gt(wecomActionJobs.sourceSeq, input.afterSourceSeq),
        ),
      )
      .limit(1);
    return Boolean(row);
  },

  /** 批量过期已超过 20 秒窗口的 WELCOME 任务（防扫表饥饿，P1-7） */
  async expireOverdueWelcomeJobsPlatform(tx: PlatformTx, now: Date): Promise<number> {
    const rows = await tx
      .update(wecomActionJobs)
      .set({
        status: 'EXPIRED',
        snapshotCipher: null,
        leaseToken: null,
        leaseUntil: null,
        lastErrorCode: 'WELCOME_CODE_EXPIRED',
        updatedAt: now,
      })
      .where(
        and(
          eq(wecomActionJobs.kind, 'WELCOME'),
          inArray(wecomActionJobs.status, ['PENDING', 'READY']),
          isNotNull(wecomActionJobs.expiresAt),
          lte(wecomActionJobs.expiresAt, now),
        ),
      )
      .returning({ id: wecomActionJobs.id });
    return rows.length;
  },

  /**
   * 恢复租约过期的僵死任务（P0-9 / 规则 09）：
   * - WELCOME 过期 SENDING -> UNKNOWN（禁止重发防双发欢迎语）；
   * - INGEST / TAG 过期 SENDING/INVOKING -> READY 重领；
   * - ENRICH 过期 INVOKING：已有 snapshotCipher（已结算快照）-> READY 续跑，否则 -> UNKNOWN 交对账。
   */
  async recoverExpiredLeasesPlatform(
    tx: PlatformTx,
    now: Date,
  ): Promise<{ readonly welcomeMarkedUnknown: number; readonly enrichMarkedUnknown: number; readonly resetToReady: number }> {
    const welcomeRows = await tx
      .update(wecomActionJobs)
      .set({
        status: 'UNKNOWN',
        snapshotCipher: null,
        leaseToken: null,
        leaseUntil: null,
        lastErrorCode: 'WELCOME_LEASE_EXPIRED_UNKNOWN',
        updatedAt: now,
      })
      .where(
        and(
          eq(wecomActionJobs.kind, 'WELCOME'),
          eq(wecomActionJobs.status, 'SENDING'),
          isNotNull(wecomActionJobs.leaseUntil),
          lte(wecomActionJobs.leaseUntil, now),
        ),
      )
      .returning({ id: wecomActionJobs.id });

    const enrichUnknownRows = await tx
      .update(wecomActionJobs)
      .set({
        status: 'UNKNOWN',
        leaseToken: null,
        leaseUntil: null,
        lastErrorCode: 'ENRICH_LEASE_EXPIRED_UNKNOWN',
        updatedAt: now,
      })
      .where(
        and(
          eq(wecomActionJobs.kind, 'ENRICH'),
          eq(wecomActionJobs.status, 'INVOKING'),
          isNull(wecomActionJobs.snapshotCipher),
          isNotNull(wecomActionJobs.leaseUntil),
          lte(wecomActionJobs.leaseUntil, now),
        ),
      )
      .returning({ id: wecomActionJobs.id });

    const resetRows = await tx
      .update(wecomActionJobs)
      .set({
        status: 'READY',
        leaseToken: null,
        leaseUntil: null,
        nextRunAt: now,
        updatedAt: now,
      })
      .where(
        and(
          or(
            and(
              inArray(wecomActionJobs.kind, ['INGEST', 'TAG', 'FOLLOWUP_REMINDER']),
              inArray(wecomActionJobs.status, ['SENDING', 'INVOKING']),
            ),
            and(
              eq(wecomActionJobs.kind, 'ENRICH'),
              eq(wecomActionJobs.status, 'INVOKING'),
              isNotNull(wecomActionJobs.snapshotCipher),
            ),
          )!,
          isNotNull(wecomActionJobs.leaseUntil),
          lte(wecomActionJobs.leaseUntil, now),
        ),
      )
      .returning({ id: wecomActionJobs.id });

    return {
      welcomeMarkedUnknown: welcomeRows.length,
      enrichMarkedUnknown: enrichUnknownRows.length,
      resetToReady: resetRows.length,
    };
  },

  /** 推后已派发任务的 next_run_at，避免前 100 条积压导致第 101 条永久饥饿（P1-7） */
  async deferNextRunAtPlatform(
    tx: PlatformTx,
    ids: readonly WecomActionJobId[],
    nextRunAt: Date,
  ): Promise<void> {
    if (ids.length === 0) return;
    await tx
      .update(wecomActionJobs)
      .set({ nextRunAt, updatedAt: new Date() })
      .where(inArray(wecomActionJobs.id, [...ids]));
  },

  /** 跨租户最小列集扫描到期持久任务（强制 PlatformTx，按 kind 隔离，WELCOME 按 expiresAt 升序，LIMIT 100） */
  async scanDueJobsPlatform(
    tx: PlatformTx,
    input: {
      readonly kind: WecomActionJobKind;
      readonly statuses: readonly WecomActionJobStatus[];
      readonly now: Date;
      readonly limit?: number;
    },
  ): Promise<ScannedWecomActionJobRow[]> {
    return tx
      .select({
        id: wecomActionJobs.id,
        tenantId: wecomActionJobs.tenantId,
        connectionId: wecomActionJobs.connectionId,
        kind: wecomActionJobs.kind,
        status: wecomActionJobs.status,
        expiresAt: wecomActionJobs.expiresAt,
      })
      .from(wecomActionJobs)
      .where(
        and(
          eq(wecomActionJobs.kind, input.kind),
          inArray(wecomActionJobs.status, [...input.statuses]),
          lte(wecomActionJobs.nextRunAt, input.now),
          or(isNull(wecomActionJobs.leaseUntil), lte(wecomActionJobs.leaseUntil, input.now)),
        ),
      )
      .orderBy(
        input.kind === 'WELCOME' ? asc(wecomActionJobs.expiresAt) : asc(wecomActionJobs.nextRunAt),
        asc(wecomActionJobs.id),
      )
      .limit(input.limit ?? 100);
  },
};
