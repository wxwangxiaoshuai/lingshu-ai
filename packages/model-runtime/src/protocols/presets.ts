import type { ModelCapability, ModelProviderPreset, ModelWireProtocol } from '@lingshu/shared';

export interface ProviderPresetSpec {
  readonly preset: ModelProviderPreset;
  readonly displayName: string;
  readonly defaultProtocol: ModelWireProtocol;
  readonly defaultBaseUrl: string;
  readonly defaultProviderCode: string;
}

/** 6 类供应商预设配置（仅作默认参考，运营可在接入渠道时自由覆写协议与 Base URL） */
export const PROVIDER_PRESETS: Record<ModelProviderPreset, ProviderPresetSpec> = {
  deepseek: {
    preset: 'deepseek',
    displayName: 'DeepSeek 官方',
    defaultProtocol: 'openai_chat',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultProviderCode: 'deepseek',
  },
  aliyun_bailian: {
    preset: 'aliyun_bailian',
    displayName: '阿里云百炼',
    defaultProtocol: 'openai_chat',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultProviderCode: 'aliyun_bailian',
  },
  volcengine_ark: {
    preset: 'volcengine_ark',
    displayName: '火山方舟',
    defaultProtocol: 'openai_chat',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultProviderCode: 'volcengine_ark',
  },
  moonshot_kimi: {
    preset: 'moonshot_kimi',
    displayName: '月之暗面 Kimi',
    defaultProtocol: 'openai_chat',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultProviderCode: 'moonshot_kimi',
  },
  zhipu_glm: {
    preset: 'zhipu_glm',
    displayName: '智谱 GLM',
    defaultProtocol: 'openai_chat',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultProviderCode: 'zhipu_glm',
  },
  custom: {
    preset: 'custom',
    displayName: '自定义接入',
    defaultProtocol: 'openai_chat',
    defaultBaseUrl: '',
    defaultProviderCode: 'custom',
  },
};

/** 基于厂商原生模型 ID 启发式推断默认能力标签（供一键同步预填，运营可编辑） */
export function inferModelCapabilities(
  providerModelId: string,
  protocol: ModelWireProtocol,
): ModelCapability[] {
  const lower = providerModelId.toLowerCase();
  const caps = new Set<ModelCapability>(['chat', 'structured']);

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
