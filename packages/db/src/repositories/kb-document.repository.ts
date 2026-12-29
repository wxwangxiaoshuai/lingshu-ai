import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type {
  FileId,
  KbAssetMediaType,
  KbChildChunkId,
  KbChunkAssetId,
  KbChunkEnabledFilter,
  KbChunkType,
  KbChunkVectorId,
  KbDocumentId,
  KbDocumentContentKind,
  KbDocumentStatus,
  KbDocumentStatusGroup,
  KbId,
  KbMetadata,
  KbParentChunkId,
  KbSourceChannel,
  KbSourceType,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx } from '../client.js';
import {
  kbChildChunks,
  kbChunkAssets,
  kbChunkVectors,
  kbDocuments,
  kbParentChunks,
  knowledgeBases,
  type KbChildChunkRow,
  type KbChunkAssetRow,
  type KbDocumentRow,
  type KbParentChunkRow,
} from '../schema/kb.js';
import { tenantWhere } from '../tenant-scope.js';

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

const DOCUMENT_STATUS_GROUP_MAP: Readonly<Record<KbDocumentStatusGroup, readonly KbDocumentStatus[]>> = {
  PROCESSING: ['QUEUED', 'PARSING', 'MODERATION', 'EMBEDDING'],
  READY: ['READY'],
  ATTENTION: ['FAILED', 'REJECTED_UNSAFE'],
};

