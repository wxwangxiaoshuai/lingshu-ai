import {
  MODEL_PROTOCOL_MANIFEST,
  MODEL_TYPE_MANIFEST,
  type ModelCapability,
  type ModelProviderPreset,
  type ModelType,
  type ModelWireProtocol,
  type ProviderServiceType,
} from '@lingshu/shared';

export interface ProviderPresetSpec {
  readonly id: string;
  readonly serviceType: ProviderServiceType;
  readonly preset: ModelProviderPreset;
  readonly displayName: string;
  readonly defaultProtocol: ModelWireProtocol;
  readonly defaultBaseUrl: string;
  readonly defaultProviderCode: string;
}

/** 兼容旧引用的对话类 6 项预设字典 */
export const PROVIDER_PRESETS: Record<ModelProviderPreset, ProviderPresetSpec> = {
  deepseek: {
    id: 'llm:deepseek',
    serviceType: 'llm',
    preset: 'deepseek',
    displayName: 'DeepSeek 官方',
    defaultProtocol: 'openai_chat',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultProviderCode: 'deepseek',
  },
  aliyun_bailian: {
    id: 'llm:aliyun_bailian',
    serviceType: 'llm',
    preset: 'aliyun_bailian',
    displayName: '阿里云百炼',
    defaultProtocol: 'openai_chat',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultProviderCode: 'aliyun_bailian',
  },
  volcengine_ark: {
    id: 'llm:volcengine_ark',
    serviceType: 'llm',
    preset: 'volcengine_ark',
    displayName: '火山方舟',
    defaultProtocol: 'openai_chat',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultProviderCode: 'volcengine_ark',
  },
  moonshot_kimi: {
    id: 'llm:moonshot_kimi',
    serviceType: 'llm',
    preset: 'moonshot_kimi',
    displayName: '月之暗面 Kimi',
    defaultProtocol: 'openai_chat',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultProviderCode: 'moonshot_kimi',
  },
  zhipu_glm: {
    id: 'llm:zhipu_glm',
    serviceType: 'llm',
    preset: 'zhipu_glm',
    displayName: '智谱 GLM',
    defaultProtocol: 'openai_chat',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultProviderCode: 'zhipu_glm',
  },
  custom: {
    id: 'llm:custom',
    serviceType: 'llm',
    preset: 'custom',
    displayName: '自定义接入',
    defaultProtocol: 'openai_chat',
    defaultBaseUrl: '',
    defaultProviderCode: '',
  },
};

/**
 * 按渠道服务类型分片的内置渠道预设清单（SSOT，所有厂商官方地址均收敛在 packages/model-runtime 内部）：
 * - 每类只放有明确官方地址或专属协议语义的内置渠道，末项统一为「自定义接入」
 * - 私有化向量、私有化重排、标准审核服务均统一走「自定义接入」
 */
