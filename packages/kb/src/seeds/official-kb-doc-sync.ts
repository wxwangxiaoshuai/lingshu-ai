import {
  PLATFORM_TENANT_ID,
  SYSTEM_KB_SEED_ACTOR_ID,
  type KbId,
  type KbMetadata,
  type Logger,
} from '@lingshu/shared';
import {
  kbDocumentRepository,
  withTenantTransaction,
  type KbDocumentRow,
  type LingShuDb,
} from '@lingshu/db';
import type { ParentChildDraft } from '../ingest/chunker.js';
import type { TokenizerPort } from '../tokenizer/jieba.tokenizer.js';
import {
  buildChunkInsertPayload,
  type NormalizedDocUnit,
} from './official-kb-doc-builder.js';
import type { OfficialKbEmbeddingProvider } from './official-kb-types.js';

const EMBED_BATCH_SIZE = 32;

export type SyncOfficialDocOutcome =
  | { readonly status: 'created' | 'updated' | 'unchanged' | 'skipped' }
  | { readonly status: 'failed'; readonly errorCode: string; readonly errorMessage: string };

function isManuallyTouchedDoc(doc: KbDocumentRow): boolean {
  if (doc.deletedAt !== null) return true;
  if (doc.createdBy !== SYSTEM_KB_SEED_ACTOR_ID) return true;
  if (doc.metadataJson?.manuallyEdited === true) return true;
  const seedHash = typeof doc.metadataJson?.seedContentHash === 'string' ? doc.metadataJson.seedContentHash : null;
  if (seedHash && doc.contentHash && doc.contentHash !== seedHash) return true;
  return false;
}

function isDocUpToDate(
  doc: KbDocumentRow,
  seedContentHash: string,
  provider: OfficialKbEmbeddingProvider | null | undefined,
): boolean {
  if (doc.status !== 'READY' || doc.activeVersion <= 0) return false;
  if (doc.metadataJson?.seedContentHash !== seedContentHash) return false;
  if (!provider) return true;
  // 模型键或维度变化时必须触发增量重建向量，避免测试假向量或旧模型被静默跳过
  return (
    doc.metadataJson?.seedEmbeddingModelKey === provider.modelKey &&
    doc.metadataJson?.seedEmbeddingDimensions === provider.dimensions
  );
}

async function embedAllChildren(
  provider: OfficialKbEmbeddingProvider,
  texts: readonly string[],
): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBED_BATCH_SIZE);
    const embedded = await provider.embedBatch(batch);
    if (embedded.length !== batch.length) {
      throw new Error(`向量数量不匹配：预期 ${batch.length}，实际 ${embedded.length}`);
    }
    for (const v of embedded) vectors.push([...v]);
  }
  return vectors;
}

async function markDocumentEmbedFailed(params: {
  readonly db: LingShuDb;
  readonly kbId: KbId;
  readonly unit: NormalizedDocUnit;
  readonly existingDoc: KbDocumentRow | null;
  readonly errorCode: string;
  readonly errorMessage: string;
}): Promise<void> {
  const { db, kbId, unit, existingDoc, errorCode, errorMessage } = params;
  await withTenantTransaction(db, PLATFORM_TENANT_ID, async (tx) => {
    if (!existingDoc) {
      await kbDocumentRepository.createDocument(tx, PLATFORM_TENANT_ID, {
        id: unit.id,
        kbId,
        title: unit.title,
        sourceType: unit.sourceType,
        sourceChannel: 'manual_upload',
        fileSizeBytes: unit.byteSize,
        contentHash: unit.seedContentHash,
        metadataJson: { ...unit.meta, seedManaged: true, seedContentHash: unit.seedContentHash },
        createdBy: SYSTEM_KB_SEED_ACTOR_ID,
      });
    }
    await kbDocumentRepository.updateDocument(tx, PLATFORM_TENANT_ID, unit.id, {
      status: 'FAILED',
      errorCode,
      errorMessage: errorMessage.slice(0, 500),
    });
  });
}

