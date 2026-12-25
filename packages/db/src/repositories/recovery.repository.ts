import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNotNull, lt, ne } from 'drizzle-orm';
import {
  AppError, type RecoveryAction, type RecoveryCommand, type RecoveryList, type TenantId, type UserId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { recoveryCases as cases, recoveryEvents as events } from '../schema/recovery.js';
import { tenantWhere } from '../tenant-scope.js';

type Case = typeof cases.$inferSelect;
interface Discovery {
  kind: string;
  objectId: string;
  evidenceRef: string;
  ownerId: UserId;
  deadline: Date | null;
}

interface Review {
  caseId: string;
  round: number;
  revision: number;
  evidenceRef: string;
  idempotencyKey: string;
  action: 'VERIFIED' | 'REJECTED';
}

interface EventInput {
  action: RecoveryAction;
  key: string;
  digest: string;
  evidenceRef: string | null;
  actorId: UserId | null;
}

function digest(parts: readonly unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

async function append(tx: TenantTx, tenantId: TenantId, row: Case, input: EventInput) {
  const [event] = await tx.insert(events).values({
    id: randomUUID(), tenantId, caseId: row.id, round: row.round, revision: row.revision,
    action: input.action, idempotencyKey: input.key, digest: input.digest, actorId: input.actorId,
    evidenceRef: input.evidenceRef, ownerId: row.ownerId, status: row.status,
    createdAt: row.lastCheckedAt, notifyPending: true,
  }).returning();
  if (!event) throw AppError.conflict('案件事件写入失败');
  return event;
}

async function replay(tx: TenantTx, tenantId: TenantId, caseId: string, input: EventInput) {
  const [previous] = await tx.select().from(events).where(tenantWhere(events, tenantId,
    eq(events.caseId, caseId), eq(events.idempotencyKey, input.key)));
  if (previous && previous.digest !== input.digest) throw AppError.conflict('相同操作键对应不同请求');
  return previous;
}

async function change(tx: TenantTx, tenantId: TenantId, row: Case, patch: Partial<Pick<Case,
  'round' | 'ownerId' | 'status' | 'deadline' | 'lastCheckedAt'>>, event: EventInput) {
  const [updated] = await tx.update(cases).set({ ...patch, revision: row.revision + 1 })
    .where(tenantWhere(cases, tenantId, eq(cases.id, row.id), eq(cases.revision, row.revision)))
    .returning();
  if (!updated) throw AppError.conflict('案件已更新，请刷新');
  return append(tx, tenantId, updated, event);
}

// 同一业务对象只建一个案件。旧凭据重投必须先于复发判断，避免误开下一轮。
async function discover(tx: TenantTx, tenantId: TenantId, input: Discovery) {
  const { kind, objectId, evidenceRef, ownerId, deadline } = input;
  const now = new Date();
  const event: EventInput = {
    action: 'DISCOVER', key: 'discover:' + evidenceRef, digest: digest([kind, objectId, evidenceRef]),
    evidenceRef, actorId: null,
  };
  const [created] = await tx.insert(cases).values({
    id: randomUUID(), tenantId, kind, objectId, ownerId, deadline, status: 'OPEN',
    firstSeenAt: now, lastCheckedAt: now, round: 1, revision: 1,
  }).onConflictDoNothing().returning();
  if (created) return append(tx, tenantId, created, event);
  const [row] = await tx.select().from(cases).where(tenantWhere(cases, tenantId,
    eq(cases.kind, kind), eq(cases.objectId, objectId))).for('update');
  if (!row) throw AppError.conflict('案件不存在');
  const old = await replay(tx, tenantId, row.id, event);
  if (old) return old;
  const reopen = row.status === 'CLOSED';
  return change(tx, tenantId, row, {
    lastCheckedAt: new Date(),
    ...(reopen ? { ownerId, deadline, round: row.round + 1, status: 'OPEN' } : {}),
  }, event);
}

async function apply(tx: TenantTx, tenantId: TenantId, cmd: RecoveryCommand | Review, actorId: UserId | null) {
  const [row] = await tx.select().from(cases)
    .where(tenantWhere(cases, tenantId, eq(cases.id, cmd.caseId))).for('update');
  if (!row) throw AppError.conflict('案件不存在');
  const event: EventInput = {
    action: cmd.action, actorId, key: 'action:' + cmd.idempotencyKey,
    evidenceRef: cmd.action === 'ASSIGN' ? null : cmd.evidenceRef,
    digest: digest([actorId, cmd.action, cmd.revision, cmd.round, cmd.action === 'ASSIGN' ? cmd.ownerId : cmd.evidenceRef]),
  };
  const old = await replay(tx, tenantId, row.id, event);
  if (old) return old;
  if (row.status === 'CLOSED' || cmd.round !== row.round || cmd.revision !== row.revision) {
    throw AppError.conflict('案件已更新，请刷新');
  }
  if (cmd.action === 'ASSIGN') {
    // 复核期间保留原版本，避免改派使在途核验结果失效。
    if (row.status === 'REVIEW') throw AppError.conflict('案件复核中，暂不可改派');
    return change(tx, tenantId, row, { status: 'ASSIGNED', ownerId: cmd.ownerId }, event);
  }
  if (cmd.action === 'REQUEST_REVIEW') {
    if (row.status === 'REVIEW') throw AppError.conflict('案件已在复核中');
    return change(tx, tenantId, row, { status: 'REVIEW' }, event);
  }
  if (row.status !== 'REVIEW') throw AppError.conflict('案件尚未发起复核');
  return change(tx, tenantId, row, {
    lastCheckedAt: new Date(), status: cmd.action === 'VERIFIED' ? 'CLOSED' : 'ASSIGNED',
  }, event);
}

export const recoveryRepository = {
  discover,
  async command(tx: TenantTx, tenantId: TenantId, cmd: RecoveryCommand, actorId: UserId) {
    if (cmd.tenantId !== tenantId) throw AppError.conflict('案件租户不匹配');
    return apply(tx, tenantId, cmd, actorId);
  },
  review(tx: TenantTx, tenantId: TenantId, result: Review) {
    return apply(tx, tenantId, result, null);
  },
  listPlatform(tx: PlatformTx, query: RecoveryList) {
    const status = query.status ? eq(cases.status, query.status) : ne(cases.status, 'CLOSED');
    return tx.select().from(cases)
      .where(query.tenantId ? tenantWhere(cases, query.tenantId, status) : status)
      .orderBy(asc(cases.deadline), asc(cases.firstSeenAt), asc(cases.id)).limit(query.limit).offset(query.offset);
  },
  listReviewingPlatform(tx: PlatformTx, limit = 100) {
    return tx.select().from(cases).where(eq(cases.status, 'REVIEW'))
      .orderBy(asc(cases.lastCheckedAt), asc(cases.id)).limit(limit);
  },
  listOverduePlatform(tx: PlatformTx, now: Date, limit = 100) {
    return tx.select().from(cases).where(and(
      inArray(cases.status, ['OPEN', 'ASSIGNED']),
      isNotNull(cases.deadline),
      lt(cases.deadline, now),
    )).orderBy(asc(cases.deadline)).limit(limit);
  },
  async escalate(tx: TenantTx, tenantId: TenantId, caseId: string) {
    const [row] = await tx.select().from(cases).where(tenantWhere(cases, tenantId, eq(cases.id, caseId))).for('update');
    if (!row || row.status === 'CLOSED' || row.status === 'REVIEW') return null;
    const event: EventInput = {
      action: 'ESCALATE',
      key: `escalate:${row.id}:r${row.round}`,
      digest: digest(['ESCALATE', row.id, row.round]),
      evidenceRef: `deadline:${row.deadline?.toISOString() ?? ''}`,
      actorId: null,
    };
    const old = await replay(tx, tenantId, row.id, event);
    if (old) return old;
    return change(tx, tenantId, row, { status: 'ASSIGNED', lastCheckedAt: new Date() }, event);
  },
  listNotifyPendingPlatform(tx: PlatformTx, limit = 100) {
    return tx.select().from(events).where(eq(events.notifyPending, true)).orderBy(asc(events.createdAt)).limit(limit);
  },
  async markNotified(tx: TenantTx, tenantId: TenantId, eventId: string) {
    await tx.update(events).set({ notifyPending: false }).where(tenantWhere(
      events, tenantId, eq(events.id, eventId), eq(events.notifyPending, true),
    ));
  },
  /** 租户侧：按对象 ID 与异常类别查找尚未进入 REVIEW/CLOSED 的活跃案件（供管理端裁决自动联动 REQUEST_REVIEW） */
  listOpenByObjectAndKinds(tx: TenantTx, tenantId: TenantId, objectId: string, kinds: readonly string[]) {
    if (kinds.length === 0) return Promise.resolve([]);
    return tx
      .select()
      .from(cases)
      .where(
        tenantWhere(
          cases,
          tenantId,
          eq(cases.objectId, objectId),
          inArray(cases.kind, [...kinds]),
          inArray(cases.status, ['OPEN', 'ASSIGNED']),
        ),
      );
  },
  history(tx: TenantTx, tenantId: TenantId, caseId: string) {
    return tx.select().from(events).where(tenantWhere(events, tenantId, eq(events.caseId, caseId)))
      .orderBy(asc(events.revision));
  },
  async lockByIdKindAndObject(
    tx: TenantTx,
    tenantId: TenantId,
    caseId: string,
    kind: string,
    objectId: string,
  ): Promise<Case | null> {
    const [row] = await tx
      .select()
      .from(cases)
      .where(
        tenantWhere(
          cases,
          tenantId,
          eq(cases.id, caseId),
          eq(cases.kind, kind),
          eq(cases.objectId, objectId),
        ),
      )
      .for('update')
      .limit(1);
    return row ?? null;
  },
};