export const SERVICE_PROVIDER_PRESETS: readonly ProviderPresetSpec[] = [
  // 1. 对话与多模态
  PROVIDER_PRESETS.deepseek,
  PROVIDER_PRESETS.aliyun_bailian,
  PROVIDER_PRESETS.volcengine_ark,
  PROVIDER_PRESETS.moonshot_kimi,
  PROVIDER_PRESETS.zhipu_glm,
  PROVIDER_PRESETS.custom,

  // 2. 向量检索
  {
    id: 'embedding:zhipu_glm',
    serviceType: 'embedding',
    preset: 'zhipu_glm',
    displayName: '智谱 GLM',
    defaultProtocol: 'embedding_openai',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultProviderCode: 'zhipu_emb',
  },
  {
    id: 'embedding:aliyun_bailian',
    serviceType: 'embedding',
    preset: 'aliyun_bailian',
    displayName: '阿里云百炼',
    defaultProtocol: 'embedding_openai',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultProviderCode: 'bailian_emb',
  },
  {
    id: 'embedding:volcengine_ark',
    serviceType: 'embedding',
    preset: 'volcengine_ark',
    displayName: '火山方舟',
    defaultProtocol: 'embedding_openai',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultProviderCode: 'ark_emb',
  },
  {
    id: 'embedding:custom',
    serviceType: 'embedding',
    preset: 'custom',
    displayName: '自定义接入',
    defaultProtocol: 'embedding_openai',
    defaultBaseUrl: '',
    defaultProviderCode: '',
  },

  // 3. 检索重排
  {
    id: 'rerank:aliyun_bailian',
    serviceType: 'rerank',
    preset: 'aliyun_bailian',
    displayName: '阿里云百炼',
    defaultProtocol: 'dashscope_rerank',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    defaultProviderCode: 'bailian_rerank',
  },
  {
    id: 'rerank:siliconflow',
    serviceType: 'rerank',
    preset: 'custom',
    displayName: '硅基流动',
    defaultProtocol: 'rerank_standard',
    defaultBaseUrl: 'https://api.siliconflow.cn/v1',
    defaultProviderCode: 'siliconflow_rerank',
  },
  {
    id: 'rerank:jina',
    serviceType: 'rerank',
    preset: 'custom',
    displayName: 'Jina AI',
    defaultProtocol: 'rerank_standard',
    defaultBaseUrl: 'https://api.jina.ai/v1',
    defaultProviderCode: 'jina_rerank',
  },
  {
    id: 'rerank:custom',
    serviceType: 'rerank',
    preset: 'custom',
    displayName: '自定义接入',
    defaultProtocol: 'rerank_standard',
    defaultBaseUrl: '',
    defaultProviderCode: '',
  },

  // 4. 文档解析
  {
    id: 'ocr:zhipu_glm',
    serviceType: 'ocr',
    preset: 'zhipu_glm',
    displayName: '智谱 GLM-OCR',
    defaultProtocol: 'ocr_zhipu_layout',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultProviderCode: 'zhipu_ocr',
  },
  {
    id: 'ocr:paddle_local',
    serviceType: 'ocr',
    preset: 'custom',
    displayName: '私有化 PaddleOCR',
    defaultProtocol: 'ocr_paddle',
    defaultBaseUrl: 'http://127.0.0.1:8080',
    defaultProviderCode: 'paddle_ocr',
  },
  {
    id: 'ocr:aliyun_doc',
    serviceType: 'ocr',
    preset: 'aliyun_bailian',
    displayName: '阿里云文档解析',
    defaultProtocol: 'ocr_cloud_aliyun',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    defaultProviderCode: 'aliyun_ocr',
  },
  {
    id: 'ocr:custom',
    serviceType: 'ocr',
    preset: 'custom',
    displayName: '自定义接入',
    defaultProtocol: 'ocr_paddle',
    defaultBaseUrl: '',
    defaultProviderCode: '',
  },

  // 5. 内容安全审核
  {
    id: 'moderation:aliyun',
    serviceType: 'moderation',
    preset: 'aliyun_bailian',
    displayName: '阿里云内容安全',
    defaultProtocol: 'moderation_aliyun',
    defaultBaseUrl: 'https://green-cip.cn-shanghai.aliyuncs.com',
    defaultProviderCode: 'aliyun_mod',
  },
  {
    id: 'moderation:custom',
    serviceType: 'moderation',
    preset: 'custom',
    displayName: '自定义接入',
    defaultProtocol: 'moderation_standard',
    defaultBaseUrl: '',
    defaultProviderCode: '',
  },

  // 6. 图像生成
  {
    id: 'image_gen:aliyun_bailian',
    serviceType: 'image_gen',
    preset: 'aliyun_bailian',
    displayName: '阿里云百炼万相',
    defaultProtocol: 'dashscope_image_async',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    defaultProviderCode: 'bailian_img',
  },
  {
    id: 'image_gen:volcengine_ark',
    serviceType: 'image_gen',
    preset: 'volcengine_ark',
    displayName: '火山方舟 Seedream',
    defaultProtocol: 'image_openai',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultProviderCode: 'ark_img',
  },
  {
    id: 'image_gen:zhipu_glm',
    serviceType: 'image_gen',
    preset: 'zhipu_glm',
    displayName: '智谱 CogView',
    defaultProtocol: 'image_openai',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultProviderCode: 'zhipu_img',
  },
  {
    id: 'image_gen:custom',
    serviceType: 'image_gen',
    preset: 'custom',
    displayName: '自定义接入',
    defaultProtocol: 'image_openai',
    defaultBaseUrl: '',
    defaultProviderCode: '',
  },

  // 7. 视频生成
  {
    id: 'video_gen:aliyun_bailian',
    serviceType: 'video_gen',
    preset: 'aliyun_bailian',
    displayName: '阿里云百炼万相视频',
    defaultProtocol: 'dashscope_video_async',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    defaultProviderCode: 'bailian_vid',
  },
  {
    id: 'video_gen:volcengine_ark',
    serviceType: 'video_gen',
    preset: 'volcengine_ark',
    displayName: '火山方舟 Seedance',
    defaultProtocol: 'ark_video_async',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultProviderCode: 'ark_vid',
  },
  {
    id: 'video_gen:zhipu_glm',
    serviceType: 'video_gen',
    preset: 'zhipu_glm',
    displayName: '智谱 CogVideoX',
    defaultProtocol: 'zhipu_video_async',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultProviderCode: 'zhipu_vid',
  },
  {
    id: 'video_gen:custom',
    serviceType: 'video_gen',
    preset: 'custom',
    displayName: '自定义接入',
    defaultProtocol: 'dashscope_video_async',
    defaultBaseUrl: '',
    defaultProviderCode: '',
  },

  // 8. 语音转写
  {
    id: 'asr:aliyun_bailian',
    serviceType: 'asr',
    preset: 'aliyun_bailian',
    displayName: '阿里云百炼语音',
    defaultProtocol: 'dashscope_asr_async',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    defaultProviderCode: 'bailian_asr',
  },
  {
    id: 'asr:custom',
    serviceType: 'asr',
    preset: 'custom',
    displayName: '自定义 / 私有化接入',
    defaultProtocol: 'asr_openai',
    defaultBaseUrl: '',
    defaultProviderCode: '',
  },

  // 9. 语音合成
  {
    id: 'tts:aliyun_bailian',
    serviceType: 'tts',
    preset: 'aliyun_bailian',
    displayName: '阿里云百炼语音',
    defaultProtocol: 'dashscope_tts',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    defaultProviderCode: 'bailian_tts',
  },
  {
    id: 'tts:custom',
    serviceType: 'tts',
    preset: 'custom',
    displayName: '自定义 / 私有化接入',
    defaultProtocol: 'tts_openai',
    defaultBaseUrl: '',
    defaultProviderCode: '',
  },

  // 10. 实时语音（预留）
  {
    id: 'realtime_voice:custom',
    serviceType: 'realtime_voice',
    preset: 'custom',
    displayName: '实时语音网关（预留）',
    defaultProtocol: 'realtime_ws',
    defaultBaseUrl: '',
    defaultProviderCode: '',
  },
];

