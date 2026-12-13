import { describe, expect, it } from 'vitest';
import {
  buildModelKey,
  DEFAULT_KB_INGEST_PLAN_CONCURRENCY,
  inferModelTypeFromCapabilities,
  inferModelTypeFromMeterKey,
  MODEL_KEY_PATTERN,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_TYPE_MANIFEST,
  MODEL_TYPE_TO_KEY_PREFIX,
  parseModelConfigByType,
  PlanConcurrencyMapSchema,
  SYSTEM_ROUTING_PROFILE_KEYS,
} from './model-runtime.js';

describe('model-runtime shared contracts (978)', () => {
  it('supports all 5 model types and deterministic 1:1 modelKey prefixes', () => {
    expect(buildModelKey('aliyun', 'qwen-max', 'llm')).toBe('llm.aliyun.qwen-max');
    expect(buildModelKey('aliyun', 'text-embedding-v3', 'embedding')).toBe('emb.aliyun.text-embedding-v3');
    expect(buildModelKey('aliyun', 'gte-rerank', 'rerank')).toBe('rerank.aliyun.gte-rerank');
    expect(buildModelKey('local', 'mineru-v2', 'ocr')).toBe('ocr.local.mineru-v2');
    expect(buildModelKey('aliyun', 'green-mod', 'moderation')).toBe('mod.aliyun.green-mod');

    for (const [type, prefix] of Object.entries(MODEL_TYPE_TO_KEY_PREFIX)) {
      const key = buildModelKey('prov', 'slug', type as keyof typeof MODEL_TYPE_TO_KEY_PREFIX);
      expect(key.startsWith(`${prefix}.`)).toBe(true);
      expect(MODEL_KEY_PATTERN.test(key)).toBe(true);
    }
  });

  it('enforces cross-field invariants on LlmModelConfigSchema and EmbeddingModelConfigSchema', () => {
    expect(parseModelConfigByType('llm', {})).toEqual({
      contextWindowTokens: 128_000,
      maxOutputTokens: 8_192,
    });
    expect(() =>
      parseModelConfigByType('llm', { contextWindowTokens: 4096, maxOutputTokens: 8192 }),
    ).toThrow(/单次最大输出 Token 不能大于上下文窗口/);

    expect(parseModelConfigByType('embedding', { defaultDimensions: 1536, supportedDimensions: [1024, 1536] })).toEqual({
      maxInputTokens: 8_192,
      defaultDimensions: 1536,
      supportedDimensions: [1024, 1536],
      maxBatchSize: 32,
    });
    expect(() =>
      parseModelConfigByType('embedding', { defaultDimensions: 1536, supportedDimensions: [1024] }),
    ).toThrow(/支持维度列表必须包含默认向量维度/);
  });

  it('provides complete manifests, defaults, and system profile keys', () => {
    expect(Object.keys(MODEL_TYPE_MANIFEST)).toEqual([
      'llm',
      'embedding',
      'rerank',
      'ocr',
      'moderation',
      'image_gen',
      'video_gen',
      'asr',
      'tts',
      'realtime_voice',
      'jev',
    ]);
    expect(inferModelTypeFromCapabilities(['embedding'])).toBe('embedding');
    expect(inferModelTypeFromCapabilities(['chat', 'ocr'])).toBe('llm');
    expect(DEFAULT_KB_INGEST_PLAN_CONCURRENCY).toEqual({ TRIAL: 1, LITE: 2, PRO: 5, ENTERPRISE: 10 });
    expect(PlanConcurrencyMapSchema.parse({ TRIAL: 1, ENTERPRISE: 20 })).toEqual({ TRIAL: 1, ENTERPRISE: 20 });
    expect(SYSTEM_ROUTING_PROFILE_KEYS.KB_EMBEDDING).toBe('kb.embedding');
    expect(SYSTEM_ROUTING_PROFILE_KEYS.KB_RERANK).toBe('kb.rerank');
    expect(SYSTEM_ROUTING_PROFILE_KEYS.DOC_OCR).toBe('doc.ocr');
    expect(SYSTEM_ROUTING_PROFILE_KEYS.SAFETY_MODERATION).toBe('safety.moderation');
    expect(MODEL_PROTOCOL_MANIFEST.ocr_zhipu_layout.allowedModelTypes).toEqual(['ocr']);
    expect(MODEL_PROTOCOL_MANIFEST.ocr_paddle.allowEmptyApiKey).toBe(true);
    expect(MODEL_PROTOCOL_MANIFEST.openai_chat.allowedModelTypes).toEqual(['llm']);
    expect(MODEL_PROTOCOL_MANIFEST.embedding_openai.allowedModelTypes).toEqual(['embedding']);
    expect(MODEL_PROTOCOL_MANIFEST.embedding_openai.serviceType).toBe('embedding');
    expect(MODEL_TYPE_MANIFEST.embedding.hasOutputTokens).toBe(false);
    expect(MODEL_TYPE_MANIFEST.embedding.supportsPromptCache).toBe(false);
    expect(MODEL_TYPE_MANIFEST.llm.supportsPromptCache).toBe(true);
    expect(inferModelTypeFromMeterKey('emb.zhipu_glm.embedding-3-pro')).toBe('embedding');
    expect(inferModelTypeFromMeterKey('ocr.zhipu.glm-ocr')).toBe('ocr');
  });

  it('supports jev model type, protocols, config schema, and capability inference priority', () => {
    expect(buildModelKey('vllm', 'bge-reranker-v2', 'jev')).toBe('jev.vllm.bge-reranker-v2');
    expect(inferModelTypeFromMeterKey('jev.vllm.bge-reranker-v2')).toBe('jev');
    expect(inferModelTypeFromCapabilities(['jev'])).toBe('jev');
    // 带 jev 兜底能力的 llm 必须仍识别为 llm
    expect(inferModelTypeFromCapabilities(['chat', 'logprobs', 'jev'])).toBe('llm');
    expect(inferModelTypeFromCapabilities(['reasoning', 'jev'])).toBe('llm');

    expect(parseModelConfigByType('jev', {})).toEqual({
      maxInputTokens: 8_192,
      maxLabelsPerCall: 26,
      calibrationTemperatureBps: 10_000,
      scoreNormalization: 'auto',
    });
    expect(() => parseModelConfigByType('jev', { maxLabelsPerCall: 1 })).toThrow();
    expect(() => parseModelConfigByType('jev', { maxLabelsPerCall: 65 })).toThrow();
    expect(() => parseModelConfigByType('jev', { scoreNormalization: 'invalid' })).toThrow();

    expect(MODEL_TYPE_MANIFEST.jev.allowedMeterModes).toEqual(['FLAT_UNIT', 'LLM_TOKEN']);
    expect(MODEL_TYPE_MANIFEST.jev.recommendedMeterMode).toBe('FLAT_UNIT');
    expect(MODEL_TYPE_MANIFEST.jev.hasOutputTokens).toBe(false);
    expect(MODEL_TYPE_MANIFEST.jev.supportsPromptCache).toBe(false);
    expect(MODEL_TYPE_MANIFEST.llm.allowedCapabilities).toContain('jev');

    expect(MODEL_PROTOCOL_MANIFEST.jev_vllm_score.serviceType).toBe('jev');
    expect(MODEL_PROTOCOL_MANIFEST.jev_vllm_score.allowedModelTypes).toEqual(['jev']);
    expect(MODEL_PROTOCOL_MANIFEST.jev_vllm_score.allowEmptyApiKey).toBe(true);
    expect(MODEL_PROTOCOL_MANIFEST.jev_vllm_score.supportsDiscovery).toBe(true);

    expect(MODEL_PROTOCOL_MANIFEST.jev_jina_classify.serviceType).toBe('jev');
    expect(MODEL_PROTOCOL_MANIFEST.jev_jina_classify.allowedModelTypes).toEqual(['jev']);
    expect(MODEL_PROTOCOL_MANIFEST.jev_jina_classify.allowEmptyApiKey).toBe(false);
    expect(MODEL_PROTOCOL_MANIFEST.jev_jina_classify.supportsDiscovery).toBe(false);

    expect(SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT).toBe('jev.default');
  });
});
