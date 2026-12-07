import { and, count, desc, eq, isNull, or, sql } from 'drizzle-orm';
import {
  IdFactory,
  type RewriteCandidateId,
  type RewriteCandidateSource,
  type RewriteCandidateStatus,
  type TenantId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import {
  complianceRewriteCandidates,
  type ComplianceRewriteCandidateRow,
} from '../schema/compliance.js';

/**
 * 双层可进化静态改写候选池仓储
 * - 租户层强制 ownerScope = 'TENANT' AND tenantId = :tenantId
 * - 平台层强制 ownerScope = 'PLATFORM' AND tenantId IS NULL
 */
export const complianceEvolutionRepository = {
  /** 租户层：幂等写入候选替换词（若已存在则原样返回） */
  async upsertTenantCandidate(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly normalizedWord: string;
      readonly candidateReplacement: string;
      readonly source: RewriteCandidateSource;
    },
  ): Promise<ComplianceRewriteCandidateRow> {
    const existing = await tx
      .select()
      .from(complianceRewriteCandidates)
      .where(
        and(
          eq(complianceRewriteCandidates.ownerScope, 'TENANT'),
          eq(complianceRewriteCandidates.tenantId, tenantId),
          eq(complianceRewriteCandidates.normalizedWord, input.normalizedWord),
          eq(complianceRewriteCandidates.candidateReplacement, input.candidateReplacement),
        ),
      )
      .limit(1);
    if (existing[0]) return existing[0];

    const inserted = await tx
      .insert(complianceRewriteCandidates)
      .values({
        id: IdFactory.rewriteCandidate(),
        ownerScope: 'TENANT',
        tenantId,
        normalizedWord: input.normalizedWord,
        candidateReplacement: input.candidateReplacement,
        status: 'CANDIDATE',
        source: input.source,
        acceptedCount: 0,
        rejectedCount: 0,
        wilsonScoreBps: 0,
        distinctTenantCount: 1,
      })
      .returning();
    return inserted[0]!;
  },

  /** 租户层：更新采纳/拒绝次数与 Wilson 分 */
  async updateTenantCandidateStats(
    tx: TenantTx,
    tenantId: TenantId,
    candidateId: RewriteCandidateId,
    patch: {
      readonly acceptedCount: number;
      readonly rejectedCount: number;
      readonly wilsonScoreBps: number;
    },
  ): Promise<ComplianceRewriteCandidateRow | null> {
    const rows = await tx
      .update(complianceRewriteCandidates)
      .set({ ...patch, updatedAt: new Date() })
      .where(
        and(
          eq(complianceRewriteCandidates.id, candidateId),
          eq(complianceRewriteCandidates.ownerScope, 'TENANT'),
          eq(complianceRewriteCandidates.tenantId, tenantId),
        ),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 租户层：查询某违禁词当前 ACTIVE 现役替换词 */
  async findTenantActiveForWord(
    tx: TenantTx,
    tenantId: TenantId,
    normalizedWord: string,
  ): Promise<ComplianceRewriteCandidateRow | null> {
    const rows = await tx
      .select()
      .from(complianceRewriteCandidates)
      .where(
        and(
          eq(complianceRewriteCandidates.ownerScope, 'TENANT'),
          eq(complianceRewriteCandidates.tenantId, tenantId),
          eq(complianceRewriteCandidates.normalizedWord, normalizedWord),
          eq(complianceRewriteCandidates.status, 'ACTIVE'),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  /** 租户层：将目标候选晋升为 ACTIVE，并将旧 ACTIVE 归档为 ARCHIVED */
  async promoteTenantCandidate(
    tx: TenantTx,
    tenantId: TenantId,
    candidateId: RewriteCandidateId,
    normalizedWord: string,
    meta: { readonly confidenceBps?: number; readonly reason: string },
  ): Promise<ComplianceRewriteCandidateRow | null> {
    await tx
      .update(complianceRewriteCandidates)
      .set({ status: 'ARCHIVED', updatedAt: new Date() })
      .where(
        and(
          eq(complianceRewriteCandidates.ownerScope, 'TENANT'),
          eq(complianceRewriteCandidates.tenantId, tenantId),
          eq(complianceRewriteCandidates.normalizedWord, normalizedWord),
          eq(complianceRewriteCandidates.status, 'ACTIVE'),
        ),
      );

    const rows = await tx
      .update(complianceRewriteCandidates)
      .set({
        status: 'ACTIVE',
        decisionConfidenceBps: meta.confidenceBps ?? null,
        decisionReason: meta.reason,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(complianceRewriteCandidates.id, candidateId),
          eq(complianceRewriteCandidates.ownerScope, 'TENANT'),
          eq(complianceRewriteCandidates.tenantId, tenantId),
        ),
      )
      .returning();
    return rows[0] ?? null;
  },

  /**
   * DR-08 最小同步聚合路径：
   * 租户候选晋升 ACTIVE 且通用性校验通过后，在平台管理员事务内同步 upsert 平台级 CANDIDATE 记录，
   * 并基于所有已晋升租户记录重算 distinct_tenant_count 与聚合采纳统计。
   */
  async syncPlatformCandidateFromTenantActivePlatform(
    tx: PlatformTx,
    normalizedWord: string,
    candidateReplacement: string,
    wilsonScoreBps: number,
  ): Promise<ComplianceRewriteCandidateRow> {
    const aggRows = await tx
      .select({
        tenantCount: sql<number>`count(distinct ${complianceRewriteCandidates.tenantId})::int`,
        totalAccepted: sql<number>`coalesce(sum(${complianceRewriteCandidates.acceptedCount}), 0)::int`,
        totalRejected: sql<number>`coalesce(sum(${complianceRewriteCandidates.rejectedCount}), 0)::int`,
      })
      .from(complianceRewriteCandidates)
      .where(
        and(
          eq(complianceRewriteCandidates.ownerScope, 'TENANT'),
          eq(complianceRewriteCandidates.normalizedWord, normalizedWord),
          eq(complianceRewriteCandidates.candidateReplacement, candidateReplacement),
          eq(complianceRewriteCandidates.status, 'ACTIVE'),
        ),
      );

    const agg = aggRows[0] ?? { tenantCount: 1, totalAccepted: 0, totalRejected: 0 };
    const existing = await tx
      .select()
      .from(complianceRewriteCandidates)
      .where(
        and(
          eq(complianceRewriteCandidates.ownerScope, 'PLATFORM'),
          isNull(complianceRewriteCandidates.tenantId),
          eq(complianceRewriteCandidates.normalizedWord, normalizedWord),
          eq(complianceRewriteCandidates.candidateReplacement, candidateReplacement),
        ),
      )
      .limit(1);

    if (existing[0]) {
      const updated = await tx
        .update(complianceRewriteCandidates)
        .set({
          distinctTenantCount: Math.max(1, agg.tenantCount),
          acceptedCount: agg.totalAccepted,
          rejectedCount: agg.totalRejected,
          wilsonScoreBps,
          updatedAt: new Date(),
        })
        .where(eq(complianceRewriteCandidates.id, existing[0].id))
        .returning();
      return updated[0]!;
    }

    const inserted = await tx
      .insert(complianceRewriteCandidates)
      .values({
        id: IdFactory.rewriteCandidate(),
        ownerScope: 'PLATFORM',
        tenantId: null,
        normalizedWord,
        candidateReplacement,
        status: 'CANDIDATE',
        source: 'LLM_EVOLVED',
        acceptedCount: agg.totalAccepted,
        rejectedCount: agg.totalRejected,
        wilsonScoreBps,
        distinctTenantCount: Math.max(1, agg.tenantCount),
      })
      .returning();
    return inserted[0]!;
  },

  /** 管理端：分页查看平台级进化候选池（按 distinctTenantCount 与 wilsonScoreBps 排序） */
  async listPlatformCandidatesPlatform(
    tx: PlatformTx,
    q: { page: number; pageSize: number; status?: RewriteCandidateStatus },
  ): Promise<{ items: ComplianceRewriteCandidateRow[]; total: number }> {
    const conds = [
      eq(complianceRewriteCandidates.ownerScope, 'PLATFORM'),
      isNull(complianceRewriteCandidates.tenantId),
    ];
    if (q.status) conds.push(eq(complianceRewriteCandidates.status, q.status));

    const where = and(...conds);
    const [items, totalRows] = await Promise.all([
      tx
        .select()
        .from(complianceRewriteCandidates)
        .where(where)
        .orderBy(
          desc(complianceRewriteCandidates.distinctTenantCount),
          desc(complianceRewriteCandidates.wilsonScoreBps),
        )
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      tx.select({ total: count() }).from(complianceRewriteCandidates).where(where),
    ]);
    return { items, total: Number(totalRows[0]?.total ?? 0) };
  },

  /** 管理端：采纳晋升或驳回平台级候选词 */
  async decidePlatformCandidatePlatform(
    tx: PlatformTx,
    candidateId: RewriteCandidateId,
    action: 'PROMOTE' | 'REJECT',
    reason: string,
  ): Promise<ComplianceRewriteCandidateRow | null> {
    const rows = await tx
      .select()
      .from(complianceRewriteCandidates)
      .where(
        and(
          eq(complianceRewriteCandidates.id, candidateId),
          eq(complianceRewriteCandidates.ownerScope, 'PLATFORM'),
          isNull(complianceRewriteCandidates.tenantId),
        ),
      )
      .limit(1);
    const target = rows[0];
    if (!target) return null;

    if (action === 'PROMOTE') {
      await tx
        .update(complianceRewriteCandidates)
        .set({ status: 'ARCHIVED', updatedAt: new Date() })
        .where(
          and(
            eq(complianceRewriteCandidates.ownerScope, 'PLATFORM'),
            isNull(complianceRewriteCandidates.tenantId),
            eq(complianceRewriteCandidates.normalizedWord, target.normalizedWord),
            eq(complianceRewriteCandidates.status, 'ACTIVE'),
          ),
        );
    }

    const updated = await tx
      .update(complianceRewriteCandidates)
      .set({
        status: action === 'PROMOTE' ? 'ACTIVE' : 'REJECTED',
        decisionReason: reason,
        updatedAt: new Date(),
      })
      .where(eq(complianceRewriteCandidates.id, target.id))
      .returning();
    return updated[0] ?? null;
  },

  /** 加载某租户生效的 ACTIVE 静态替换词（租户 ACTIVE > 平台 ACTIVE） */
  async loadActiveEvolvedReplacements(
    tx: TenantTx,
    tenantId: TenantId,
  ): Promise<ReadonlyMap<string, string>> {
    const rows = await tx
      .select()
      .from(complianceRewriteCandidates)
      .where(
        and(
          eq(complianceRewriteCandidates.status, 'ACTIVE'),
          or(
            eq(complianceRewriteCandidates.ownerScope, 'PLATFORM'),
            and(
              eq(complianceRewriteCandidates.ownerScope, 'TENANT'),
              eq(complianceRewriteCandidates.tenantId, tenantId),
            ),
          ),
        ),
      );

    const map = new Map<string, string>();
    // 先写入平台 ACTIVE，再用租户 ACTIVE 覆盖，保证租户进化词优先级高于平台词
    for (const row of rows) {
      if (row.ownerScope === 'PLATFORM') {
        map.set(row.normalizedWord, row.candidateReplacement);
      }
    }
    for (const row of rows) {
      if (row.ownerScope === 'TENANT') {
        map.set(row.normalizedWord, row.candidateReplacement);
      }
    }
    return map;
  },
};
