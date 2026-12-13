import {
  MODEL_PROTOCOL_MANIFEST,
  MODEL_TYPE_MANIFEST,
  type ModelCapability,
  type ModelType,
  type ModelWireProtocol,
  type ThinkingMode,
} from '@lingshu/shared';

/** L4 兜底：按协议推断模型主类型 */
export function inferModelType(_providerModelId: string, protocol: ModelWireProtocol): ModelType {
  return MODEL_PROTOCOL_MANIFEST[protocol].serviceType;
}

/** 统一厂商 /models 跨能力域分类：按模型 ID 命名特征推断主类型（无特征默认 llm） */
export function classifyModelTypeById(providerModelId: string): ModelType {
  const lower = providerModelId.toLowerCase();
  if (/embed|bge-|text-embedding/.test(lower)) return 'embedding';
  if (/rerank/.test(lower)) return 'rerank';
  if (/ocr|layout/.test(lower)) return 'ocr';
  if (/moderation|guard|green|security/.test(lower)) return 'moderation';
  if (/video|seedance|cogvideo|wan\d*-(?:t2v|i2v|kf2v)|t2v|i2v/.test(lower)) return 'video_gen';
  if (/image|seedream|cogview|wanx|wan\d*-t2i|t2i|flux|dall-e/.test(lower)) return 'image_gen';
  if (/paraformer|sensevoice|whisper|asr|transcri/.test(lower)) return 'asr';
  if (/tts|cosyvoice|speech-synth|text-to-speech/.test(lower)) return 'tts';
  return 'llm';
}

/** L4 兜底：按模型 ID 启发式推断思考模式（仅在 L1/L2 无元数据时使用，运营可编辑，L3 可实测校正） */
export function inferThinkingMode(providerModelId: string): ThinkingMode {
  const lower = providerModelId.toLowerCase();
  if (lower.includes('reasoner') || lower.includes('deepseek-r1') || lower.includes('qwq') || /^o[134](?:-|$)/.test(lower)) {
    return 'always_on';
  }
  if (lower.includes('thinking')) return 'always_on';
  return 'none';
}

/** L4 兜底：基于模型主类型与厂商原生模型 ID 启发式推断默认能力标签（运营可编辑） */
export function inferModelCapabilities(
  providerModelId: string,
  protocol: ModelWireProtocol,
  modelType?: ModelType,
): ModelCapability[] {
  const resolvedType = modelType ?? inferModelType(providerModelId, protocol);
  const caps = new Set<ModelCapability>(MODEL_TYPE_MANIFEST[resolvedType].defaultCapabilities);
  if (resolvedType !== 'llm') return [...caps];

  const lower = providerModelId.toLowerCase();
  if (inferThinkingMode(providerModelId) !== 'none') caps.add('reasoning');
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
  if (!lower.includes('deepseek-reasoner') && !lower.includes('qwq')) caps.add('tool_use');
  if (
    (protocol === 'openai_chat' || protocol === 'openai_responses') &&
    !lower.includes('reasoner') &&
    !/^o[134](?:-|$)/.test(lower)
  ) {
    caps.add('logprobs');
  }
  return [...caps];
}
