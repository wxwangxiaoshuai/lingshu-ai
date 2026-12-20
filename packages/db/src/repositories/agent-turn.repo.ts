import { LeaseError } from '@lingshu/shared';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type {
  AgentThreadId,
  AgentTurnId,
  AgentTurnStatus,
  SessionId,
  TenantId,
  WaitKind,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentLedgerEntries, agentTurns, type AgentTurnRow } from '../schema/agent-durable.js';
import { agentTurnControlOps, type ResumeTurnTxResult, type TurnControlSnapshot } from './agent-turn-control.repo.js';
import { findTurnByClientRequestId, intakeTurnMessage, type IntakeMessageInput } from './agent-turn-intake.repo.js';
import { isPlaceholderTurn } from './agent-turn-intent.js';
import { recordCreditBlockedExchange, type CreditBlockedExchangeInput } from './agent-turn-credit-block.repo.js';

export type { AgentTurnRow, CreditBlockedExchangeInput, IntakeMessageInput, ResumeTurnTxResult, TurnControlSnapshot };

export interface WorkerCapabilitySpec {
  readonly agentCode: string;
  readonly minStateSchemaVersion: number;
  readonly maxStateSchemaVersion: number;
}

export type ClaimTurnOutcome =
  | { readonly outcome: 'NONE' }
  | { readonly outcome: 'POISON_FAILED'; readonly turn: AgentTurnRow }
  | { readonly outcome: 'CLAIMED'; readonly turn: AgentTurnRow; readonly isTakeover: boolean };

interface CandidateTurnRawRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly status: AgentTurnStatus;
  readonly retry_count: number;
  readonly max_retries: number;
}

const ACTIVE_TURN_STATUSES: AgentTurnStatus[] = ['QUEUED', 'RUNNING', 'WAITING', 'PAUSED', 'CANCELLING'];
const IN_FLIGHT_TURN_STATUSES: AgentTurnStatus[] = ['RUNNING', 'WAITING', 'PAUSED', 'CANCELLING'];

