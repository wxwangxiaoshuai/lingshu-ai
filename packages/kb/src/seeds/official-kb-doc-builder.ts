import { createHash } from 'node:crypto';
import {
  IdFactory,
  type KbDocumentId,
  type KbId,
  type KbMetadata,
} from '@lingshu/shared';
import type { kbDocumentRepository } from '@lingshu/db';
import { chunkParsedBlocks, type ParentChildDraft } from '../ingest/chunker.js';
import { parseMarkdownToBlocks } from '../ingest/document-parser.js';
import type { TokenizerPort } from '../tokenizer/jieba.tokenizer.js';
import type {
  OfficialKbDocSpec,
  OfficialKbEmbeddingProvider,
  OfficialKbQaSetSpec,
  OfficialKbSeedSpec,
} from './official-kb-types.js';

export interface NormalizedDocUnit {
  readonly id: KbDocumentId;
  readonly title: string;
  readonly sourceType: 'PLAIN_TEXT' | 'QA_SET';
  readonly meta: KbMetadata;
  readonly seedContentHash: string;
  readonly charCount: number;
  readonly byteSize: number;
  readonly buildDrafts: () => ParentChildDraft[];
}

export function sha256Hex(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function buildDocDrafts(doc: OfficialKbDocSpec): ParentChildDraft[] {
  return chunkParsedBlocks(parseMarkdownToBlocks(doc.content));
}

function buildQaDrafts(qaSet: OfficialKbQaSetSpec, docMeta: KbMetadata): ParentChildDraft[] {
  return chunkParsedBlocks(
    qaSet.items.map((qa) => ({
      kind: 'QA' as const,
      text: qa.question,
      qa: {
        question: qa.question,
        similarQuestions: qa.similarQuestions,
        answer: qa.answer,
        attachmentFileIds: [],
        metadata: docMeta,
      },
    })),
  );
}

/** 将官方知识库 Seed 定义转换为统一文档同步单元（正文 Markdown + 标准 QA 集） */
export function toDocUnits(kb: OfficialKbSeedSpec): NormalizedDocUnit[] {
  const units: NormalizedDocUnit[] = kb.documents.map((doc) => {
    const meta: KbMetadata = {
      audience: doc.audience,
      ...(doc.subIndustry ? { subIndustry: doc.subIndustry } : {}),
    };
    return {
      id: doc.id,
      title: doc.title,
      sourceType: 'PLAIN_TEXT',
      meta,
      seedContentHash: sha256Hex({ title: doc.title, sourceType: 'PLAIN_TEXT', meta, content: doc.content }),
      charCount: doc.content.length,
      byteSize: Buffer.byteLength(doc.content, 'utf8'),
      buildDrafts: () => buildDocDrafts(doc),
    };
  });

  const qaMeta: KbMetadata = {
    audience: kb.qaSet.audience,
    ...(kb.qaSet.subIndustry ? { subIndustry: kb.qaSet.subIndustry } : {}),
  };
  const qaRaw = JSON.stringify(kb.qaSet.items);
  units.push({
    id: kb.qaSet.id,
    title: kb.qaSet.title,
    sourceType: 'QA_SET',
    meta: qaMeta,
    seedContentHash: sha256Hex({ title: kb.qaSet.title, sourceType: 'QA_SET', meta: qaMeta, items: kb.qaSet.items }),
    charCount: qaRaw.length,
    byteSize: Buffer.byteLength(qaRaw, 'utf8'),
    buildDrafts: () => buildQaDrafts(kb.qaSet, qaMeta),
  });
  return units;
}

/** 将父子分块草稿与向量列表装配为批量落库行 */
export function buildChunkInsertPayload(params: {
  readonly kbId: KbId;
  readonly unit: NormalizedDocUnit;
  readonly drafts: readonly ParentChildDraft[];
  readonly vectors: readonly (readonly number[])[];
  readonly targetVersion: number;
  readonly indexVersion: number;
  readonly provider: OfficialKbEmbeddingProvider;
  readonly tokenizer: TokenizerPort;
}) {
  const parentRows: Parameters<typeof kbDocumentRepository.insertParentChunks>[2][number][] = [];
  const childRows: Parameters<typeof kbDocumentRepository.insertChildChunks>[2][number][] = [];
  const vectorRows: Parameters<typeof kbDocumentRepository.insertChunkVectors>[2][number][] = [];
  let vecIdx = 0;

  for (let pIdx = 0; pIdx < params.drafts.length; pIdx++) {
    const d = params.drafts[pIdx]!;
    const parentId = IdFactory.kbParentChunk();
    parentRows.push({
      id: parentId,
      kbId: params.kbId,
      documentId: params.unit.id,
      docVersion: params.targetVersion,
      chunkIndex: pIdx,
      chunkType: d.chunkType,
      sectionPath: d.sectionPath,
      pageStart: d.pageStart ?? null,
      pageEnd: d.pageEnd ?? null,
      content: d.content,
      qaQuestion: d.qaQuestion ?? null,
      qaSimilarQuestions: d.qaSimilarQuestions ?? [],
      qaAnswer: d.qaAnswer ?? null,
      metadataJson: { ...params.unit.meta, ...(d.metadata ?? {}) },
    });

    for (let cIdx = 0; cIdx < d.children.length; cIdx++) {
      const c = d.children[cIdx]!;
      const childId = IdFactory.kbChildChunk();
      childRows.push({
        id: childId,
        kbId: params.kbId,
        documentId: params.unit.id,
        parentChunkId: parentId,
        docVersion: params.targetVersion,
        chunkIndex: cIdx,
        chunkType: d.chunkType,
        sectionPath: d.sectionPath,
        pageNo: c.pageNo ?? null,
        content: c.content,
        tokenString: params.tokenizer.tokenizeForIndex(c.content),
        isEnabled: true,
      });
      vectorRows.push({
        id: IdFactory.kbChunkVector(),
        kbId: params.kbId,
        documentId: params.unit.id,
        childChunkId: childId,
        docVersion: params.targetVersion,
        indexVersion: params.indexVersion,
        embeddingModelKey: params.provider.modelKey,
        embeddingDimensions: params.provider.dimensions,
        embedding: [...params.vectors[vecIdx++]!],
        isActive: true,
      });
    }
  }
  return { parentRows, childRows, vectorRows };
}