async function persistDocumentChunksInTx(params: {
  readonly db: LingShuDb;
  readonly kbId: KbId;
  readonly unit: NormalizedDocUnit;
  readonly existingDoc: KbDocumentRow | null;
  readonly drafts: readonly ParentChildDraft[];
  readonly vectors: readonly (readonly number[])[];
  readonly indexVersion: number;
  readonly provider: OfficialKbEmbeddingProvider;
  readonly tokenizer: TokenizerPort;
}): Promise<void> {
  const { db, kbId, unit, existingDoc, provider } = params;
  const docMeta: KbMetadata = {
    ...unit.meta,
    seedManaged: true,
    seedContentHash: unit.seedContentHash,
    seedEmbeddingModelKey: provider.modelKey,
    seedEmbeddingDimensions: provider.dimensions,
  };

  await withTenantTransaction(db, PLATFORM_TENANT_ID, async (tx) => {
    const targetVersion = existingDoc ? Math.max(existingDoc.latestVersion + 1, 1) : 1;
    if (!existingDoc) {
      await kbDocumentRepository.createDocument(tx, PLATFORM_TENANT_ID, {
        id: unit.id,
        kbId,
        title: unit.title,
        sourceType: unit.sourceType,
        sourceChannel: 'manual_upload',
        fileSizeBytes: unit.byteSize,
        contentHash: unit.seedContentHash,
        metadataJson: docMeta,
        createdBy: SYSTEM_KB_SEED_ACTOR_ID,
      });
    }

    const { parentRows, childRows, vectorRows } = buildChunkInsertPayload({ ...params, targetVersion });
    await kbDocumentRepository.insertParentChunks(tx, PLATFORM_TENANT_ID, parentRows);
    await kbDocumentRepository.insertChildChunks(tx, PLATFORM_TENANT_ID, childRows);
    await kbDocumentRepository.insertChunkVectors(tx, PLATFORM_TENANT_ID, vectorRows);
    if (existingDoc && existingDoc.activeVersion > 0) {
      await kbDocumentRepository.retirePreviousVersions(tx, PLATFORM_TENANT_ID, unit.id, targetVersion);
    }
    await kbDocumentRepository.updateDocument(tx, PLATFORM_TENANT_ID, unit.id, {
      title: unit.title,
      fileSizeBytes: unit.byteSize,
      charCount: unit.charCount,
      contentHash: unit.seedContentHash,
      activeVersion: targetVersion,
      latestVersion: targetVersion,
      status: 'READY',
      errorCode: null,
      errorMessage: null,
      metadataJson: docMeta,
    });
  });
}

/** 同步单篇官方知识库文档：校验 Zero-Overwrite、事务外切片向量化、降级标记 FAILED 或单事务原子落库 */
export async function syncOfficialKbDocument(params: {
  readonly db: LingShuDb;
  readonly logger: Logger;
  readonly kbId: KbId;
  readonly indexVersion: number;
  readonly unit: NormalizedDocUnit;
  readonly embeddingProvider?: OfficialKbEmbeddingProvider | null;
  readonly tokenizer: TokenizerPort;
}): Promise<SyncOfficialDocOutcome> {
  const { db, logger, kbId, indexVersion, unit, embeddingProvider, tokenizer } = params;
  const existingDoc = await withTenantTransaction(db, PLATFORM_TENANT_ID, (tx) =>
    kbDocumentRepository.findDocumentByIdIncludingDeleted(tx, PLATFORM_TENANT_ID, unit.id),
  );
  if (existingDoc && isManuallyTouchedDoc(existingDoc)) return { status: 'skipped' };
  if (existingDoc && isDocUpToDate(existingDoc, unit.seedContentHash, embeddingProvider)) {
    return { status: 'unchanged' };
  }

  const drafts = unit.buildDrafts();
  const childTexts = drafts.flatMap((d) => d.children.map((c) => c.content));
  let vectors: number[][];
  try {
    if (!embeddingProvider) {
      throw new Error('未配置平台向量化模型（kb.embedding），无法生成官方知识库向量');
    }
    vectors = await embedAllChildren(embeddingProvider, childTexts);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const errorCode = 'EMBEDDING_PROVIDER_UNCONFIGURED';
    await markDocumentEmbedFailed({ db, kbId, unit, existingDoc, errorCode, errorMessage });
    logger.warn({ kbId, docId: unit.id, errorCode, message: errorMessage }, '官方知识库文档向量化失败，已标记 FAILED 降级');
    return { status: 'failed', errorCode, errorMessage };
  }

  await persistDocumentChunksInTx({
    db,
    kbId,
    unit,
    existingDoc,
    drafts,
    vectors,
    indexVersion,
    provider: embeddingProvider,
    tokenizer,
  });
  return { status: existingDoc ? 'updated' : 'created' };
}