export const agentTurnRepository = {
  /** 在已锁定 Thread 的租户事务内受理新消息（幂等 + 工作台独立排队 / 私域防抖合并） */
  intakeMessage: intakeTurnMessage,
  findTurnByClientRequestId,
  isPlaceholderTurn,
  /** 积分不足：写入已完成回执，供历史回放，不进入执行队列 */
  recordCreditBlockedExchange,
  ...agentTurnControlOps,

  /**
   * 跨租户认领下一条可执行或租约过期的 Turn（强制 PlatformTx，符合门禁 T2）：
   * 1. 仅匹配 QUEUED 且 scheduled_at <= NOW()，或 RUNNING 且 lease_expires_at < NOW()；
   * 2. 排除同 Thread 存在更早 queue_order 的未终结 Turn（保证同 Thread 严格串行）；
   * 3. 过滤当前 Worker 兼容的 (agent_code, state_schema_version)；
   * 4. FOR UPDATE OF t SKIP LOCKED 保证高并发零重复认领；
   * 5. 过期接管且 retry_count >= max_retries 时直接置 FAILED(TURN_MAX_RETRIES_EXCEEDED)。
   */
  async claimNextRunnableTurnPlatform(
    tx: PlatformTx,
    input: {
      readonly workerId: string;
      readonly leaseTtlMs: number;
      readonly capabilities: readonly WorkerCapabilitySpec[];
      readonly now?: Date;
    },
  ): Promise<ClaimTurnOutcome> {
    if (input.capabilities.length === 0) return { outcome: 'NONE' };

    const now = input.now ?? new Date();
    const leaseUntil = new Date(now.getTime() + input.leaseTtlMs);
    const nowIso = now.toISOString();
    const capJson = JSON.stringify(input.capabilities);

    const candidate = await tx.execute(sql`
      SELECT t.id, t.tenant_id, t.status, t.retry_count, t.max_retries
      FROM agent_turns t
      INNER JOIN agent_threads th
        ON th.tenant_id = t.tenant_id AND th.id = t.thread_id
      WHERE (
        (t.status = 'QUEUED' AND t.scheduled_at <= ${nowIso}::timestamptz)
        OR (t.status = 'RUNNING' AND t.lease_expires_at < ${nowIso}::timestamptz)
      )
        AND NOT EXISTS (
          SELECT 1 FROM agent_turns prev
          WHERE prev.tenant_id = t.tenant_id
            AND prev.thread_id = t.thread_id
            AND prev.queue_order < t.queue_order
            AND prev.status IN ('QUEUED', 'RUNNING', 'WAITING', 'PAUSED', 'CANCELLING')
        )
        AND EXISTS (
          SELECT 1 FROM jsonb_to_recordset(${capJson}::jsonb)
            AS cap("agentCode" TEXT, "minStateSchemaVersion" INT, "maxStateSchemaVersion" INT)
          WHERE (cap."agentCode" = '*' OR cap."agentCode" = th.agent_code)
            AND th.state_schema_version BETWEEN cap."minStateSchemaVersion" AND cap."maxStateSchemaVersion"
        )
      ORDER BY
        CASE WHEN t.status = 'RUNNING' THEN 0 ELSE 1 END ASC,
        t.scheduled_at ASC,
        t.queue_order ASC
      LIMIT 1
      FOR UPDATE OF t SKIP LOCKED
    `);

    const raw = (candidate.rows as unknown as CandidateTurnRawRow[])[0];
    if (!raw) return { outcome: 'NONE' };

    const isTakeover = raw.status === 'RUNNING';
    if (isTakeover && Number(raw.retry_count) >= Number(raw.max_retries)) {
      const [failed] = await tx
        .update(agentTurns)
        .set({
          status: 'FAILED',
          errorCode: 'TURN_MAX_RETRIES_EXCEEDED',
          leaseOwner: null,
          leaseExpiresAt: null,
          finishedAt: now,
          updatedAt: now,
        })
        .where(and(eq(agentTurns.tenantId, raw.tenant_id), eq(agentTurns.id, raw.id)))
        .returning();
      return { outcome: 'POISON_FAILED', turn: failed! };
    }

    const [claimed] = await tx
      .update(agentTurns)
      .set({
        status: 'RUNNING',
        coalesceSealed: true,
        leaseOwner: input.workerId,
        leaseExpiresAt: leaseUntil,
        leaseFencingToken: sql`${agentTurns.leaseFencingToken} + 1`,
        retryCount: isTakeover ? sql`${agentTurns.retryCount} + 1` : agentTurns.retryCount,
        updatedAt: now,
      })
      .where(and(eq(agentTurns.tenantId, raw.tenant_id), eq(agentTurns.id, raw.id)))
      .returning();

    return { outcome: 'CLAIMED', turn: claimed!, isTakeover };
  },

  /** 10s 心跳续租（TenantTx，显式必填 tenantId + fencingToken 双重校验） */
  async renewTurnLease(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly turnId: AgentTurnId;
      readonly workerId: string;
      readonly fencingToken: number;
      readonly leaseTtlMs: number;
      readonly now?: Date;
    },
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();
    const nextExpiry = new Date(now.getTime() + input.leaseTtlMs);
    const updated = await scope
      .update(
        agentTurns,
        { leaseExpiresAt: nextExpiry, updatedAt: now },
        eq(agentTurns.id, input.turnId),
        eq(agentTurns.status, 'RUNNING'),
        eq(agentTurns.leaseOwner, input.workerId),
        eq(agentTurns.leaseFencingToken, input.fencingToken),
        sql`${agentTurns.leaseExpiresAt} > clock_timestamp()`,
      )
      .returning({ id: agentTurns.id });
    return updated.length === 1;
  },

  /** 事务内防脑裂 Fencing 校验（FOR SHARE 锁定当前 Turn 行直至本事务提交，消除 TOCTOU） */
  async assertFencingToken(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly turnId: AgentTurnId; readonly fencingToken: number; readonly workerId?: string },
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        agentTurns,
        eq(agentTurns.id, input.turnId),
        eq(agentTurns.leaseFencingToken, input.fencingToken),
        sql`${agentTurns.leaseExpiresAt} > clock_timestamp()`,
        eq(agentTurns.status, 'RUNNING'),
      )
      .for('share')
      .limit(1);
    if (!rows.length || (input.workerId && rows[0]?.leaseOwner !== input.workerId)) return false;
    // 行锁等待可能跨过租期，取得锁之后以数据库时钟重新核验。
    const valid = await scope.selectFrom(agentTurns, eq(agentTurns.id, input.turnId),
      sql`${agentTurns.leaseExpiresAt} > clock_timestamp()`).limit(1);
    return valid.length === 1;
  },

  /** 带 FencingToken 校验的 Turn 状态跃迁（终态或挂起时自动释放租约） */
  async transitionStatusFenced(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly turnId: AgentTurnId;
      readonly fencingToken: number;
      readonly targetStatus: Exclude<AgentTurnStatus, 'QUEUED' | 'RUNNING'>;
      readonly errorCode?: string | null;
      readonly now?: Date;
    },
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();
    const isTerminal =
      input.targetStatus === 'COMPLETED' ||
      input.targetStatus === 'CANCELLED' ||
      input.targetStatus === 'FAILED';
    const rows = await scope
      .update(
        agentTurns,
        {
          status: input.targetStatus,
          leaseOwner: null,
          leaseExpiresAt: null,
          ...(input.errorCode !== undefined ? { errorCode: input.errorCode } : {}),
          ...(isTerminal ? { finishedAt: now } : {}),
          updatedAt: now,
        },
        eq(agentTurns.id, input.turnId),
        eq(agentTurns.leaseFencingToken, input.fencingToken),
        sql`${agentTurns.leaseExpiresAt} > clock_timestamp()`,
        eq(agentTurns.status, 'RUNNING'),
      )
      .returning({ id: agentTurns.id });
    // 失权必须回滚整个事务，阻断后续线程、通知和账本写入。
    if (rows.length !== 1) throw new LeaseError('LEASE_LOST');
    return true;
  },

  async findById(tx: TenantTx, tenantId: TenantId, turnId: AgentTurnId): Promise<AgentTurnRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(agentTurns, eq(agentTurns.id, turnId)).limit(1);
    return rows[0] ?? null;
  },

  async listByThread(
    tx: TenantTx,
    tenantId: TenantId,
    threadId: AgentThreadId,
    limit = 50,
  ): Promise<AgentTurnRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(agentTurns, eq(agentTurns.threadId, threadId))
      .orderBy(desc(agentTurns.queueOrder))
      .limit(Math.max(1, Math.min(200, limit)));
  },

  /** 无头同步直跑专用：同事务原子认领刚创建的 Turn，推进 fencingToken 并封口，避免被后台 TurnPoller 双重拉取 */
  async claimForHeadlessExecution(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly turnId: AgentTurnId;
      readonly workerId: string;
      readonly leaseTtlMs: number;
      readonly now?: Date;
    },
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();
    const leaseUntil = new Date(now.getTime() + input.leaseTtlMs);
    const [claimed] = await scope
      .update(
        agentTurns,
        {
          status: 'RUNNING',
          coalesceSealed: true,
          leaseOwner: input.workerId,
          leaseExpiresAt: leaseUntil,
          leaseFencingToken: sql`${agentTurns.leaseFencingToken} + 1`,
          updatedAt: now,
        },
        eq(agentTurns.id, input.turnId),
        eq(agentTurns.status, 'QUEUED'),
        eq(agentTurns.leaseFencingToken, 0),
      )
      .returning({ leaseFencingToken: agentTurns.leaseFencingToken });
    if (!claimed) throw new LeaseError('LEASE_LOST');
    return Number(claimed.leaseFencingToken);
  },

  /** 租户并发槽暂满时将已认领 Turn 安全退回 QUEUED 延后重试（不增加 retryCount） */
  async requeueFenced(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly turnId: AgentTurnId;
      readonly fencingToken: number;
      readonly retryAfterMs: number;
      readonly now?: Date;
    },
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();
    const nextSchedule = new Date(now.getTime() + Math.max(100, input.retryAfterMs));
    const rows = await scope
      .update(
        agentTurns,
        {
          status: 'QUEUED',
          scheduledAt: nextSchedule,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: now,
        },
        eq(agentTurns.id, input.turnId),
        eq(agentTurns.leaseFencingToken, input.fencingToken),
        eq(agentTurns.status, 'RUNNING'),
      )
      .returning({ id: agentTurns.id });
    return rows.length === 1;
  },

  /** 统计租户当前正在运行或排队中的活跃对话线程数（可排除当前线程以允许同会话排队） */
  async countActiveThreadsByTenant(
    tx: TenantTx,
    tenantId: TenantId,
    excludeThreadId?: AgentThreadId,
  ): Promise<number> {
    const conds = [
      eq(agentTurns.tenantId, tenantId),
      inArray(agentTurns.status, ['QUEUED', 'RUNNING']),
      ...(excludeThreadId ? [ne(agentTurns.threadId, excludeThreadId)] : []),
    ];
    const rows = await tx
      .select({ cnt: sql<string>`COUNT(DISTINCT ${agentTurns.threadId})` })
      .from(agentTurns)
      .where(and(...conds));
    return Number(rows[0]?.cnt ?? 0);
  },

  async findActiveBySession(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
  ): Promise<AgentTurnRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        agentTurns,
        eq(agentTurns.sessionId, sessionId),
        inArray(agentTurns.status, ACTIVE_TURN_STATUSES),
      )
      .orderBy(desc(agentTurns.createdAt))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 按 queue_order 正序查询指定 Thread 下排队中的 Turn 列表 */
  async listQueuedByThread(
    tx: TenantTx,
    tenantId: TenantId,
    threadId: AgentThreadId,
    limit = 20,
  ): Promise<AgentTurnRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(
        agentTurns,
        eq(agentTurns.threadId, threadId),
        eq(agentTurns.status, 'QUEUED'),
      )
      .orderBy(asc(agentTurns.queueOrder))
      .limit(Math.max(1, Math.min(50, limit)));
  },

  /** 批量按 turnId 查询 Turn（供快照投影计算单卡权限等，避免 N+1） */
  async findByIds(
    tx: TenantTx,
    tenantId: TenantId,
    turnIds: readonly AgentTurnId[],
  ): Promise<AgentTurnRow[]> {
    if (turnIds.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(agentTurns, inArray(agentTurns.id, [...turnIds]));
  },

  /**
   * 查询会话当前在途活跃 Turn（RUNNING / WAITING / PAUSED / CANCELLING）及其未决等待元数据：
   * 返回 { turn, waitKind, deadlineAt }，无在途 Turn 时返回 null。
   */
  async findActiveWithWaitMetaBySession(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
  ): Promise<{
    readonly turn: AgentTurnRow;
    readonly waitKind: WaitKind | null;
    readonly deadlineAt: Date | null;
  } | null> {
    const scope = createTenantScope(tx, tenantId);
    const turns = await scope
      .selectFrom(
        agentTurns,
        eq(agentTurns.sessionId, sessionId),
        inArray(agentTurns.status, IN_FLIGHT_TURN_STATUSES),
      )
      .orderBy(asc(agentTurns.queueOrder))
      .limit(1);

    const turn = turns[0];
    if (!turn) return null;

    if (turn.status !== 'WAITING' && turn.status !== 'CANCELLING') {
      return { turn, waitKind: null, deadlineAt: null };
    }

    const waitEntries = await scope
      .selectFrom(
        agentLedgerEntries,
        eq(agentLedgerEntries.turnId, turn.id),
        inArray(agentLedgerEntries.status, ['WAITING', 'NEEDS_RECONCILE']),
      )
      .orderBy(asc(agentLedgerEntries.deadlineAt), desc(agentLedgerEntries.createdAt))
      .limit(1);

    const waitEntry = waitEntries[0];
    return {
      turn,
      waitKind: (waitEntry?.waitKind as WaitKind | null | undefined) ?? null,
      deadlineAt: waitEntry?.deadlineAt ?? null,
    };
  },
};
