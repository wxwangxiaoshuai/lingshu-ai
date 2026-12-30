import { and, asc, desc, eq, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  IdFactory,
  type LegalContractLedgerId,
  type LegalContractReviewId,
  type LegalContractType,
  type LegalLedgerNodeId,
  type LegalLedgerNodeInput,
  type LegalLedgerNodeStatus,
  type LegalLedgerSourceType,
  type LegalLedgerStatus,
  type LegalTemplateDraftId,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { legalContractLedgers, legalLedgerNodes } from '../schema/legal.js';

export type LegalContractLedgerRow = typeof legalContractLedgers.$inferSelect;
export type LegalLedgerNodeRow = typeof legalLedgerNodes.$inferSelect;

export interface DuePendingNodeCandidate {
  readonly nodeId: LegalLedgerNodeId;
  readonly ledgerId: LegalContractLedgerId;
  readonly storeId: StoreId | null;
  readonly title: string;
  readonly counterpartyName: string;
  readonly nodeLabel: string;
  readonly dueDate: string;
  readonly daysLeft: number;
}

/** 计算东八区自然日 YYYY-MM-DD 偏移天数 */
export function addDaysToDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  return dt.toISOString().slice(0, 10);
}

/** 计算两个 YYYY-MM-DD 日期相差自然日（dueDate - todayCn） */
export function diffDateKeys(dueDate: string, todayCn: string): number {
  const [y1, m1, d1] = dueDate.split('-').map(Number);
  const [y2, m2, d2] = todayCn.split('-').map(Number);
  const t1 = Date.UTC(y1!, m1! - 1, d1!);
  const t2 = Date.UTC(y2!, m2! - 1, d2!);
  return Math.round((t1 - t2) / 86_400_000);
}

function buildStoreScopeCond(storeIds?: readonly StoreId[], includeNullStore?: boolean) {
  if (storeIds === undefined) return undefined;
  if (storeIds.length === 0) {
    return includeNullStore ? isNull(legalContractLedgers.storeId) : sql`FALSE`;
  }
  return includeNullStore
    ? or(isNull(legalContractLedgers.storeId), inArray(legalContractLedgers.storeId, [...storeIds]))
    : inArray(legalContractLedgers.storeId, [...storeIds]);
}