/** 知识文档、父/子切片、多模态资产与多版本向量仓储 */
export const kbDocumentRepository = {
  async createDocument(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      id: KbDocumentId;
      kbId: KbId;
      title: string;
      sourceType: KbSourceType;
      sourceChannel: KbSourceChannel;
      storageFileId?: FileId | null;
      originalFileName?: string | null;
      mimeType?: string | null;
      fileSizeBytes?: number;
      contentHash?: string | null;
      metadataJson?: KbMetadata;
      effectiveFrom?: Date | null;
      expiresAt?: Date | null;
      createdBy: UserId;
    },
  ): Promise<KbDocumentRow> {
    const [row] = await tx
      .insert(kbDocuments)
      .values({
        id: input.id,
        tenantId,
        kbId: input.kbId,
        title: input.title,
        sourceType: input.sourceType,
        sourceChannel: input.sourceChannel,
        storageFileId: input.storageFileId ?? null,
        originalFileName: input.originalFileName ?? null,
        mimeType: input.mimeType ?? null,
        fileSizeBytes: input.fileSizeBytes ?? 0,
        contentHash: input.contentHash ?? null,
        metadataJson: input.metadataJson ?? {},
        effectiveFrom: input.effectiveFrom ?? null,
        expiresAt: input.expiresAt ?? null,
        createdBy: input.createdBy,
      })
      .returning();
    return row!;
  },

  async findDocumentById(tx: AnyDbTx, tenantId: TenantId, docId: KbDocumentId): Promise<KbDocumentRow | null> {
    const [row] = await tx
      .select()
      .from(kbDocuments)
      .where(tenantWhere(kbDocuments, tenantId, eq(kbDocuments.id, docId), isNull(kbDocuments.deletedAt)))
      .limit(1);
    return row ?? null;
  },

  /** 含软删行按 ID 查询（专供官方库 Seed 识别已软删文档，避免主键 23505 冲突） */
  async findDocumentByIdIncludingDeleted(
    tx: AnyDbTx,
    tenantId: TenantId,
    docId: KbDocumentId,
  ): Promise<KbDocumentRow | null> {
    const [row] = await tx
      .select()
      .from(kbDocuments)
      .where(tenantWhere(kbDocuments, tenantId, eq(kbDocuments.id, docId)))
      .limit(1);
    return row ?? null;
  },

  /** 版本分配与原文写入共用事务，同一文档的并发覆盖必须依次取得新版本。 */
  async lockForOverride(tx: AnyDbTx, tenantId: TenantId, docId: KbDocumentId) {
    const [row] = await tx
      .select()
      .from(kbDocuments)
      .where(tenantWhere(kbDocuments, tenantId, eq(kbDocuments.id, docId), isNull(kbDocuments.deletedAt)))
      .for('update');
    return row ?? null;
  },

  async findDocumentByContentHash(
    tx: AnyDbTx,
    tenantId: TenantId,
    kbId: KbId,
    contentHash: string,
  ): Promise<KbDocumentRow | null> {
    const [row] = await tx
      .select()
      .from(kbDocuments)
      .where(
        tenantWhere(
          kbDocuments,
          tenantId,
          eq(kbDocuments.kbId, kbId),
          eq(kbDocuments.contentHash, contentHash),
          // 仅活跃或处理中的文档参与指纹去重；历史 FAILED / REJECTED_UNSAFE 文档不得阻断商家重新上传（FR-15 / BR-13）
          inArray(kbDocuments.status, ['QUEUED', 'PARSING', 'MODERATION', 'EMBEDDING', 'READY']),
          isNull(kbDocuments.deletedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async listDocuments(
    tx: AnyDbTx,
    tenantId: TenantId,
    kbId: KbId,
    filter: {
      status?: KbDocumentStatus;
      statusGroup?: KbDocumentStatusGroup;
      sourceType?: KbSourceType;
      contentKind?: KbDocumentContentKind;
      keyword?: string;
      page: number;
      pageSize: number;
    },
  ): Promise<{ items: KbDocumentRow[]; total: number }> {
    const conds = [eq(kbDocuments.kbId, kbId), isNull(kbDocuments.deletedAt)];
    if (filter.status) {
      conds.push(eq(kbDocuments.status, filter.status));
    } else if (filter.statusGroup) {
      conds.push(inArray(kbDocuments.status, [...DOCUMENT_STATUS_GROUP_MAP[filter.statusGroup]]));
    }
    if (filter.sourceType) conds.push(eq(kbDocuments.sourceType, filter.sourceType));
    // 问答批次不是资料文档：资料页排除，标准问答页只看尚未拆开的导入记录
    if (filter.contentKind === 'material') conds.push(ne(kbDocuments.sourceType, 'QA_SET'));
    if (filter.contentKind === 'qa_batch') conds.push(eq(kbDocuments.sourceType, 'QA_SET'));
    const trimmed = filter.keyword?.trim();
    if (trimmed) {
      const pattern = `%${escapeLikePattern(trimmed)}%`;
      conds.push(ilike(kbDocuments.title, pattern));
    }
    const whereClause = tenantWhere(kbDocuments, tenantId, ...conds);
    const [cnt] = await tx.select({ total: sql<number>`count(*)::int` }).from(kbDocuments).where(whereClause);
    const items = await tx
      .select()
      .from(kbDocuments)
      .where(whereClause)
      .orderBy(desc(kbDocuments.createdAt))
      .limit(filter.pageSize)
      .offset((filter.page - 1) * filter.pageSize);
    return { items, total: cnt?.total ?? 0 };
  },

  async updateDocument(
    tx: AnyDbTx,
    tenantId: TenantId,
    docId: KbDocumentId,
    patch: Partial<{
      title: string;
      storageFileId: FileId | null;
      originalFileName: string | null;
      mimeType: string | null;
      fileSizeBytes: number;
      pageCount: number;
      charCount: number;
      contentHash: string | null;
      activeVersion: number;
      latestVersion: number;
      status: KbDocumentStatus;
      parsingProgressJson: Record<string, unknown>;
      errorCode: string | null;
      errorMessage: string | null;
      moderationReasonJson: Record<string, unknown> | null;
      metadataJson: KbMetadata;
      effectiveFrom: Date | null;
      expiresAt: Date | null;
      activeHoldId: string | null;
    }>,
  ): Promise<KbDocumentRow | null> {
    const [row] = await tx
      .update(kbDocuments)
      .set({ ...patch, updatedAt: new Date() })
      .where(tenantWhere(kbDocuments, tenantId, eq(kbDocuments.id, docId), isNull(kbDocuments.deletedAt)))
      .returning();
    return row ?? null;
  },

  /** 重跑资格必须在更新时复验，避免迟到的请求覆盖已发布版本。 */
  async retryFailedVersion(tx: AnyDbTx, tenantId: TenantId, docId: KbDocumentId, targetVersion: number) {
    const [row] = await tx
      .update(kbDocuments)
      .set({ status: 'QUEUED', errorCode: null, errorMessage: null, updatedAt: new Date() })
      .where(
        tenantWhere(
          kbDocuments,
          tenantId,
          eq(kbDocuments.id, docId),
          isNull(kbDocuments.deletedAt),
          eq(kbDocuments.status, 'FAILED'),
          eq(kbDocuments.latestVersion, targetVersion),
          lt(kbDocuments.activeVersion, targetVersion),
        ),
      )
      .returning();
    return row ?? null;
  },

  /** 满槽延迟只允许仍排队且未发布的文档保持 QUEUED，避免覆盖处理中或已发布状态 */
  async markQueuedIfStillQueued(
    tx: AnyDbTx,
    tenantId: TenantId,
    docId: KbDocumentId,
    targetVersion: number,
  ): Promise<boolean> {
    const rows = await tx
      .update(kbDocuments)
      .set({ status: 'QUEUED', updatedAt: new Date() })
      .where(
        tenantWhere(
          kbDocuments,
          tenantId,
          eq(kbDocuments.id, docId),
          isNull(kbDocuments.deletedAt),
          eq(kbDocuments.status, 'QUEUED'),
          lt(kbDocuments.activeVersion, targetVersion),
        ),
      )
      .returning({ id: kbDocuments.id });
    return rows.length > 0;
  },

  /** 结算完成后摘掉冻结指针。已删除文档也要摘，否则补结会反复命中同一快照 */
  async clearActiveHoldId(tx: AnyDbTx, tenantId: TenantId, docId: KbDocumentId): Promise<void> {
    await tx
      .update(kbDocuments)
      .set({ activeHoldId: null, updatedAt: new Date() })
      .where(tenantWhere(kbDocuments, tenantId, eq(kbDocuments.id, docId)));
  },

  async softDeleteDocument(tx: AnyDbTx, tenantId: TenantId, docId: KbDocumentId): Promise<boolean> {
    const now = new Date();
    const rows = await tx
      .update(kbDocuments)
      .set({ deletedAt: now, updatedAt: now })
      .where(tenantWhere(kbDocuments, tenantId, eq(kbDocuments.id, docId), isNull(kbDocuments.deletedAt)))
      .returning({ id: kbDocuments.id });
    if (rows.length === 0) return false;
    await tx
      .update(kbParentChunks)
      .set({ deletedAt: now, isEnabled: false, updatedAt: now })
      .where(tenantWhere(kbParentChunks, tenantId, eq(kbParentChunks.documentId, docId), isNull(kbParentChunks.deletedAt)));
    await tx
      .update(kbChildChunks)
      .set({ deletedAt: now, isEnabled: false, updatedAt: now })
      .where(tenantWhere(kbChildChunks, tenantId, eq(kbChildChunks.documentId, docId), isNull(kbChildChunks.deletedAt)));
    await tx
      .update(kbChunkVectors)
      .set({ isActive: false })
      .where(tenantWhere(kbChunkVectors, tenantId, eq(kbChunkVectors.documentId, docId)));
    await tx
      .update(kbChunkAssets)
      .set({ deletedAt: now })
      .where(tenantWhere(kbChunkAssets, tenantId, eq(kbChunkAssets.documentId, docId), isNull(kbChunkAssets.deletedAt)));
    return true;
  },

  async insertParentChunks(
    tx: AnyDbTx,
    tenantId: TenantId,
    rows: readonly {
      id: KbParentChunkId;
      kbId: KbId;
      documentId: KbDocumentId;
      docVersion: number;
      chunkIndex: number;
      chunkType: KbChunkType;
      sectionPath: readonly string[];
      pageStart?: number | null;
      pageEnd?: number | null;
      content: string;
      qaQuestion?: string | null;
      qaSimilarQuestions?: readonly string[];
      qaAnswer?: string | null;
      metadataJson?: KbMetadata;
      effectiveFrom?: Date | null;
      expiresAt?: Date | null;
    }[],
  ): Promise<void> {
    if (rows.length === 0) return;
    await tx.insert(kbParentChunks).values(
      rows.map((r) => ({
        id: r.id,
        tenantId,
        kbId: r.kbId,
        documentId: r.documentId,
        docVersion: r.docVersion,
        chunkIndex: r.chunkIndex,
        chunkType: r.chunkType,
        sectionPath: [...r.sectionPath],
        pageStart: r.pageStart ?? null,
        pageEnd: r.pageEnd ?? null,
        content: r.content,
        qaQuestion: r.qaQuestion ?? null,
        qaSimilarQuestions: [...(r.qaSimilarQuestions ?? [])],
        qaAnswer: r.qaAnswer ?? null,
        metadataJson: r.metadataJson ?? {},
        effectiveFrom: r.effectiveFrom ?? null,
        expiresAt: r.expiresAt ?? null,
      })),
    );
  },

  async insertChildChunks(
    tx: AnyDbTx,
    tenantId: TenantId,
    rows: readonly {
      id: KbChildChunkId;
      kbId: KbId;
      documentId: KbDocumentId;
      parentChunkId: KbParentChunkId;
      docVersion: number;
      chunkIndex: number;
      chunkType: KbChunkType;
      sectionPath: readonly string[];
      pageNo?: number | null;
      content: string;
      tokenString: string;
      isEnabled?: boolean;
      effectiveFrom?: Date | null;
      expiresAt?: Date | null;
    }[],
  ): Promise<void> {
    if (rows.length === 0) return;
    for (const r of rows) {
      await tx.execute(sql`
        INSERT INTO kb_child_chunks (
          id, tenant_id, kb_id, document_id, parent_chunk_id, doc_version, chunk_index,
          chunk_type, section_path, page_no, content, search_tokens, is_enabled, effective_from, expires_at
        ) VALUES (
          ${r.id}, ${tenantId}, ${r.kbId}, ${r.documentId}, ${r.parentChunkId}, ${r.docVersion}, ${r.chunkIndex},
          ${r.chunkType}, ${sql`ARRAY[${sql.join(r.sectionPath.map((s) => sql`${s}`), sql`, `)}]::text[]`},
          ${r.pageNo ?? null}, ${r.content}, to_tsvector('simple', ${r.tokenString}),
          ${r.isEnabled ?? true}, ${r.effectiveFrom ?? null}, ${r.expiresAt ?? null}
        )
      `);
    }
  },

  async insertChunkVectors(
    tx: AnyDbTx,
    tenantId: TenantId,
    rows: readonly {
      id: KbChunkVectorId;
      kbId: KbId;
      documentId: KbDocumentId;
      childChunkId: KbChildChunkId;
      docVersion: number;
      indexVersion: number;
      embeddingModelKey: string;
      embeddingDimensions: number;
      embedding: readonly number[];
      isActive?: boolean;
    }[],
  ): Promise<void> {
    if (rows.length === 0) return;
    await tx
      .insert(kbChunkVectors)
      .values(
        rows.map((r) => ({
          id: r.id,
          tenantId,
          kbId: r.kbId,
          documentId: r.documentId,
          childChunkId: r.childChunkId,
          docVersion: r.docVersion,
          indexVersion: r.indexVersion,
          embeddingModelKey: r.embeddingModelKey,
          embeddingDimensions: r.embeddingDimensions,
          embedding: [...r.embedding],
          isActive: r.isActive ?? true,
        })),
      )
      .onConflictDoNothing();
  },

  async insertChunkAssets(
    tx: AnyDbTx,
    tenantId: TenantId,
    rows: readonly {
      id: KbChunkAssetId;
      kbId: KbId;
      documentId: KbDocumentId;
      parentChunkId: KbParentChunkId;
      docVersion: number;
      mediaType: KbAssetMediaType;
      storageFileId: FileId;
      pageNo?: number | null;
      caption?: string | null;
      vlmDescription?: string | null;
      sortOrder: number;
    }[],
  ): Promise<void> {
    if (rows.length === 0) return;
    await tx.insert(kbChunkAssets).values(
      rows.map((r) => ({
        id: r.id,
        tenantId,
        kbId: r.kbId,
        documentId: r.documentId,
        parentChunkId: r.parentChunkId,
        docVersion: r.docVersion,
        mediaType: r.mediaType,
        storageFileId: r.storageFileId,
        pageNo: r.pageNo ?? null,
        caption: r.caption ?? null,
        vlmDescription: r.vlmDescription ?? null,
        sortOrder: r.sortOrder,
      })),
    );
  },

  /** 原子版本翻切后软删旧版本父/子切片与资产并停用旧向量 */
  async retirePreviousVersions(
    tx: AnyDbTx,
    tenantId: TenantId,
    docId: KbDocumentId,
    keepVersion: number,
  ): Promise<void> {
    const now = new Date();
    await tx
      .update(kbParentChunks)
      .set({ deletedAt: now, isEnabled: false, updatedAt: now })
      .where(
        tenantWhere(
          kbParentChunks,
          tenantId,
          eq(kbParentChunks.documentId, docId),
          lt(kbParentChunks.docVersion, keepVersion),
          isNull(kbParentChunks.deletedAt),
        ),
      );
    await tx
      .update(kbChildChunks)
      .set({ deletedAt: now, isEnabled: false, updatedAt: now })
      .where(
        tenantWhere(
          kbChildChunks,
          tenantId,
          eq(kbChildChunks.documentId, docId),
          lt(kbChildChunks.docVersion, keepVersion),
          isNull(kbChildChunks.deletedAt),
        ),
      );
    await tx
      .delete(kbChunkVectors)
      .where(
        tenantWhere(kbChunkVectors, tenantId, eq(kbChunkVectors.documentId, docId), lt(kbChunkVectors.docVersion, keepVersion)),
      );
    await tx
      .update(kbChunkAssets)
      .set({ deletedAt: now })
      .where(
        tenantWhere(
          kbChunkAssets,
          tenantId,
          eq(kbChunkAssets.documentId, docId),
          lt(kbChunkAssets.docVersion, keepVersion),
          isNull(kbChunkAssets.deletedAt),
        ),
      );
  },

  async listParentChunksByDoc(
    tx: AnyDbTx,
    tenantId: TenantId,
    docId: KbDocumentId,
    docVersion: number,
    page: number,
    pageSize: number,
    filter?: { readonly keyword?: string; readonly enabled?: KbChunkEnabledFilter },
  ): Promise<{ items: KbParentChunkRow[]; total: number }> {
    const conds = [
      eq(kbParentChunks.documentId, docId),
      eq(kbParentChunks.docVersion, docVersion),
      isNull(kbParentChunks.deletedAt),
    ];
    if (filter?.enabled === 'enabled') conds.push(eq(kbParentChunks.isEnabled, true));
    if (filter?.enabled === 'disabled') conds.push(eq(kbParentChunks.isEnabled, false));
    const trimmed = filter?.keyword?.trim();
    if (trimmed) {
      const pattern = `%${escapeLikePattern(trimmed)}%`;
      conds.push(ilike(kbParentChunks.content, pattern));
    }
    const whereClause = tenantWhere(kbParentChunks, tenantId, ...conds);
    const [cnt] = await tx.select({ total: sql<number>`count(*)::int` }).from(kbParentChunks).where(whereClause);
    const items = await tx
      .select()
      .from(kbParentChunks)
      .where(whereClause)
      .orderBy(asc(kbParentChunks.chunkIndex))
      .limit(pageSize)
      .offset((page - 1) * pageSize);
    return { items, total: cnt?.total ?? 0 };
  },

  async listQaParentChunks(
    tx: AnyDbTx,
    tenantId: TenantId,
    kbId: KbId,
    page: number,
    pageSize: number,
    keyword?: string,
  ): Promise<{ items: KbParentChunkRow[]; total: number }> {
    const conds = [
      eq(kbParentChunks.kbId, kbId),
      eq(kbParentChunks.chunkType, 'QA'),
      isNull(kbParentChunks.deletedAt),
    ];
    const trimmed = keyword?.trim();
    if (trimmed) {
      const pattern = `%${escapeLikePattern(trimmed)}%`;
      const matchCond = or(
        ilike(kbParentChunks.qaQuestion, pattern),
        ilike(kbParentChunks.qaAnswer, pattern),
        sql`array_to_string(${kbParentChunks.qaSimilarQuestions}, ' ') ILIKE ${pattern} ESCAPE '\\'`,
      );
      if (matchCond) conds.push(matchCond);
    }
    const whereClause = tenantWhere(kbParentChunks, tenantId, ...conds);
    const [cnt] = await tx.select({ total: sql<number>`count(*)::int` }).from(kbParentChunks).where(whereClause);
    const items = await tx
      .select()
      .from(kbParentChunks)
      .where(whereClause)
      .orderBy(desc(kbParentChunks.createdAt))
      .limit(pageSize)
      .offset((page - 1) * pageSize);
    return { items, total: cnt?.total ?? 0 };
  },

  /** 删除单条标准问答切片：同事务软删父/子切片与内嵌资产，并失活对应向量索引 */
  async softDeleteQaParentChunk(
    tx: AnyDbTx,
    tenantId: TenantId,
    kbId: KbId,
    chunkId: KbParentChunkId,
  ): Promise<boolean> {
    const now = new Date();
    const deletedParents = await tx
      .update(kbParentChunks)
      .set({ deletedAt: now, isEnabled: false, updatedAt: now })
      .where(
        tenantWhere(
          kbParentChunks,
          tenantId,
          eq(kbParentChunks.id, chunkId),
          eq(kbParentChunks.kbId, kbId),
          eq(kbParentChunks.chunkType, 'QA'),
          isNull(kbParentChunks.deletedAt),
        ),
      )
      .returning({ id: kbParentChunks.id });
    if (deletedParents.length === 0) return false;

    const childRows = await tx
      .update(kbChildChunks)
      .set({ deletedAt: now, isEnabled: false, updatedAt: now })
      .where(
        tenantWhere(
          kbChildChunks,
          tenantId,
          eq(kbChildChunks.parentChunkId, chunkId),
          isNull(kbChildChunks.deletedAt),
        ),
      )
      .returning({ id: kbChildChunks.id });
    if (childRows.length > 0) {
      await tx
        .update(kbChunkVectors)
        .set({ isActive: false })
        .where(
          tenantWhere(
            kbChunkVectors,
            tenantId,
            inArray(kbChunkVectors.childChunkId, childRows.map((c) => c.id)),
          ),
        );
    }
    await tx
      .update(kbChunkAssets)
      .set({ deletedAt: now })
      .where(
        tenantWhere(
          kbChunkAssets,
          tenantId,
          eq(kbChunkAssets.parentChunkId, chunkId),
          isNull(kbChunkAssets.deletedAt),
        ),
      );
    return true;
  },

  async findParentChunkById(tx: AnyDbTx, tenantId: TenantId, chunkId: KbParentChunkId): Promise<KbParentChunkRow | null> {
    const [row] = await tx
      .select()
      .from(kbParentChunks)
      .where(tenantWhere(kbParentChunks, tenantId, eq(kbParentChunks.id, chunkId), isNull(kbParentChunks.deletedAt)))
      .limit(1);
    return row ?? null;
  },

  async updateParentChunkAndChildrenFlags(
    tx: AnyDbTx,
    tenantId: TenantId,
    chunkId: KbParentChunkId,
    patch: Partial<{
      content: string;
      qaQuestion: string | null;
      qaSimilarQuestions: string[];
      qaAnswer: string | null;
      isEnabled: boolean;
      metadataJson: KbMetadata;
      effectiveFrom: Date | null;
      expiresAt: Date | null;
    }>,
  ): Promise<KbParentChunkRow | null> {
    const now = new Date();
    const [row] = await tx
      .update(kbParentChunks)
      .set({ ...patch, updatedAt: now })
      .where(tenantWhere(kbParentChunks, tenantId, eq(kbParentChunks.id, chunkId), isNull(kbParentChunks.deletedAt)))
      .returning();
    if (!row) return null;

    if (patch.isEnabled !== undefined || patch.effectiveFrom !== undefined || patch.expiresAt !== undefined) {
      await tx
        .update(kbChildChunks)
        .set({
          ...(patch.isEnabled !== undefined ? { isEnabled: patch.isEnabled } : {}),
          ...(patch.effectiveFrom !== undefined ? { effectiveFrom: patch.effectiveFrom } : {}),
          ...(patch.expiresAt !== undefined ? { expiresAt: patch.expiresAt } : {}),
          updatedAt: now,
        })
        .where(tenantWhere(kbChildChunks, tenantId, eq(kbChildChunks.parentChunkId, chunkId), isNull(kbChildChunks.deletedAt)));
      if (patch.isEnabled !== undefined) {
        const children = await tx
          .select({ id: kbChildChunks.id })
          .from(kbChildChunks)
          .where(tenantWhere(kbChildChunks, tenantId, eq(kbChildChunks.parentChunkId, chunkId)));
        if (children.length > 0) {
          await tx
            .update(kbChunkVectors)
            .set({ isActive: patch.isEnabled })
            .where(
              tenantWhere(kbChunkVectors, tenantId, inArray(kbChunkVectors.childChunkId, children.map((c) => c.id))),
            );
        }
      }
    }
    return row;
  },

  async replaceChildrenForParent(
    tx: AnyDbTx,
    tenantId: TenantId,
    parentChunkId: KbParentChunkId,
  ): Promise<void> {
    const oldChildren = await tx
      .select({ id: kbChildChunks.id })
      .from(kbChildChunks)
      .where(tenantWhere(kbChildChunks, tenantId, eq(kbChildChunks.parentChunkId, parentChunkId)));
    if (oldChildren.length > 0) {
      await tx
        .delete(kbChunkVectors)
        .where(tenantWhere(kbChunkVectors, tenantId, inArray(kbChunkVectors.childChunkId, oldChildren.map((c) => c.id))));
    }
    await tx
      .delete(kbChildChunks)
      .where(tenantWhere(kbChildChunks, tenantId, eq(kbChildChunks.parentChunkId, parentChunkId)));
  },

  async findAssetById(tx: AnyDbTx, tenantId: TenantId, assetId: KbChunkAssetId): Promise<KbChunkAssetRow | null> {
    const [row] = await tx
      .select()
      .from(kbChunkAssets)
      .where(tenantWhere(kbChunkAssets, tenantId, eq(kbChunkAssets.id, assetId), isNull(kbChunkAssets.deletedAt)))
      .limit(1);
    return row ?? null;
  },

  async findPublishedPlatformAssetById(
    tx: AnyDbTx,
    platformTenantId: TenantId,
    assetId: KbChunkAssetId,
    mountedKbIds: readonly KbId[],
  ): Promise<KbChunkAssetRow | null> {
    if (mountedKbIds.length === 0) return null;
    const [row] = await tx
      .select()
      .from(kbChunkAssets)
      .where(
        tenantWhere(
          kbChunkAssets,
          platformTenantId,
          eq(kbChunkAssets.id, assetId),
          inArray(kbChunkAssets.kbId, [...mountedKbIds]),
          isNull(kbChunkAssets.deletedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  /** Re-index 专用：拉取尚未生成 targetIndexVersion 向量的活跃子切片批次 */
  async listMissingVectorChildrenBatch(
    tx: AnyDbTx,
    tenantId: TenantId,
    kbId: KbId,
    targetIndexVersion: number,
    limit = 64,
  ): Promise<KbChildChunkRow[]> {
    const result = await tx.execute(sql`
      SELECT c.*
      FROM kb_child_chunks c
      INNER JOIN kb_documents d
        ON d.id = c.document_id AND d.tenant_id = c.tenant_id
      WHERE c.tenant_id = ${tenantId}
        AND c.kb_id = ${kbId}
        AND c.deleted_at IS NULL
        AND c.is_enabled = TRUE
        AND d.deleted_at IS NULL
        -- 零停机覆盖不变量（FR-06/BR-07）：覆盖构建期间旧版 active_version 仍需被 Re-index 覆盖，避免切换后遗漏活跃文档
        AND d.active_version > 0
        AND d.active_version = c.doc_version
        AND NOT EXISTS (
          SELECT 1 FROM kb_chunk_vectors v
          WHERE v.tenant_id = ${tenantId}
            AND v.child_chunk_id = c.id
            AND v.index_version = ${targetIndexVersion}
        )
      ORDER BY c.id ASC
      LIMIT ${limit}
    `);
    return result.rows.map((r) => ({
      id: String(r.id),
      tenantId: String(r.tenant_id),
      kbId: String(r.kb_id),
      documentId: String(r.document_id),
      parentChunkId: String(r.parent_chunk_id),
      docVersion: Number(r.doc_version),
      chunkIndex: Number(r.chunk_index),
      chunkType: r.chunk_type as KbChunkType,
      sectionPath: (r.section_path as string[]) ?? [],
      pageNo: r.page_no === null ? null : Number(r.page_no),
      content: String(r.content),
      searchTokens: String(r.search_tokens ?? ''),
      isEnabled: Boolean(r.is_enabled),
      effectiveFrom: r.effective_from ? new Date(String(r.effective_from)) : null,
      expiresAt: r.expires_at ? new Date(String(r.expires_at)) : null,
      hitCount: Number(r.hit_count ?? 0),
      lastHitAt: r.last_hit_at ? new Date(String(r.last_hit_at)) : null,
      createdAt: new Date(String(r.created_at)),
      updatedAt: new Date(String(r.updated_at)),
      deletedAt: r.deleted_at ? new Date(String(r.deleted_at)) : null,
    }));
  },

  async deleteObsoleteIndexVectors(
    tx: AnyDbTx,
    tenantId: TenantId,
    kbId: KbId,
    belowIndexVersion: number,
  ): Promise<void> {
    await tx
      .delete(kbChunkVectors)
      .where(
        tenantWhere(
          kbChunkVectors,
          tenantId,
          eq(kbChunkVectors.kbId, kbId),
          lt(kbChunkVectors.indexVersion, belowIndexVersion),
        ),
      );
  },

  async deleteVectorsByKb(tx: AnyDbTx, tenantId: TenantId, kbId: KbId): Promise<void> {
    await tx.delete(kbChunkVectors).where(tenantWhere(kbChunkVectors, tenantId, eq(kbChunkVectors.kbId, kbId)));
  },

  async listAssetsByParentIds(
    tx: AnyDbTx,
    tenantId: TenantId,
    parentIds: readonly KbParentChunkId[],
  ): Promise<KbChunkAssetRow[]> {
    if (parentIds.length === 0) return [];
    return tx
      .select()
      .from(kbChunkAssets)
      .where(
        tenantWhere(kbChunkAssets, tenantId, inArray(kbChunkAssets.parentChunkId, [...parentIds]), isNull(kbChunkAssets.deletedAt)),
      )
      .orderBy(asc(kbChunkAssets.sortOrder));
  },

  async listTopHitDocuments(tx: AnyDbTx, tenantId: TenantId, limit = 10): Promise<KbDocumentRow[]> {
    return tx
      .select()
      .from(kbDocuments)
      .where(tenantWhere(kbDocuments, tenantId, isNull(kbDocuments.deletedAt), sql`${kbDocuments.hitCount} > 0`))
      .orderBy(desc(kbDocuments.hitCount))
      .limit(limit);
  },

  /** 批量查询知识引用卡片对应的文档与父切片权限及存活状态（不滤除 deletedAt，供读路径按当前读者重校验） */
  async findCitationAccessStates(
    tx: AnyDbTx,
    tenantId: TenantId,
    documentIds: readonly KbDocumentId[],
    chunkIds: readonly KbParentChunkId[],
  ): Promise<{
    readonly documents: Map<
      string,
      {
        readonly id: string;
        readonly kbId: string;
        readonly status: string;
        readonly activeVersion: number;
        readonly effectiveFrom: Date | null;
        readonly expiresAt: Date | null;
        readonly deletedAt: Date | null;
        readonly storeId: string | null;
        readonly kbStatus: string | null;
        readonly kbDeletedAt: Date | null;
      }
    >;
    readonly chunks: Map<
      string,
      {
        readonly id: string;
        readonly documentId: string;
        readonly isEnabled: boolean;
        readonly docVersion: number;
        readonly effectiveFrom: Date | null;
        readonly expiresAt: Date | null;
        readonly deletedAt: Date | null;
      }
    >;
  }> {
    const uniqueDocIds = [...new Set(documentIds)];
    const uniqueChunkIds = [...new Set(chunkIds)];
    const [docRows, chunkRows] = await Promise.all([
      uniqueDocIds.length > 0
        ? tx
            .select({
              id: kbDocuments.id,
              kbId: kbDocuments.kbId,
              status: kbDocuments.status,
              activeVersion: kbDocuments.activeVersion,
              effectiveFrom: kbDocuments.effectiveFrom,
              expiresAt: kbDocuments.expiresAt,
              deletedAt: kbDocuments.deletedAt,
              storeId: knowledgeBases.storeId,
              kbStatus: knowledgeBases.status,
              kbDeletedAt: knowledgeBases.deletedAt,
            })
            .from(kbDocuments)
            .leftJoin(
              knowledgeBases,
              and(eq(knowledgeBases.id, kbDocuments.kbId), eq(knowledgeBases.tenantId, tenantId)),
            )
            .where(tenantWhere(kbDocuments, tenantId, inArray(kbDocuments.id, uniqueDocIds)))
        : Promise.resolve([]),
      uniqueChunkIds.length > 0
        ? tx
            .select({
              id: kbParentChunks.id,
              documentId: kbParentChunks.documentId,
              isEnabled: kbParentChunks.isEnabled,
              docVersion: kbParentChunks.docVersion,
              effectiveFrom: kbParentChunks.effectiveFrom,
              expiresAt: kbParentChunks.expiresAt,
              deletedAt: kbParentChunks.deletedAt,
            })
            .from(kbParentChunks)
            .where(tenantWhere(kbParentChunks, tenantId, inArray(kbParentChunks.id, uniqueChunkIds)))
        : Promise.resolve([]),
    ]);
    return {
      documents: new Map(docRows.map((r) => [r.id, r])),
      chunks: new Map(chunkRows.map((r) => [r.id, r])),
    };
  },

  /** 952 AC-30 / AC-34：跨租户扫描超时仍停留在 QUEUED 的漏投文档 */
  async listStaleQueuedDocumentsPlatform(
    tx: PlatformTx,
    olderThan: Date,
    limit = 100,
  ): Promise<KbDocumentRow[]> {
    return tx
      .select()
      .from(kbDocuments)
      .where(and(eq(kbDocuments.status, 'QUEUED'), isNull(kbDocuments.deletedAt), lt(kbDocuments.updatedAt, olderThan)))
      .orderBy(asc(kbDocuments.updatedAt))
      .limit(limit);
  },

  /** 952 AC-29 / AC-34 & 937 D18：跨租户扫描已发布 READY 或审核驳回 REJECTED_UNSAFE 但仍保留未结 activeHoldId 的文档 */
  async listPendingSettlementDocumentsPlatform(
    tx: PlatformTx,
    olderThan: Date,
    limit = 100,
    tenantId?: TenantId,
  ): Promise<KbDocumentRow[]> {
    return tx
      .select()
      .from(kbDocuments)
      .where(and(
        inArray(kbDocuments.status, ['READY', 'REJECTED_UNSAFE']),
        isNotNull(kbDocuments.activeHoldId),
        lt(kbDocuments.updatedAt, olderThan),
        tenantId ? eq(kbDocuments.tenantId, tenantId) : undefined,
      ))
      .orderBy(asc(kbDocuments.updatedAt))
      .limit(limit);
  },
};
