import type { KbSearchHitDto } from '@lingshu/shared';
import { KB_CHUNK_TYPE_LABELS } from '@lingshu/shared/kb-labels';
import type { TagTone } from '@lingshu/ui';

export interface QualitativeMatchLevel {
  readonly label: '高度匹配' | '相关参考' | '弱相关';
  readonly tone: TagTone;
}

/** 将内部综合分值映射为面向商家的定性匹配度（严禁向商家暴露原始算法分值） */
export function mapMatchLevel(score: number): QualitativeMatchLevel {
  if (score >= 0.8) return { label: '高度匹配', tone: 'green' };
  if (score >= 0.5) return { label: '相关参考', tone: 'blue' };
  return { label: '弱相关', tone: 'gray' };
}

/** 将切片类型与检索归因转为人类可读的命中依据胶囊 */
export function buildHumanMatchReasons(hit: KbSearchHitDto): readonly string[] {
  const reasons: string[] = [];
  if (hit.chunkType === 'QA') {
    reasons.push('标准问答优先');
  } else {
    reasons.push(`${KB_CHUNK_TYPE_LABELS[hit.chunkType]}片段`);
  }
  if (hit.debug?.storeBoosted) {
    reasons.push('本门店知识加权');
  }
  if (typeof hit.debug?.ftsScore === 'number' && hit.debug.ftsScore > 0) {
    reasons.push('关键词精准命中');
  }
  if (typeof hit.debug?.vectorScore === 'number' && hit.debug.vectorScore > 0) {
    reasons.push('语义理解匹配');
  }
  return reasons;
}

/** 生成「为什么找到这条？」的自然语言归因说明 */
export function buildNaturalAttribution(hit: KbSearchHitDto): string {
  const parts: string[] = [];
  if (hit.chunkType === 'QA') {
    parts.push('该条目来自标准 Q&A 问答库，在客户提问语义相近时优先召回');
  } else {
    parts.push(`该内容来自文档《${hit.documentTitle}》中的${KB_CHUNK_TYPE_LABELS[hit.chunkType]}片段`);
  }
  if (hit.debug?.storeBoosted) {
    parts.push('由于归属当前所选门店专属库，系统已优先提升排序');
  }
  if (typeof hit.debug?.ftsScore === 'number' && hit.debug.ftsScore > 0) {
    parts.push('正文包含与提问一致的关键字词');
  } else {
    parts.push('正文与提问在业务语义上高度相关');
  }
  return `${parts.join('；')}。`;
}

/** 判定沙箱命中片段的微调动作类型（P1-5：QA 切片严禁提交 { content }，须跳至 Q&A 视图编辑） */
export function resolveSandboxEditAction(
  hit: Pick<KbSearchHitDto, 'chunkType'>,
  canWrite: boolean,
): 'HIDDEN' | 'INLINE_CONTENT' | 'REDIRECT_QA' {
  if (!canWrite) return 'HIDDEN';
  return hit.chunkType === 'QA' ? 'REDIRECT_QA' : 'INLINE_CONTENT';
}
