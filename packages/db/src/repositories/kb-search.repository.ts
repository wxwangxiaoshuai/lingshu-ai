import { inArray, isNull, sql } from 'drizzle-orm';
import type {
  KbChildChunkId,
  KbChunkType,
  KbDocumentId,
  KbId,
  KbMetadata,
  KbParentChunkId,
  KbScope,
  KbSearchCallerSource,
  KbSearchLogId,
  StoreId,
  TenantId,
  TraceId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx } from '../client.js';
import {
  kbChildChunks,
  kbDocuments,
  kbParentChunks,
  kbSearchLogs,
  type KbParentChunkRow,
} from '../schema/kb.js';
import { tenantWhere } from '../tenant-scope.js';

export interface KbRawSearchCandidate {
  readonly childChunkId: KbChildChunkId;
  readonly parentChunkId: KbParentChunkId;
  readonly kbId: KbId;
  readonly scope: KbScope;
  readonly storeId: StoreId | null;
  readonly documentId: KbDocumentId;
  readonly documentTitle: string;
  readonly documentMetadata?: KbMetadata;
  readonly chunkType: KbChunkType;
  readonly sectionPath: readonly string[];
  readonly pageNo: number | null;
  readonly childContent: string;
  readonly rawScore: number;
}

/** 知识库混合检索（向量 + 全文）、父块回查、命中计数递增与 30 天观测日志清理仓储 */
export const kbSearchRepository = {
  /** 单租户事务内向量检索（1024/1536 维精准命中 partial expression HNSW 索引） */
  async searchVectors(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      kbIds: readonly KbId[];
      queryVector: readonly number[];
      dimensions: number;
      metadataFilter?: KbMetadata;
      limit: number;
    },
  ): Promise<KbRawSearchCandidate[]> {
    if (input.kbIds.length === 0 || input.queryVector.length === 0) return [];
    const vecLiteral = `[${input.queryVector.join(',')}]`;
    const kbIdList = sql.join(input.kbIds.map((id) => sql`${id}`), sql`, `);
    const metaClause =
      input.metadataFilter && Object.keys(input.metadataFilter).length > 0
        ? sql`AND d.metadata_json @> ${JSON.stringify(input.metadataFilter)}::jsonb`
        : sql``;

    // 针对 1024 / 1536 主流维度使用显式 cast 命中 partial expression HNSW 索引
    const distExpr =
      input.dimensions === 1024
        ? sql`(v.embedding::vector(1024)) <=> (${vecLiteral})::vector(1024)`
        : input.dimensions === 1536
          ? sql`(v.embedding::vector(1536)) <=> (${vecLiteral})::vector(1536)`
          : sql`v.embedding <=> (${vecLiteral})::vector`;

    const res = await tx.execute(sql`
      SELECT
        c.id AS child_chunk_id,
        c.parent_chunk_id,
        c.kb_id,
        kb.scope,
        kb.store_id,
        c.document_id,
        d.title AS document_title,
        d.metadata_json AS document_metadata,
        c.chunk_type,
        c.section_path,
        c.page_no,
        c.content AS child_content,
        GREATEST(0, 1 - (${distExpr})) AS raw_score
      FROM kb_chunk_vectors v
      INNER JOIN kb_child_chunks c
        ON c.id = v.child_chunk_id AND c.tenant_id = v.tenant_id
      INNER JOIN kb_documents d
        ON d.id = c.document_id AND d.tenant_id = c.tenant_id
      INNER JOIN knowledge_bases kb
        ON kb.id = c.kb_id AND kb.tenant_id = c.tenant_id
      WHERE v.tenant_id = ${tenantId}
        AND c.tenant_id = ${tenantId}
        AND d.tenant_id = ${tenantId}
        AND kb.tenant_id = ${tenantId}
        AND v.is_active = TRUE
        AND v.embedding_dimensions = ${input.dimensions}
        AND v.index_version = kb.active_index_version
        AND c.kb_id IN (${kbIdList})
        AND c.deleted_at IS NULL
        AND c.is_enabled = TRUE
        AND d.deleted_at IS NULL
        -- 零停机覆盖不变量（FR-06/BR-07）：覆盖构建期间 d.status 会切为 QUEUED/PARSING 等，仅以 active_version > 0 与版本匹配判定可读性
        AND d.active_version > 0
        AND c.doc_version = d.active_version
        AND kb.deleted_at IS NULL
        AND (d.effective_from IS NULL OR d.effective_from <= NOW())
        AND (d.expires_at IS NULL OR d.expires_at > NOW())
        AND (c.effective_from IS NULL OR c.effective_from <= NOW())
        AND (c.expires_at IS NULL OR c.expires_at > NOW())
        ${metaClause}
      ORDER BY ${distExpr} ASC
      LIMIT ${input.limit}
    `);

    return res.rows.map((r) => ({
      childChunkId: String(r.child_chunk_id) as KbChildChunkId,
      parentChunkId: String(r.parent_chunk_id) as KbParentChunkId,
      kbId: String(r.kb_id) as KbId,
      scope: r.scope as KbScope,
      storeId: r.store_id ? (String(r.store_id) as StoreId) : null,
      documentId: String(r.document_id) as KbDocumentId,
      documentTitle: String(r.document_title),
      documentMetadata: (r.document_metadata as KbMetadata | null) ?? {},
      chunkType: r.chunk_type as KbChunkType,
      sectionPath: (r.section_path as string[]) ?? [],
      pageNo: r.page_no === null ? null : Number(r.page_no),
      childContent: String(r.child_content),
      rawScore: Number(r.raw_score ?? 0),
    }));
  },

  /** 单租户事务内全文检索（PG 原生 tsvector GIN + simple 配置） */
  async searchFullText(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      kbIds: readonly KbId[];
      orTsQuery: string;
      metadataFilter?: KbMetadata;
      limit: number;
    },
  ): Promise<KbRawSearchCandidate[]> {
    if (input.kbIds.length === 0 || !input.orTsQuery.trim()) return [];
    const kbIdList = sql.join(input.kbIds.map((id) => sql`${id}`), sql`, `);
    const metaClause =
      input.metadataFilter && Object.keys(input.metadataFilter).length > 0
        ? sql`AND d.metadata_json @> ${JSON.stringify(input.metadataFilter)}::jsonb`
        : sql``;

    const res = await tx.execute(sql`
      SELECT
        c.id AS child_chunk_id,
        c.parent_chunk_id,
        c.kb_id,
        kb.scope,
        kb.store_id,
        c.document_id,
        d.title AS document_title,
        d.metadata_json AS document_metadata,
        c.chunk_type,
        c.section_path,
        c.page_no,
        c.content AS child_content,
        ts_rank_cd(c.search_tokens, to_tsquery('simple', ${input.orTsQuery})) AS raw_score
      FROM kb_child_chunks c
      INNER JOIN kb_documents d
        ON d.id = c.document_id AND d.tenant_id = c.tenant_id
      INNER JOIN knowledge_bases kb
        ON kb.id = c.kb_id AND kb.tenant_id = c.tenant_id
      WHERE c.tenant_id = ${tenantId}
        AND d.tenant_id = ${tenantId}
        AND kb.tenant_id = ${tenantId}
        AND c.kb_id IN (${kbIdList})
        AND c.deleted_at IS NULL
        AND c.is_enabled = TRUE
        AND d.deleted_at IS NULL
        -- 零停机覆盖不变量（FR-06/BR-07）：覆盖构建期间 d.status 会切为 QUEUED/PARSING 等，仅以 active_version > 0 与版本匹配判定可读性
        AND d.active_version > 0
        AND c.doc_version = d.active_version
        AND kb.deleted_at IS NULL
        AND (d.effective_from IS NULL OR d.effective_from <= NOW())
        AND (d.expires_at IS NULL OR d.expires_at > NOW())
        AND (c.effective_from IS NULL OR c.effective_from <= NOW())
        AND (c.expires_at IS NULL OR c.expires_at > NOW())
        AND c.search_tokens @@ to_tsquery('simple', ${input.orTsQuery})
        ${metaClause}
      ORDER BY raw_score DESC
      LIMIT ${input.limit}
    `);

    return res.rows.map((r) => ({
      childChunkId: String(r.child_chunk_id) as KbChildChunkId,
      parentChunkId: String(r.parent_chunk_id) as KbParentChunkId,
      kbId: String(r.kb_id) as KbId,
      scope: r.scope as KbScope,
      storeId: r.store_id ? (String(r.store_id) as StoreId) : null,
      documentId: String(r.document_id) as KbDocumentId,
      documentTitle: String(r.document_title),
      documentMetadata: (r.document_metadata as KbMetadata | null) ?? {},
      chunkType: r.chunk_type as KbChunkType,
      sectionPath: (r.section_path as string[]) ?? [],
      pageNo: r.page_no === null ? null : Number(r.page_no),
      childContent: String(r.child_content),
      rawScore: Number(r.raw_score ?? 0),
    }));
  },

  async findParentChunksByIds(
    tx: AnyDbTx,
    tenantId: TenantId,
    parentIds: readonly KbParentChunkId[],
  ): Promise<KbParentChunkRow[]> {
    if (parentIds.length === 0) return [];
    return tx
      .select()
      .from(kbParentChunks)
      .where(
        tenantWhere(kbParentChunks, tenantId, inArray(kbParentChunks.id, [...parentIds]), isNull(kbParentChunks.deletedAt)),
      );
  },

  async incrementHitCounts(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      docIds: readonly KbDocumentId[];
      parentIds: readonly KbParentChunkId[];
      childIds: readonly KbChildChunkId[];
    },
  ): Promise<void> {
    const now = new Date();
    if (input.docIds.length > 0) {
      await tx
        .update(kbDocuments)
        .set({ hitCount: sql`${kbDocuments.hitCount} + 1`, lastHitAt: now })
        .where(tenantWhere(kbDocuments, tenantId, inArray(kbDocuments.id, [...input.docIds])));
    }
    if (input.parentIds.length > 0) {
      await tx
        .update(kbParentChunks)
        .set({ hitCount: sql`${kbParentChunks.hitCount} + 1`, lastHitAt: now })
        .where(tenantWhere(kbParentChunks, tenantId, inArray(kbParentChunks.id, [...input.parentIds])));
    }
    if (input.childIds.length > 0) {
      await tx
        .update(kbChildChunks)
        .set({ hitCount: sql`${kbChildChunks.hitCount} + 1`, lastHitAt: now })
        .where(tenantWhere(kbChildChunks, tenantId, inArray(kbChildChunks.id, [...input.childIds])));
    }
  },

  async insertSearchLog(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      id: KbSearchLogId;
      storeId?: StoreId | null;
      callerSource: KbSearchCallerSource;
      kbIds: readonly KbId[];
      querySummary: string;
      topScoreBps: number;
      hitCount: number;
      isZeroHit: boolean;
      hitDocIds: readonly KbDocumentId[];
      hitChunkIds: readonly KbParentChunkId[];
      latencyMs: number;
      traceId: TraceId;
    },
  ): Promise<void> {
    await tx.insert(kbSearchLogs).values({
      id: input.id,
      tenantId,
      storeId: input.storeId ?? null,
      callerSource: input.callerSource,
      kbIds: [...input.kbIds],
      querySummary: input.querySummary.slice(0, 200),
      topScoreBps: input.topScoreBps,
      hitCount: input.hitCount,
      isZeroHit: input.isZeroHit,
      hitDocIds: [...input.hitDocIds],
      hitChunkIds: [...input.hitChunkIds],
      latencyMs: input.latencyMs,
      traceId: input.traceId,
    });
  },

  /** 981 定时维护任务：PlatformTx 下使用 PG ctid 分批清理超过保留期的检索日志 */
  async purgeExpiredSearchLogsPlatform(tx: PlatformTx, cutoff: Date, batchSize = 5000): Promise<number> {
    const res = await tx.execute(sql`
      DELETE FROM kb_search_logs
      WHERE ctid IN (
        SELECT ctid FROM kb_search_logs
        WHERE created_at < ${cutoff}
        LIMIT ${batchSize}
      )
    `);
    return res.rowCount ?? 0;
  },
};
