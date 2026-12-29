import { isValidSubIndustry } from '@lingshu/shared';
import type { OfficialKbSeedSpec } from './official-kb-types.js';

const FORBIDDEN_TERMS = ['灵枢', 'Tokens', 'RRF', 'pgvector', 'tsvector'];

function assertValidSubIndustry(kb: OfficialKbSeedSpec, sub: string | undefined, refId: string): void {
  if (kb.industry === null) return;
  if (!sub) throw new Error(`行业官方库 ${kb.id} 文档 ${refId} 缺少 subIndustry 元数据`);
  if (sub !== 'all' && !isValidSubIndustry(kb.industry, sub)) {
    throw new Error(`行业官方库 ${kb.id} 文档 ${refId} 的 subIndustry(${sub}) 不合法`);
  }
}

function assertCleanCopy(text: string, refId: string): void {
  for (const term of FORBIDDEN_TERMS) {
    if (text.includes(term)) {
      throw new Error(`官方知识库资产 ${refId} 包含禁用词「${term}」，请改为大白话或「畅营家」`);
    }
  }
}

/** 静态资产契约校验（库 ID 唯一、篇数/问答数、受众与赛道元数据、去旧品牌名与黑话） */
export function validateOfficialKbSpecs(specs: readonly OfficialKbSeedSpec[]): void {
  const seenKbIds = new Set<string>();
  const seenDocIds = new Set<string>();

  for (const kb of specs) {
    if (seenKbIds.has(kb.id)) throw new Error(`重复的官方知识库 ID: ${kb.id}`);
    seenKbIds.add(kb.id);
    if (kb.documents.length < 4 || kb.documents.length > 6) {
      throw new Error(`官方库 ${kb.id} 文档数须为 4~6 篇，当前为 ${kb.documents.length}`);
    }
    if (kb.qaSet.items.length < 10 || kb.qaSet.items.length > 15) {
      throw new Error(`官方库 ${kb.id} QA_SET 条数须为 10~15 条，当前为 ${kb.qaSet.items.length}`);
    }
    for (const doc of kb.documents) {
      if (seenDocIds.has(doc.id)) throw new Error(`重复的官方文档 ID: ${doc.id}`);
      seenDocIds.add(doc.id);
      assertValidSubIndustry(kb, doc.subIndustry, doc.id);
      assertCleanCopy(`${doc.title}\n${doc.content}`, doc.id);
    }
    if (seenDocIds.has(kb.qaSet.id)) throw new Error(`重复的官方问答集 ID: ${kb.qaSet.id}`);
    seenDocIds.add(kb.qaSet.id);
    assertValidSubIndustry(kb, kb.qaSet.subIndustry, kb.qaSet.id);
    for (const qa of kb.qaSet.items) {
      assertCleanCopy(`${qa.question}\n${qa.answer}`, kb.qaSet.id);
    }
  }
}