/** 合同履约台账与 4 类关键期限节点多租户仓储（Feature 903） */
export const legalLedgerRepository = {
  async createWithNodes(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      readonly id: LegalContractLedgerId;
      readonly storeId: StoreId | null;
      readonly createdBy: UserId;
      readonly sourceType: LegalLedgerSourceType;
      readonly sourceReviewId: LegalContractReviewId | null;
      readonly sourceDraftId: LegalTemplateDraftId | null;
      readonly renewedFromLedgerId: LegalContractLedgerId | null;
      readonly title: string;
      readonly contractType: LegalContractType;
      readonly counterpartyName: string;
      readonly amountCents: number | null;
      readonly amountText: string | null;
      readonly effectiveDate: string | null;
      readonly expiryDate: string | null;
      readonly autoRenew: boolean;
      readonly autoRenewNoticeDays: number | null;
      readonly status: LegalLedgerStatus;
      readonly sourceFileIds: readonly string[];
      readonly notes: string | null;
      readonly nodes: readonly LegalLedgerNodeInput[];
    },
  ): Promise<{ readonly ledger: LegalContractLedgerRow; readonly nodes: LegalLedgerNodeRow[] }> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const [ledger] = await scope.tx
      .insert(legalContractLedgers)
      .values({
        id: input.id,
        tenantId,
        storeId: input.storeId,
        createdBy: input.createdBy,
        sourceType: input.sourceType,
        sourceReviewId: input.sourceReviewId,
        sourceDraftId: input.sourceDraftId,
        renewedFromLedgerId: input.renewedFromLedgerId,
        title: input.title,
        contractType: input.contractType,
        counterpartyName: input.counterpartyName,
        amountCents: input.amountCents,
        amountText: input.amountText,
        effectiveDate: input.effectiveDate,
        expiryDate: input.expiryDate,
        autoRenew: input.autoRenew,
        autoRenewNoticeDays: input.autoRenewNoticeDays,
        status: input.status,
        sourceFileIds: [...input.sourceFileIds],
        notes: input.notes,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    let insertedNodes: LegalLedgerNodeRow[] = [];
    if (input.nodes.length > 0) {
      insertedNodes = await scope.tx
        .insert(legalLedgerNodes)
        .values(
          input.nodes.map((n) => ({
            id: n.id ?? IdFactory.legalLedgerNode(),
            tenantId,
            ledgerId: input.id,
            nodeType: n.nodeType,
            label: n.label,
            dueDate: n.dueDate,
            amountCents: n.amountCents ?? null,
            status: 'PENDING' as const,
            createdAt: now,
            updatedAt: now,
          })),
        )
        .returning();
    }
    return { ledger: ledger!, nodes: insertedNodes };
  },

  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    ledgerId: LegalContractLedgerId,
  ): Promise<LegalContractLedgerRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        legalContractLedgers,
        eq(legalContractLedgers.id, ledgerId),
        isNull(legalContractLedgers.deletedAt),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async findBySourceReviewId(
    tx: AnyDbTx,
    tenantId: TenantId,
    reviewId: LegalContractReviewId,
  ): Promise<LegalContractLedgerRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        legalContractLedgers,
        eq(legalContractLedgers.sourceReviewId, reviewId),
        isNull(legalContractLedgers.deletedAt),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async findBySourceDraftId(
    tx: AnyDbTx,
    tenantId: TenantId,
    draftId: LegalTemplateDraftId,
  ): Promise<LegalContractLedgerRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        legalContractLedgers,
        eq(legalContractLedgers.sourceDraftId, draftId),
        isNull(legalContractLedgers.deletedAt),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async listNodesByLedgerIds(
    tx: AnyDbTx,
    tenantId: TenantId,
    ledgerIds: readonly LegalContractLedgerId[],
  ): Promise<LegalLedgerNodeRow[]> {
    if (ledgerIds.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(legalLedgerNodes, inArray(legalLedgerNodes.ledgerId, [...ledgerIds]))
      .orderBy(asc(legalLedgerNodes.dueDate), asc(legalLedgerNodes.createdAt));
  },

  /** 分页列表（expiringOnly 按节点实时条件动态计算，杜绝跨日状态滞后） */
  async list(
    tx: AnyDbTx,
    tenantId: TenantId,
    opts: {
      readonly storeIds?: readonly StoreId[];
      readonly includeNullStore?: boolean;
      readonly status?: LegalLedgerStatus;
      readonly expiringOnly?: boolean;
      readonly todayCn: string;
      readonly keyword?: string;
      readonly page: number;
      readonly pageSize: number;
    },
  ): Promise<{ readonly items: LegalContractLedgerRow[]; readonly total: number }> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(legalContractLedgers.deletedAt)];
    const storeCond = buildStoreScopeCond(opts.storeIds, opts.includeNullStore);
    if (storeCond) conds.push(storeCond);

    if (opts.expiringOnly) {
      const cutoff30 = addDaysToDateKey(opts.todayCn, 30);
      conds.push(inArray(legalContractLedgers.status, ['ACTIVE', 'EXPIRING_SOON']));
      conds.push(
        sql`EXISTS (
          SELECT 1 FROM legal_ledger_nodes n
          WHERE n.tenant_id = ${tenantId}
            AND n.ledger_id = ${legalContractLedgers.id}
            AND n.status = 'PENDING'
            AND n.due_date <= ${cutoff30}
        )`,
      );
    } else if (opts.status) {
      conds.push(eq(legalContractLedgers.status, opts.status));
    }

    if (opts.keyword?.trim()) {
      const kw = `%${opts.keyword.trim()}%`;
      conds.push(or(ilike(legalContractLedgers.title, kw), ilike(legalContractLedgers.counterpartyName, kw))!);
    }

    const [items, countRows] = await Promise.all([
      scope
        .selectFrom(legalContractLedgers, ...conds)
        .orderBy(desc(legalContractLedgers.updatedAt))
        .limit(opts.pageSize)
        .offset((opts.page - 1) * opts.pageSize),
      scope.tx
        .select({ cnt: sql<number>`COUNT(*)::int` })
        .from(legalContractLedgers)
        .where(scope.where(legalContractLedgers, ...conds)),
    ]);
    return { items, total: countRows[0]?.cnt ?? 0 };
  },

  /** 顶部 3 格摘要计数（即将到期按实时节点条件动态计算） */
  async getSummaryCounts(
    tx: AnyDbTx,
    tenantId: TenantId,
    opts: {
      readonly storeIds?: readonly StoreId[];
      readonly includeNullStore?: boolean;
      readonly todayCn: string;
    },
  ): Promise<{ readonly expiringSoonCount: number; readonly activeCount: number; readonly pendingDateCount: number }> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(legalContractLedgers.deletedAt)];
    const storeCond = buildStoreScopeCond(opts.storeIds, opts.includeNullStore);
    if (storeCond) conds.push(storeCond);
    const cutoff30 = addDaysToDateKey(opts.todayCn, 30);

    const [row] = await scope.tx
      .select({
        expiringSoonCount: sql<number>`COUNT(*) FILTER (
          WHERE ${legalContractLedgers.status} IN ('ACTIVE', 'EXPIRING_SOON')
            AND EXISTS (
              SELECT 1 FROM legal_ledger_nodes n
              WHERE n.tenant_id = ${tenantId}
                AND n.ledger_id = ${legalContractLedgers.id}
                AND n.status = 'PENDING'
                AND n.due_date <= ${cutoff30}
            )
        )::int`,
        activeCount: sql<number>`COUNT(*) FILTER (
          WHERE ${legalContractLedgers.status} IN ('ACTIVE', 'EXPIRING_SOON')
        )::int`,
        pendingDateCount: sql<number>`COUNT(*) FILTER (
          WHERE ${legalContractLedgers.status} = 'PENDING_DATE'
        )::int`,
      })
      .from(legalContractLedgers)
      .where(scope.where(legalContractLedgers, ...conds));

    return {
      expiringSoonCount: Number(row?.expiringSoonCount ?? 0),
      activeCount: Number(row?.activeCount ?? 0),
      pendingDateCount: Number(row?.pendingDateCount ?? 0),
    };
  },

  async updateLedger(
    tx: AnyDbTx,
    tenantId: TenantId,
    ledgerId: LegalContractLedgerId,
    patch: Partial<typeof legalContractLedgers.$inferInsert>,
  ): Promise<LegalContractLedgerRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        legalContractLedgers,
        { ...patch, updatedAt: new Date() },
        eq(legalContractLedgers.id, ledgerId),
        isNull(legalContractLedgers.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 替换某台账的全部未完成节点（保留已有同 ID 节点的已发预警戳） */
  async syncNodes(
    tx: AnyDbTx,
    tenantId: TenantId,
    ledgerId: LegalContractLedgerId,
    nodes: readonly LegalLedgerNodeInput[],
  ): Promise<LegalLedgerNodeRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const existing = await this.listNodesByLedgerIds(tx, tenantId, [ledgerId]);
    const existingMap = new Map(existing.map((n) => [n.id, n]));
    const keepIds = new Set<string>();
    const now = new Date();

    for (const item of nodes) {
      const hit = item.id ? existingMap.get(item.id) : undefined;
      if (hit) {
        keepIds.add(hit.id);
        await scope.update(
          legalLedgerNodes,
          {
            nodeType: item.nodeType,
            label: item.label,
            dueDate: item.dueDate,
            amountCents: item.amountCents ?? null,
            updatedAt: now,
          },
          eq(legalLedgerNodes.id, hit.id),
          eq(legalLedgerNodes.ledgerId, ledgerId),
        );
      } else {
        const newId = IdFactory.legalLedgerNode();
        keepIds.add(newId);
        await scope.tx.insert(legalLedgerNodes).values({
          id: newId,
          tenantId,
          ledgerId,
          nodeType: item.nodeType,
          label: item.label,
          dueDate: item.dueDate,
          amountCents: item.amountCents ?? null,
          status: 'PENDING',
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    const toDelete = existing.filter((n) => n.status === 'PENDING' && !keepIds.has(n.id)).map((n) => n.id);
    if (toDelete.length > 0) {
      await scope.tx
        .delete(legalLedgerNodes)
        .where(
          scope.where(
            legalLedgerNodes,
            eq(legalLedgerNodes.ledgerId, ledgerId),
            inArray(legalLedgerNodes.id, toDelete),
          ),
        );
    }
    return this.listNodesByLedgerIds(tx, tenantId, [ledgerId]);
  },

  async resolveNode(
    tx: AnyDbTx,
    tenantId: TenantId,
    ledgerId: LegalContractLedgerId,
    nodeId: LegalLedgerNodeId,
    status: Exclude<LegalLedgerNodeStatus, 'PENDING'>,
    resolvedBy: UserId,
  ): Promise<LegalLedgerNodeRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        legalLedgerNodes,
        { status, resolvedAt: now, resolvedBy, updatedAt: now },
        eq(legalLedgerNodes.id, nodeId),
        eq(legalLedgerNodes.ledgerId, ledgerId),
      )
      .returning();
    return rows[0] ?? null;
  },

  async resolveAllPendingNodesForLedger(
    tx: AnyDbTx,
    tenantId: TenantId,
    ledgerId: LegalContractLedgerId,
    resolvedBy: UserId,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    await scope.update(
      legalLedgerNodes,
      { status: 'DONE', resolvedAt: now, resolvedBy, updatedAt: now },
      eq(legalLedgerNodes.ledgerId, ledgerId),
      eq(legalLedgerNodes.status, 'PENDING'),
    );
  },

  async softDelete(
    tx: AnyDbTx,
    tenantId: TenantId,
    ledgerId: LegalContractLedgerId,
  ): Promise<LegalContractLedgerRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        legalContractLedgers,
        { deletedAt: now, updatedAt: now },
        eq(legalContractLedgers.id, ledgerId),
        isNull(legalContractLedgers.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 定时巡检用：跨租户扫描存在 30 天内未完成节点的租户 ID 列表 */
  async listTenantIdsWithDueNodesPlatform(
    tx: PlatformTx,
    todayCn: string,
    windowDays = 30,
  ): Promise<TenantId[]> {
    const cutoff = addDaysToDateKey(todayCn, windowDays);
    const rows = await tx
      .selectDistinct({ tenantId: legalLedgerNodes.tenantId })
      .from(legalLedgerNodes)
      .innerJoin(
        legalContractLedgers,
        and(
          eq(legalContractLedgers.tenantId, legalLedgerNodes.tenantId),
          eq(legalContractLedgers.id, legalLedgerNodes.ledgerId),
        ),
      )
      .where(
        and(
          eq(legalLedgerNodes.status, 'PENDING'),
          lte(legalLedgerNodes.dueDate, cutoff),
          isNull(legalContractLedgers.deletedAt),
          inArray(legalContractLedgers.status, ['ACTIVE', 'EXPIRING_SOON']),
        ),
      );
    return rows.map((r) => r.tenantId as TenantId);
  },

  /** 单租户巡检：查出距今 <= windowDays 天的 PENDING 节点及所属台账 */
  async listDuePendingNodes(
    tx: TenantTx,
    tenantId: TenantId,
    todayCn: string,
    windowDays = 30,
  ): Promise<DuePendingNodeCandidate[]> {
    const scope = createTenantScope(tx, tenantId);
    const cutoff = addDaysToDateKey(todayCn, windowDays);
    const rows = await tx
      .select({
        nodeId: legalLedgerNodes.id,
        ledgerId: legalContractLedgers.id,
        storeId: legalContractLedgers.storeId,
        title: legalContractLedgers.title,
        counterpartyName: legalContractLedgers.counterpartyName,
        nodeLabel: legalLedgerNodes.label,
        dueDate: legalLedgerNodes.dueDate,
      })
      .from(legalLedgerNodes)
      .innerJoin(
        legalContractLedgers,
        and(
          eq(legalContractLedgers.tenantId, tenantId),
          eq(legalContractLedgers.id, legalLedgerNodes.ledgerId),
        ),
      )
      .where(
        scope.where(
          legalLedgerNodes,
          eq(legalLedgerNodes.status, 'PENDING'),
          lte(legalLedgerNodes.dueDate, cutoff),
          isNull(legalContractLedgers.deletedAt),
          inArray(legalContractLedgers.status, ['ACTIVE', 'EXPIRING_SOON']),
        ),
      )
      .orderBy(asc(legalLedgerNodes.dueDate));

    return rows.map((r) => ({
      nodeId: r.nodeId as LegalLedgerNodeId,
      ledgerId: r.ledgerId as LegalContractLedgerId,
      storeId: (r.storeId as StoreId | null) ?? null,
      title: r.title,
      counterpartyName: r.counterpartyName,
      nodeLabel: r.nodeLabel,
      dueDate: r.dueDate,
      daysLeft: diffDateKeys(r.dueDate, todayCn),
    }));
  },

  /** 原子占位某节点的 30/15/7 天档位提醒（终身 1 次幂等） */
  async claimNodeAlertTierAtomic(
    tx: TenantTx,
    tenantId: TenantId,
    nodeId: LegalLedgerNodeId,
    tier: 'D30' | 'D15' | 'D7',
    now: Date,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const col =
      tier === 'D7'
        ? legalLedgerNodes.alertD7SentAt
        : tier === 'D15'
          ? legalLedgerNodes.alertD15SentAt
          : legalLedgerNodes.alertD30SentAt;
    const patch =
      tier === 'D7'
        ? { alertD7SentAt: now, updatedAt: now }
        : tier === 'D15'
          ? { alertD15SentAt: now, updatedAt: now }
          : { alertD30SentAt: now, updatedAt: now };

    const rows = await scope
      .update(
        legalLedgerNodes,
        patch,
        eq(legalLedgerNodes.id, nodeId),
        eq(legalLedgerNodes.status, 'PENDING'),
        isNull(col),
      )
      .returning({ id: legalLedgerNodes.id });
    return rows.length > 0;
  },

  /** 巡检顺手将命中临期节点且原为 ACTIVE 的台账批量推进为 EXPIRING_SOON */
  async markActiveLedgersExpiringSoon(
    tx: TenantTx,
    tenantId: TenantId,
    ledgerIds: readonly LegalContractLedgerId[],
    now: Date,
  ): Promise<void> {
    if (ledgerIds.length === 0) return;
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      legalContractLedgers,
      { status: 'EXPIRING_SOON', updatedAt: now },
      inArray(legalContractLedgers.id, [...ledgerIds]),
      eq(legalContractLedgers.status, 'ACTIVE'),
      isNull(legalContractLedgers.deletedAt),
    );
  },
};
