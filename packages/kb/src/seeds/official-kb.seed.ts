import {
  KB_CONSTANTS,
  PLATFORM_TENANT_ID,
  SYSTEM_KB_SEED_ACTOR_ID,
  type KbDocumentId,
  type KbId,
  type Logger,
} from '@lingshu/shared';
import { kbRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import { createJiebaTokenizer, type TokenizerPort } from '../tokenizer/jieba.tokenizer.js';
import { sha256Hex, toDocUnits } from './official-kb-doc-builder.js';
import { syncOfficialKbDocument } from './official-kb-doc-sync.js';
import type {
  OfficialKbEmbeddingProvider,
  OfficialKbSeedSpec,
  SeedOfficialKbResult,
} from './official-kb-types.js';
import { validateOfficialKbSpecs } from './official-kb-validator.js';

interface UpsertKbHeaderResult {
  readonly state: 'created' | 'updated' | 'unchanged' | 'skipped';
  readonly indexVersion: number;
  readonly canSyncDocs: boolean;
}

async function upsertOfficialKbHeader(params: {
  readonly db: LingShuDb;
  readonly spec: OfficialKbSeedSpec;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly hasEmbeddingProvider: boolean;
}): Promise<UpsertKbHeaderResult> {
  const { db, spec, modelKey, dimensions, hasEmbeddingProvider } = params;
  const seedMetaHash = sha256Hex({
    name: spec.name,
    description: spec.description,
    icon: spec.icon,
    industry: spec.industry,
    bizScope: spec.bizScope,
  });

  return withTenantTransaction(db, PLATFORM_TENANT_ID, async (tx) => {
    const existing = await kbRepository.findByIdIncludingDeleted(tx, PLATFORM_TENANT_ID, spec.id);
    if (!existing) {
      await kbRepository.create(tx, PLATFORM_TENANT_ID, {
        id: spec.id,
        name: spec.name,
        description: spec.description,
        scope: 'PLATFORM_SHARED',
        icon: spec.icon,
        industry: spec.industry,
        bizScope: spec.bizScope,
        status: 'PUBLISHED',
        metadataJson: { seedManaged: true, seedMetaHash },
        embeddingModelKey: modelKey,
        embeddingDimensions: dimensions,
        createdBy: SYSTEM_KB_SEED_ACTOR_ID,
      });
      return { state: 'created', indexVersion: 1, canSyncDocs: true };
    }

    if (
      existing.deletedAt !== null ||
      existing.status !== 'PUBLISHED' ||
      existing.metadataJson?.manuallyEdited === true ||
      existing.createdBy !== SYSTEM_KB_SEED_ACTOR_ID
    ) {
      return {
        state: 'skipped',
        indexVersion: existing.activeIndexVersion,
        canSyncDocs: existing.deletedAt === null && existing.status === 'PUBLISHED',
      };
    }

    const metaChanged = existing.metadataJson?.seedMetaHash !== seedMetaHash;
    const modelChanged =
      hasEmbeddingProvider &&
      (existing.embeddingModelKey !== modelKey || existing.embeddingDimensions !== dimensions);
    if (metaChanged || modelChanged) {
      await kbRepository.update(tx, PLATFORM_TENANT_ID, spec.id, {
        name: spec.name,
        description: spec.description,
        icon: spec.icon,
        industry: spec.industry,
        bizScope: spec.bizScope,
        ...(modelChanged ? { embeddingModelKey: modelKey, embeddingDimensions: dimensions } : {}),
        metadataJson: { ...(existing.metadataJson ?? {}), seedManaged: true, seedMetaHash },
      });
      return { state: 'updated', indexVersion: existing.activeIndexVersion, canSyncDocs: true };
    }
    return { state: 'unchanged', indexVersion: existing.activeIndexVersion, canSyncDocs: true };
  });
}

/**
 * 11 个平台级官方知识库幂等初始化与 Zero-Overwrite 升级执行器（D1 / D3 / FR-01 / FR-08）：
 * - 归属 PLATFORM_TENANT_ID，零租户积分扣减；
 * - 事务外切片 + 中文分词 + 分批向量化，单事务原子落库并幂等重算统计数；
 * - 遇人工编辑/停用/软删 100% 跳过，无 Embedding Provider 时显式标记 FAILED 可诊断降级。
 */
export async function seedOfficialKnowledgeBases(deps: {
  readonly db: LingShuDb;
  readonly logger: Logger;
  readonly specs: readonly OfficialKbSeedSpec[];
  readonly embeddingProvider?: OfficialKbEmbeddingProvider | null;
  readonly tokenizer?: TokenizerPort;
}): Promise<SeedOfficialKbResult> {
  validateOfficialKbSpecs(deps.specs);
  const tokenizer = deps.tokenizer ?? createJiebaTokenizer();
  const modelKey = deps.embeddingProvider?.modelKey ?? 'embedding.default';
  const dimensions = deps.embeddingProvider?.dimensions ?? KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS;

  let createdKbs = 0;
  let updatedKbs = 0;
  let skippedKbs = 0;
  let createdDocs = 0;
  let updatedDocs = 0;
  let unchangedDocs = 0;
  let skippedDocs = 0;
  const failedDocs: Array<{
    readonly kbId: KbId;
    readonly documentId: KbDocumentId;
    readonly title: string;
    readonly errorCode: string;
    readonly errorMessage: string;
  }> = [];

  for (const spec of deps.specs) {
    const kbOutcome = await upsertOfficialKbHeader({
      db: deps.db,
      spec,
      modelKey,
      dimensions,
      hasEmbeddingProvider: Boolean(deps.embeddingProvider),
    });
    if (kbOutcome.state === 'created') createdKbs += 1;
    else if (kbOutcome.state === 'updated') updatedKbs += 1;
    else if (kbOutcome.state === 'skipped') skippedKbs += 1;
    if (!kbOutcome.canSyncDocs) continue;

    let kbDirty = false;
    for (const unit of toDocUnits(spec)) {
      const docRes = await syncOfficialKbDocument({
        db: deps.db,
        logger: deps.logger,
        kbId: spec.id,
        indexVersion: kbOutcome.indexVersion,
        unit,
        embeddingProvider: deps.embeddingProvider,
        tokenizer,
      });
      if (docRes.status === 'created') {
        createdDocs += 1;
        kbDirty = true;
      } else if (docRes.status === 'updated') {
        updatedDocs += 1;
        kbDirty = true;
      } else if (docRes.status === 'unchanged') unchangedDocs += 1;
      else if (docRes.status === 'skipped') skippedDocs += 1;
      else if (docRes.status === 'failed') {
        failedDocs.push({
          kbId: spec.id,
          documentId: unit.id,
          title: unit.title,
          errorCode: docRes.errorCode,
          errorMessage: docRes.errorMessage,
        });
      }
    }

    if (kbDirty) {
      await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
        kbRepository.recalculateStats(tx, PLATFORM_TENANT_ID, spec.id),
      );
    }
  }

  return {
    createdKbs,
    updatedKbs,
    skippedKbs,
    createdDocs,
    updatedDocs,
    unchangedDocs,
    skippedDocs,
    failedDocs,
  };
}
