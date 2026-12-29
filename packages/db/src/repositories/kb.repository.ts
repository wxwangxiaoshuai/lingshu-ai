import { and, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import type {
  AdminKbTenantsOverviewDto,
  KbBizScopeCategory,
  KbDocumentStatus,
  KbId,
  KbMetadata,
  KbMountId,
  KbMountSource,
  KbReindexBillingOwner,
  KbReindexJobId,
  KbReindexStatus,
  KbScope,
  KbStatus,
  KbUnmountReason,
  StoreId,
  TenantId,
  TenantIndustry,
  UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx } from '../client.js';
import {
  kbChunkVectors,
  kbDocuments,
  kbReindexJobs,
  kbSearchLogs,
  kbTenantMounts,
  knowledgeBases,
  type KbDocumentRow,
  type KbReindexJobRow,
  type KbTenantMountRow,
  type KnowledgeBaseRow,
} from '../schema/kb.js';
import { tenants } from '../schema/tenant.js';
import { tenantWhere } from '../tenant-scope.js';

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** 知识库主表、平台库挂载与 Re-index 任务仓储（严格显式 tenantId 与 PlatformTx 隔离） */
export const kbRepository = {
  // 仅枚举存在残留向量的库，已完成清理的记录自然退出下轮扫描。
  listStaleVectorsPlatform(tx: PlatformTx) {
    const k = knowledgeBases;
    const v = kbChunkVectors;
    return tx.select({ tenantId: k.tenantId, kbId: k.id }).from(k)
      .where(sql`exists (select 1 from ${v} where ${v.tenantId} = ${k.tenantId}
        and ${v.kbId} = ${k.id} and (${k.deletedAt} is not null or ${v.indexVersion} < ${k.activeIndexVersion}))`)
      .orderBy(k.updatedAt, k.id).limit(100);
  },

  async lockCleanupTarget(tx: AnyDbTx, tenantId: TenantId, kbId: KbId) {
    const [row] = await tx.select().from(knowledgeBases)
      .where(tenantWhere(knowledgeBases, tenantId, eq(knowledgeBases.id, kbId))).for('update');
    return row;
  },

  async countActiveByTenant(tx: AnyDbTx, tenantId: TenantId): Promise<number> {
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(knowledgeBases)
      .where(tenantWhere(knowledgeBases, tenantId, isNull(knowledgeBases.deletedAt)));
    return row?.count ?? 0;
  },

  async create(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      id: KbId;
      storeId?: StoreId | null;
      name: string;
      description?: string | null;
      scope: KbScope;
      icon?: string | null;
      industry?: TenantIndustry | null;
      bizScope?: KbBizScopeCategory;
      status: KbStatus;
      metadataJson?: KbMetadata;
      embeddingModelKey: string;
      embeddingDimensions: number;
      createdBy: UserId;
    },
  ): Promise<KnowledgeBaseRow> {
    const [row] = await tx
      .insert(knowledgeBases)
      .values({
        id: input.id,
        tenantId,
        storeId: input.storeId ?? null,
        name: input.name,
        description: input.description ?? null,
        scope: input.scope,
        icon: input.icon ?? null,
        industry: input.industry ?? null,
        bizScope: input.bizScope ?? 'general',
        status: input.status,
        metadataJson: input.metadataJson ?? {},
        embeddingModelKey: input.embeddingModelKey,
        embeddingDimensions: input.embeddingDimensions,
        createdBy: input.createdBy,
      })
      .returning();
    return row!;
  },

  async findById(tx: AnyDbTx, tenantId: TenantId, kbId: KbId): Promise<KnowledgeBaseRow | null> {
    const [row] = await tx
      .select()
      .from(knowledgeBases)
      .where(tenantWhere(knowledgeBases, tenantId, eq(knowledgeBases.id, kbId), isNull(knowledgeBases.deletedAt)))
      .limit(1);
    return row ?? null;
  },

  /** 含软删行按 ID 查询（专供官方库 Seed 识别已软删对象，防止重复 INSERT 触发主键 23505） */
  async findByIdIncludingDeleted(tx: AnyDbTx, tenantId: TenantId, kbId: KbId): Promise<KnowledgeBaseRow | null> {
    const [row] = await tx
      .select()
      .from(knowledgeBases)
      .where(tenantWhere(knowledgeBases, tenantId, eq(knowledgeBases.id, kbId)))
      .limit(1);
    return row ?? null;
  },

  async findByIdForUpdate(tx: AnyDbTx, tenantId: TenantId, kbId: KbId): Promise<KnowledgeBaseRow | null> {
    const [row] = await tx
      .select()
      .from(knowledgeBases)
      .where(tenantWhere(knowledgeBases, tenantId, eq(knowledgeBases.id, kbId), isNull(knowledgeBases.deletedAt)))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async listByTenant(
    tx: AnyDbTx,
    tenantId: TenantId,
    filter?: {
      scope?: KbScope;
      status?: KbStatus;
      storeId?: StoreId;
      bizScopes?: readonly KbBizScopeCategory[];
      kbIds?: readonly KbId[];
    },
  ): Promise<KnowledgeBaseRow[]> {
    const conds = [isNull(knowledgeBases.deletedAt)];
    if (filter?.scope) conds.push(eq(knowledgeBases.scope, filter.scope));
    if (filter?.status) conds.push(eq(knowledgeBases.status, filter.status));
    if (filter?.storeId) conds.push(eq(knowledgeBases.storeId, filter.storeId));
    if (filter?.bizScopes?.length) conds.push(inArray(knowledgeBases.bizScope, [...filter.bizScopes]));
    if (filter?.kbIds?.length) conds.push(inArray(knowledgeBases.id, [...filter.kbIds]));
    return tx
      .select()
      .from(knowledgeBases)
      .where(tenantWhere(knowledgeBases, tenantId, ...conds))
      .orderBy(desc(knowledgeBases.createdAt));
  },

  async update(
    tx: AnyDbTx,
    tenantId: TenantId,
    kbId: KbId,
    patch: {
      name?: string;
      description?: string | null;
      icon?: string | null;
      industry?: TenantIndustry | null;
      bizScope?: KbBizScopeCategory;
      metadataJson?: KbMetadata;
      status?: KbStatus;
      activeIndexVersion?: number;
      embeddingModelKey?: string;
      embeddingDimensions?: number;
    },
  ): Promise<KnowledgeBaseRow | null> {
    const [row] = await tx
      .update(knowledgeBases)
      .set({ ...patch, updatedAt: new Date() })
      .where(tenantWhere(knowledgeBases, tenantId, eq(knowledgeBases.id, kbId), isNull(knowledgeBases.deletedAt)))
      .returning();
    return row ?? null;
  },

  async adjustStats(
    tx: AnyDbTx,
    tenantId: TenantId,
    kbId: KbId,
    delta: { docCount?: number; chunkCount?: number; storageBytes?: number },
  ): Promise<void> {
    await tx
      .update(knowledgeBases)
      .set({
        docCount: sql`GREATEST(0, ${knowledgeBases.docCount} + ${delta.docCount ?? 0})`,
        chunkCount: sql`GREATEST(0, ${knowledgeBases.chunkCount} + ${delta.chunkCount ?? 0})`,
        storageBytes: sql`GREATEST(0, ${knowledgeBases.storageBytes} + ${delta.storageBytes ?? 0})`,
        updatedAt: new Date(),
      })
      .where(tenantWhere(knowledgeBases, tenantId, eq(knowledgeBases.id, kbId)));
  },

  /** 单条聚合 SQL 幂等重算知识库活跃文档数、活跃父切片数与存储字节数（避免增量累加漂移） */
  async recalculateStats(tx: AnyDbTx, tenantId: TenantId, kbId: KbId): Promise<void> {
    await tx.execute(sql`
      UPDATE knowledge_bases kb
      SET
        doc_count = COALESCE((
          SELECT COUNT(*)::int
          FROM kb_documents d
          WHERE d.tenant_id = ${tenantId}
            AND d.kb_id = ${kbId}
            AND d.deleted_at IS NULL
            AND d.active_version > 0
        ), 0),
        chunk_count = COALESCE((
          SELECT COUNT(*)::int
          FROM kb_parent_chunks p
          INNER JOIN kb_documents d
            ON d.id = p.document_id
            AND d.tenant_id = p.tenant_id
            AND d.active_version = p.doc_version
            AND d.deleted_at IS NULL
          WHERE p.tenant_id = ${tenantId}
            AND p.kb_id = ${kbId}
            AND p.deleted_at IS NULL
        ), 0),
        storage_bytes = COALESCE((
          SELECT SUM(d.file_size_bytes)::bigint
          FROM kb_documents d
          WHERE d.tenant_id = ${tenantId}
            AND d.kb_id = ${kbId}
            AND d.deleted_at IS NULL
            AND d.active_version > 0
        ), 0),
        updated_at = NOW()
      WHERE kb.tenant_id = ${tenantId}
        AND kb.id = ${kbId}
    `);
  },

  async softDelete(tx: AnyDbTx, tenantId: TenantId, kbId: KbId): Promise<boolean> {
    const rows = await tx
      .update(knowledgeBases)
      .set({ deletedAt: new Date(), status: 'ARCHIVED', updatedAt: new Date() })
      .where(tenantWhere(knowledgeBases, tenantId, eq(knowledgeBases.id, kbId), isNull(knowledgeBases.deletedAt)))
      .returning({ id: knowledgeBases.id });
    return rows.length > 0;
  },

  async listActiveMountedPlatformKbIds(tx: AnyDbTx, tenantId: TenantId): Promise<KbId[]> {
    const rows = await tx
      .select({ kbId: kbTenantMounts.kbId })
      .from(kbTenantMounts)
      .where(tenantWhere(kbTenantMounts, tenantId, isNull(kbTenantMounts.deletedAt)));
    return rows.map((r) => r.kbId as KbId);
  },

  async mountPlatformKb(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: { id: KbMountId; kbId: KbId; mountedBy: UserId; mountSource?: KbMountSource },
  ): Promise<KbTenantMountRow> {
    const [existing] = await tx
      .select()
      .from(kbTenantMounts)
      .where(tenantWhere(kbTenantMounts, tenantId, eq(kbTenantMounts.kbId, input.kbId), isNull(kbTenantMounts.deletedAt)))
      .limit(1);
    if (existing) return existing;
    const [row] = await tx
      .insert(kbTenantMounts)
      .values({
        id: input.id,
        tenantId,
        kbId: input.kbId,
        mountedBy: input.mountedBy,
        mountSource: input.mountSource ?? 'USER_MANUAL',
      })
      .returning();
    return row!;
  },

  /** 批量幂等挂载平台官方库（单条 INSERT ... ON CONFLICT DO NOTHING 杜绝 N+1 与并发 23505） */
  async mountPlatformKbsBatch(
    tx: AnyDbTx,
    tenantId: TenantId,
    items: readonly {
      readonly id: KbMountId;
      readonly kbId: KbId;
      readonly mountedBy: UserId;
      readonly mountSource: KbMountSource;
    }[],
  ): Promise<KbId[]> {
    if (items.length === 0) return [];
    const valuesSql = items.map(
      (item) => sql`(${item.id}, ${tenantId}, ${item.kbId}, ${item.mountedBy}, ${item.mountSource})`,
    );
    const res = await tx.execute(sql`
      INSERT INTO kb_tenant_mounts (id, tenant_id, kb_id, mounted_by, mount_source)
      VALUES ${sql.join(valuesSql, sql`, `)}
      ON CONFLICT (tenant_id, kb_id) WHERE deleted_at IS NULL DO NOTHING
      RETURNING kb_id
    `);
    const rows = (res as unknown as { rows?: Array<{ kb_id: string }> }).rows ?? [];
    return rows.map((r) => r.kb_id as KbId);
  },

  /** 单次查询租户对目标 kbIds 的最新一条挂载/卸载状态（DISTINCT ON 杜绝 N+1） */
  async listLatestMountStatesByKbIds(
    tx: AnyDbTx,
    tenantId: TenantId,
    kbIds: readonly KbId[],
  ): Promise<Map<KbId, { readonly mountSource: KbMountSource; readonly unmountReason: KbUnmountReason | null; readonly deletedAt: Date | null }>> {
    const map = new Map<
      KbId,
      { readonly mountSource: KbMountSource; readonly unmountReason: KbUnmountReason | null; readonly deletedAt: Date | null }
    >();
    if (kbIds.length === 0) return map;
    const res = await tx.execute(sql`
      SELECT DISTINCT ON (kb_id) kb_id, mount_source, unmount_reason, deleted_at
      FROM kb_tenant_mounts
      WHERE tenant_id = ${tenantId}
        AND kb_id IN (${sql.join(kbIds.map((id) => sql`${id}`), sql`, `)})
      ORDER BY kb_id, created_at DESC, id DESC
    `);
    const rows =
      (
        res as unknown as {
          rows?: Array<{
            kb_id: string;
            mount_source: KbMountSource;
            unmount_reason: KbUnmountReason | null;
            deleted_at: Date | string | null;
          }>;
        }
      ).rows ?? [];
    for (const r of rows) {
      map.set(r.kb_id as KbId, {
        mountSource: r.mount_source,
        unmountReason: r.unmount_reason ?? null,
        deletedAt: r.deleted_at ? new Date(r.deleted_at) : null,
      });
    }
    return map;
  },

  async unmountPlatformKb(
    tx: AnyDbTx,
    tenantId: TenantId,
    kbId: KbId,
    unmountReason: KbUnmountReason = 'USER_MANUAL',
  ): Promise<boolean> {
    const rows = await tx
      .update(kbTenantMounts)
      .set({ deletedAt: new Date(), unmountReason })
      .where(tenantWhere(kbTenantMounts, tenantId, eq(kbTenantMounts.kbId, kbId), isNull(kbTenantMounts.deletedAt)))
      .returning({ id: kbTenantMounts.id });
    return rows.length > 0;
  },

  /** 仅卸载指定官方库中由系统自动挂载（SYSTEM_AUTO）的活跃记录，并写入卸载原因（切行业专用） */
  async unmountSystemAutoKbs(
    tx: AnyDbTx,
    tenantId: TenantId,
    kbIds: readonly KbId[],
    reason: KbUnmountReason,
  ): Promise<KbId[]> {
    if (kbIds.length === 0) return [];
    const rows = await tx
      .update(kbTenantMounts)
      .set({ deletedAt: new Date(), unmountReason: reason })
      .where(
        tenantWhere(
          kbTenantMounts,
          tenantId,
          inArray(kbTenantMounts.kbId, [...kbIds]),
          eq(kbTenantMounts.mountSource, 'SYSTEM_AUTO'),
          isNull(kbTenantMounts.deletedAt),
        ),
      )
      .returning({ kbId: kbTenantMounts.kbId });
    return rows.map((r) => r.kbId as KbId);
  },

  /** 管理端跨租户：删除平台官方行业库时同步清理全部租户挂载关系 */
  async softDeletePlatformMountsByKbPlatform(tx: PlatformTx, kbId: KbId): Promise<number> {
    const rows = await tx
      .update(kbTenantMounts)
      .set({ deletedAt: new Date(), unmountReason: 'PLATFORM_DELETED' })
      .where(and(eq(kbTenantMounts.kbId, kbId), isNull(kbTenantMounts.deletedAt)))
      .returning({ id: kbTenantMounts.id });
    return rows.length;
  },

  /** 管理端/离线批处理：分页拉取全部非平台租户的 ID 与主行业（供存量官方库批量补齐） */
  async listTenantsForOfficialMountBackfillPlatform(
    tx: PlatformTx,
    opts: { readonly platformTenantId: TenantId; readonly limit: number; readonly offset: number },
  ): Promise<Array<{ readonly id: TenantId; readonly industry: TenantIndustry }>> {
    const rows = await tx
      .select({ id: tenants.id, industry: tenants.industry })
      .from(tenants)
      .where(sql`${tenants.id} <> ${opts.platformTenantId}`)
      .orderBy(tenants.createdAt, tenants.id)
      .limit(opts.limit)
      .offset(opts.offset);
    return rows.map((r) => ({ id: r.id as TenantId, industry: r.industry as TenantIndustry }));
  },

  async createReindexJob(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      id: KbReindexJobId;
      kbId: KbId;
      fromIndexVersion: number;
      targetIndexVersion: number;
      fromModelKey: string;
      targetModelKey: string;
      targetDimensions: number;
      billingOwner: KbReindexBillingOwner;
      triggeredBy: UserId;
    },
  ): Promise<KbReindexJobRow> {
    const [row] = await tx
      .insert(kbReindexJobs)
      .values({ ...input, tenantId, status: 'QUEUED' })
      .returning();
    return row!;
  },

  async findReindexJobById(tx: AnyDbTx, tenantId: TenantId, jobId: KbReindexJobId): Promise<KbReindexJobRow | null> {
    const [row] = await tx
      .select()
      .from(kbReindexJobs)
      .where(tenantWhere(kbReindexJobs, tenantId, eq(kbReindexJobs.id, jobId)))
      .limit(1);
    return row ?? null;
  },

  async listReindexJobs(tx: AnyDbTx, tenantId: TenantId, kbId: KbId): Promise<KbReindexJobRow[]> {
    return tx
      .select()
      .from(kbReindexJobs)
      .where(tenantWhere(kbReindexJobs, tenantId, eq(kbReindexJobs.kbId, kbId)))
      .orderBy(desc(kbReindexJobs.createdAt))
      .limit(50);
  },

  async updateReindexJob(
    tx: AnyDbTx,
    tenantId: TenantId,
    jobId: KbReindexJobId,
    patch: {
      status?: KbReindexStatus;
      totalChunks?: number;
      processedChunks?: number;
      errorMessage?: string | null;
      startedAt?: Date;
      completedAt?: Date;
    },
  ): Promise<KbReindexJobRow | null> {
    const [row] = await tx
      .update(kbReindexJobs)
      .set({ ...patch, updatedAt: new Date() })
      // 切换成功后状态不可回退，迟到的消费者不能覆盖已完成记录。
      .where(tenantWhere(kbReindexJobs, tenantId, eq(kbReindexJobs.id, jobId),
        inArray(kbReindexJobs.status, ['QUEUED', 'RUNNING'])))
      .returning();
    return row ?? null;
  },

  /** 失败后再投：把 FAILED 恢复为 QUEUED，避免消费端把失败当成空成功 */
  async recoverFailedReindexJob(
    tx: AnyDbTx,
    tenantId: TenantId,
    jobId: KbReindexJobId,
  ): Promise<KbReindexJobRow | null> {
    const [row] = await tx
      .update(kbReindexJobs)
      .set({ status: 'QUEUED', errorMessage: null, completedAt: null, updatedAt: new Date() })
      .where(tenantWhere(kbReindexJobs, tenantId, eq(kbReindexJobs.id, jobId), eq(kbReindexJobs.status, 'FAILED')))
      .returning();
    return row ?? null;
  },

  /** 管理端跨租户：按 kbId 反查知识库归属（用于触发 Re-index） */
  async findByIdPlatform(tx: PlatformTx, kbId: KbId): Promise<KnowledgeBaseRow | null> {
    const [row] = await tx
      .select()
      .from(knowledgeBases)
      .where(and(eq(knowledgeBases.id, kbId), isNull(knowledgeBases.deletedAt)))
      .limit(1);
    return row ?? null;
  },

  /** 商家端按租户行业正交过滤平台官方库（全行业通用 OR 同主行业含 general OR 历史已挂载） */
  async listPlatformKbsForTenant(
    tx: AnyDbTx,
    platformTenantId: TenantId,
    input: {
      readonly tenantIndustry: TenantIndustry | null;
      readonly mountedKbIds: readonly KbId[];
    },
  ): Promise<KnowledgeBaseRow[]> {
    const visibilityClauses = [isNull(knowledgeBases.industry)];
    if (input.tenantIndustry) {
      visibilityClauses.push(eq(knowledgeBases.industry, input.tenantIndustry));
    }
    if (input.mountedKbIds.length > 0) {
      visibilityClauses.push(inArray(knowledgeBases.id, [...input.mountedKbIds]));
    }
    return tx
      .select()
      .from(knowledgeBases)
      .where(
        tenantWhere(
          knowledgeBases,
          platformTenantId,
          eq(knowledgeBases.scope, 'PLATFORM_SHARED'),
          eq(knowledgeBases.status, 'PUBLISHED'),
          isNull(knowledgeBases.deletedAt),
          or(...visibilityClauses)!,
        ),
      )
      .orderBy(desc(knowledgeBases.createdAt));
  },

  /** 管理端跨租户：聚合租户知识库运行态概览（含全局 summary 与各租户明细） */
  async getTenantsOverviewPlatform(tx: PlatformTx): Promise<AdminKbTenantsOverviewDto> {
    // 同一 pg 事务连接上顺序执行，避免触发 pg@9 并发查询弃用警告
    const tenantRows = await tx
      .select({
        tenantId: knowledgeBases.tenantId,
        kbCount: sql<number>`count(*)::int`,
        docCount: sql<number>`coalesce(sum(${knowledgeBases.docCount}), 0)::int`,
        chunkCount: sql<number>`coalesce(sum(${knowledgeBases.chunkCount}), 0)::int`,
        storageBytes: sql<number>`coalesce(sum(${knowledgeBases.storageBytes}), 0)::bigint`,
      })
      .from(knowledgeBases)
      .where(isNull(knowledgeBases.deletedAt))
      .groupBy(knowledgeBases.tenantId);

    const docSummaryRows = await tx
      .select({
        totalDocs: sql<number>`count(*)::int`,
        processingDocCount: sql<number>`count(*) filter (where ${kbDocuments.status} in ('QUEUED','PARSING','MODERATION','EMBEDDING'))::int`,
        failedDocCount: sql<number>`count(*) filter (where ${kbDocuments.status} = 'FAILED')::int`,
      })
      .from(kbDocuments)
      .where(isNull(kbDocuments.deletedAt));

    const tenantList = tenantRows.map((r) => ({ ...r, storageBytes: Number(r.storageBytes) }));
    const totalKbs = tenantList.reduce((sum, t) => sum + t.kbCount, 0);
    const docRow = docSummaryRows[0];
    return {
      summary: {
        totalKbs,
        totalDocs: docRow?.totalDocs ?? 0,
        processingDocCount: docRow?.processingDocCount ?? 0,
        failedDocCount: docRow?.failedDocCount ?? 0,
      },
      tenants: tenantList,
    };
  },

  /** 管理端跨租户：分页查询脱敏文档清单（含租户/知识库可读名称，严禁返回切片原文） */
  async listDocumentsPlatform(
    tx: PlatformTx,
    filter: { tenantId?: TenantId; keyword?: string; status?: KbDocumentStatus; page: number; pageSize: number },
  ): Promise<{ items: Array<KbDocumentRow & { tenantName: string | null; kbName: string | null }>; total: number }> {
    const conds = [isNull(kbDocuments.deletedAt)];
    if (filter.tenantId) conds.push(eq(kbDocuments.tenantId, filter.tenantId));
    if (filter.status) conds.push(eq(kbDocuments.status, filter.status));
    const trimmed = filter.keyword?.trim();
    if (trimmed) {
      const pattern = `%${escapeLikePattern(trimmed)}%`;
      conds.push(
        or(
          ilike(tenants.name, pattern),
          eq(kbDocuments.tenantId, trimmed),
          ilike(knowledgeBases.name, pattern),
          ilike(kbDocuments.title, pattern),
        )!,
      );
    }
    const whereClause = and(...conds);

    const [cnt] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(kbDocuments)
      .leftJoin(tenants, eq(kbDocuments.tenantId, tenants.id))
      .leftJoin(knowledgeBases, eq(kbDocuments.kbId, knowledgeBases.id))
      .where(whereClause);

    const rows = await tx
      .select({
        doc: kbDocuments,
        tenantName: tenants.name,
        kbName: knowledgeBases.name,
      })
      .from(kbDocuments)
      .leftJoin(tenants, eq(kbDocuments.tenantId, tenants.id))
      .leftJoin(knowledgeBases, eq(kbDocuments.kbId, knowledgeBases.id))
      .where(whereClause)
      .orderBy(desc(kbDocuments.updatedAt))
      .limit(filter.pageSize)
      .offset((filter.page - 1) * filter.pageSize);

    return {
      items: rows.map((r) => ({
        ...r.doc,
        tenantName: r.tenantName ?? null,
        kbName: r.kbName ?? null,
      })),
      total: cnt?.total ?? 0,
    };
  },

  /** 管理端/商家端：检索观测汇总（7/30 天） */
  async getSearchAnalytics(
    tx: AnyDbTx,
    tenantId: TenantId,
    since: Date,
  ): Promise<{ totalSearches: number; zeroHitCount: number; p95LatencyMs: number }> {
    const [row] = await tx
      .select({
        totalSearches: sql<number>`count(*)::int`,
        zeroHitCount: sql<number>`count(*) filter (where ${kbSearchLogs.isZeroHit} = true)::int`,
        p95LatencyMs: sql<number>`coalesce(percentile_cont(0.95) within group (order by ${kbSearchLogs.latencyMs}), 0)::int`,
      })
      .from(kbSearchLogs)
      .where(tenantWhere(kbSearchLogs, tenantId, sql`${kbSearchLogs.createdAt} >= ${since}`));
    return {
      totalSearches: row?.totalSearches ?? 0,
      zeroHitCount: row?.zeroHitCount ?? 0,
      p95LatencyMs: row?.p95LatencyMs ?? 0,
    };
  },

  /** 管理端/商家端：高频零命中查询 Top */
  async listTopZeroHitQueries(
    tx: AnyDbTx,
    tenantId: TenantId,
    since: Date,
    limit = 10,
  ): Promise<Array<{ querySummary: string; count: number }>> {
    const rows = await tx
      .select({
        querySummary: kbSearchLogs.querySummary,
        count: sql<number>`count(*)::int`,
      })
      .from(kbSearchLogs)
      .where(
        tenantWhere(kbSearchLogs, tenantId, eq(kbSearchLogs.isZeroHit, true), sql`${kbSearchLogs.createdAt} >= ${since}`),
      )
      .groupBy(kbSearchLogs.querySummary)
      .orderBy(desc(sql`count(*)`))
      .limit(limit);
    return rows;
  },

  /** 商家端：按关键字筛选文档（避免重复引用 ilike） */
  async searchDocsByKeyword(
    tx: AnyDbTx,
    tenantId: TenantId,
    kbId: KbId,
    keyword: string,
    limit = 20,
  ): Promise<KbDocumentRow[]> {
    return tx
      .select()
      .from(kbDocuments)
      .where(
        tenantWhere(
          kbDocuments,
          tenantId,
          eq(kbDocuments.kbId, kbId),
          isNull(kbDocuments.deletedAt),
          ilike(kbDocuments.title, `%${keyword}%`),
        ),
      )
      .orderBy(desc(kbDocuments.updatedAt))
      .limit(limit);
  },
};
