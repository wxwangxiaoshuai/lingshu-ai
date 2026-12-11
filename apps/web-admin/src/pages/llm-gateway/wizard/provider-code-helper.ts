import type { ModelType } from '@lingshu/shared';

const SERVICE_TYPE_SHORT_SUFFIX: Record<ModelType, string> = {
  llm: 'llm',
  embedding: 'emb',
  rerank: 'rerank',
  ocr: 'ocr',
  moderation: 'mod',
  image_gen: 'img',
  video_gen: 'vid',
  asr: 'asr',
  tts: 'tts',
  realtime_voice: 'rtv',
};

/**
 * 渠道短编码自动防碰撞派生（967 BR-02）
 * 若预设短编码未被占用直接返回；否则按能力域后缀派生（如 bailian -> bailian_emb），仍冲突则追加序号
 */
export function deriveUniqueProviderCode(
  baseCode: string,
  serviceType: ModelType,
  existingCodes: ReadonlySet<string>,
): string {
  const clean = baseCode.trim().toLowerCase();
  if (!clean) return '';
  if (!existingCodes.has(clean)) return clean;

  const suffix = SERVICE_TYPE_SHORT_SUFFIX[serviceType];
  const withType = clean.endsWith(`_${suffix}`) ? clean : `${clean}_${suffix}`;
  if (!existingCodes.has(withType)) return withType;

  for (let i = 2; i <= 99; i += 1) {
    const candidate = `${withType}_${i}`;
    if (!existingCodes.has(candidate)) return candidate;
  }
  return `${withType}_${Date.now().toString(36).slice(-4)}`;
}