/** 978：渠道协议与模型主类型严格 1:1 确定性映射（由 MODEL_PROTOCOL_MANIFEST 唯一决定） */
export function inferModelType(_providerModelId: string, protocol: ModelWireProtocol): ModelType {
  return MODEL_PROTOCOL_MANIFEST[protocol].serviceType;
}

/** 基于模型主类型与厂商原生模型 ID 启发式推断默认能力标签（供一键同步预填，运营可编辑） */
export function inferModelCapabilities(
  providerModelId: string,
  protocol: ModelWireProtocol,
  modelType?: ModelType,
): ModelCapability[] {
  const resolvedType = modelType ?? inferModelType(providerModelId, protocol);
  const caps = new Set<ModelCapability>(MODEL_TYPE_MANIFEST[resolvedType].defaultCapabilities);

  if (resolvedType !== 'llm') {
    return [...caps];
  }

  const lower = providerModelId.toLowerCase();
  if (
    lower.includes('reasoner') ||
    lower.includes('r1') ||
    lower.includes('qwq') ||
    lower.includes('thinking') ||
    /^o[134](?:-|$)/.test(lower)
  ) {
    caps.add('reasoning');
  }

  if (
    lower.includes('vl') ||
    lower.includes('vision') ||
    lower.includes('4o') ||
    lower.includes('gemini') ||
    lower.includes('claude-3') ||
    lower.includes('claude-sonnet-4') ||
    lower.includes('claude-opus-4') ||
    lower.includes('glm-4v')
  ) {
    caps.add('vision');
  }

  if (!lower.includes('deepseek-reasoner') && !lower.includes('qwq')) {
    caps.add('tool_use');
  }

  if (
    (protocol === 'openai_chat' || protocol === 'openai_responses') &&
    !lower.includes('reasoner') &&
    !/^o[134](?:-|$)/.test(lower)
  ) {
    caps.add('logprobs');
  }

  return [...caps];
}
