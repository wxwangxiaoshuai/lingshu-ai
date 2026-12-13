import {
  AppError,
  MODEL_PROTOCOL_MANIFEST,
  type ModelProviderPreset,
  type ModelType,
  type ModelWireProtocol,
} from '@lingshu/shared';
import type { DecryptedProviderAccount, DecryptedProviderConfig } from '../types.js';

export interface VendorDomainDefault {
  readonly defaultProtocol: ModelWireProtocol;
  readonly allowedProtocols: readonly ModelWireProtocol[];
  readonly defaultBaseUrl: string;
  /** 'primary' 复用厂商主 API Key；'aliyun_ak_sk' 需在能力域覆写独立 AK/SK */
  readonly credentialMode: 'primary' | 'aliyun_ak_sk';
  readonly supportsDiscovery: boolean;
}

export interface UnifiedVendorSpec {
  readonly preset: ModelProviderPreset;
  readonly displayName: string;
  readonly defaultProviderCode: string;
  readonly domains: Partial<Record<ModelType, VendorDomainDefault>>;
}

/**
 * 963 统一厂商多能力目录（彻底替代旧分片 PROVIDER_PRESETS / SERVICE_PROVIDER_PRESETS）
 * D6：aliyun_bailian（展示名「千问」）延续 0020 决议，默认采用千问统一网关地址。
 */
export const UNIFIED_VENDOR_CATALOG: Record<ModelProviderPreset, UnifiedVendorSpec> = {
  aliyun_bailian: {
    preset: 'aliyun_bailian',
    displayName: '千问',
    defaultProviderCode: 'qianwen',
    domains: {
      llm: {
        defaultProtocol: 'openai_chat',
        allowedProtocols: ['openai_chat', 'openai_responses'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
      embedding: {
        defaultProtocol: 'embedding_openai',
        allowedProtocols: ['embedding_openai'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
      rerank: {
        defaultProtocol: 'dashscope_rerank',
        allowedProtocols: ['dashscope_rerank'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/api/v1',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      ocr: {
        defaultProtocol: 'ocr_cloud_aliyun',
        allowedProtocols: ['ocr_cloud_aliyun'],
        defaultBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      moderation: {
        defaultProtocol: 'moderation_aliyun',
        allowedProtocols: ['moderation_aliyun'],
        defaultBaseUrl: 'https://green-cip.cn-shanghai.aliyuncs.com',
        credentialMode: 'aliyun_ak_sk',
        supportsDiscovery: true,
      },
      image_gen: {
        defaultProtocol: 'dashscope_image_async',
        allowedProtocols: ['dashscope_image_async', 'image_openai'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/api/v1',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      video_gen: {
        defaultProtocol: 'dashscope_video_async',
        allowedProtocols: ['dashscope_video_async'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/api/v1',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      asr: {
        defaultProtocol: 'dashscope_asr_async',
        allowedProtocols: ['dashscope_asr_async'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/api/v1',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      tts: {
        defaultProtocol: 'dashscope_tts',
        allowedProtocols: ['dashscope_tts'],
        defaultBaseUrl: 'https://maas.qianwenaiapi.com/api/v1',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
    },
  },
  volcengine_ark: {
    preset: 'volcengine_ark',
    displayName: '火山方舟',
    defaultProviderCode: 'volcengine_ark',
    domains: {
      llm: {
        defaultProtocol: 'openai_chat',
        allowedProtocols: ['openai_chat', 'openai_responses'],
        defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
      embedding: {
        defaultProtocol: 'embedding_openai',
        allowedProtocols: ['embedding_openai'],
        defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
      image_gen: {
        defaultProtocol: 'image_openai',
        allowedProtocols: ['image_openai'],
        defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      video_gen: {
        defaultProtocol: 'ark_video_async',
        allowedProtocols: ['ark_video_async'],
        defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
    },
  },
  zhipu_glm: {
    preset: 'zhipu_glm',
    displayName: '智谱 GLM',
    defaultProviderCode: 'zhipu_glm',
    domains: {
      llm: {
        defaultProtocol: 'openai_chat',
        allowedProtocols: ['openai_chat'],
        defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
      embedding: {
        defaultProtocol: 'embedding_openai',
        allowedProtocols: ['embedding_openai'],
        defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
      ocr: {
        defaultProtocol: 'ocr_zhipu_layout',
        allowedProtocols: ['ocr_zhipu_layout'],
        defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      image_gen: {
        defaultProtocol: 'image_openai',
        allowedProtocols: ['image_openai'],
        defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
      video_gen: {
        defaultProtocol: 'zhipu_video_async',
        allowedProtocols: ['zhipu_video_async'],
        defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        credentialMode: 'primary',
        supportsDiscovery: false,
      },
    },
  },
  deepseek: {
    preset: 'deepseek',
    displayName: 'DeepSeek 官方',
    defaultProviderCode: 'deepseek',
    domains: {
      llm: {
        defaultProtocol: 'openai_chat',
        allowedProtocols: ['openai_chat'],
        defaultBaseUrl: 'https://api.deepseek.com/v1',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
    },
  },
  moonshot_kimi: {
    preset: 'moonshot_kimi',
    displayName: '月之暗面 Kimi',
    defaultProviderCode: 'moonshot_kimi',
    domains: {
      llm: {
        defaultProtocol: 'openai_chat',
        allowedProtocols: ['openai_chat'],
        defaultBaseUrl: 'https://api.moonshot.cn/v1',
        credentialMode: 'primary',
        supportsDiscovery: true,
      },
    },
  },
  custom: {
    preset: 'custom',
    displayName: '自定义接入',
    defaultProviderCode: '',
    domains: {},
  },
};

/**
 * 将「统一厂商账号 + 能力域局部覆写 + 单模型协议覆写」物化为驱动层消费的标准 DecryptedProviderConfig
 * 优先级：单模型 protocolOverride > 厂商 capabilityOverrides[modelType] > UNIFIED_VENDOR_CATALOG[preset].domains[modelType]
 */
export function resolveEffectiveProviderEndpoint(
  account: DecryptedProviderAccount,
  modelType: ModelType,
  protocolOverride?: ModelWireProtocol | null,
): DecryptedProviderConfig {
  if (account.preset === 'custom') {
    if (!account.customProtocol || !account.customBaseUrl) {
      throw AppError.of({
        code: 'PROVIDER_MISCONFIGURED',
        httpStatus: 422,
        message: `自定义渠道「${account.displayName}」缺少协议或接口地址`,
      });
    }
    return {
      id: account.id,
      providerCode: account.providerCode,
      displayName: account.displayName,
      preset: account.preset,
      protocol: protocolOverride ?? account.customProtocol,
      baseUrl: account.customBaseUrl,
      apiKey: account.apiKey,
      customHeaders: account.customHeaders,
      defaultTimeoutMs: account.defaultTimeoutMs,
    };
  }

  const vendorSpec = UNIFIED_VENDOR_CATALOG[account.preset];
  const domainDefault = vendorSpec.domains[modelType];
  const domainOverride = account.capabilityOverrides[modelType];
  if (!domainDefault && !domainOverride?.protocol) {
    throw AppError.of({
      code: 'PROVIDER_DOMAIN_UNSUPPORTED',
      httpStatus: 422,
      message: `厂商「${account.displayName}」未配置能力域 ${modelType} 的协议与端点`,
    });
  }

  const protocol = protocolOverride ?? domainOverride?.protocol ?? domainDefault!.defaultProtocol;
  const baseUrl = domainOverride?.baseUrl ?? domainDefault?.defaultBaseUrl ?? '';
  const needsIndependentCred = domainDefault?.credentialMode === 'aliyun_ak_sk';
  const apiKey = needsIndependentCred
    ? (domainOverride?.apiKey ?? '')
    : (domainOverride?.apiKey ?? account.apiKey);

  if (!MODEL_PROTOCOL_MANIFEST[protocol].allowEmptyApiKey && apiKey.trim().length < 4) {
    throw AppError.of({
      code: 'PROVIDER_DOMAIN_CREDENTIAL_MISSING',
      httpStatus: 422,
      message: `厂商「${account.displayName}」的 ${modelType} 能力域需补充独立凭证后方可使用`,
    });
  }

  return {
    id: account.id,
    providerCode: account.providerCode,
    displayName: account.displayName,
    preset: account.preset,
    protocol,
    baseUrl,
    apiKey,
    customHeaders: { ...account.customHeaders, ...(domainOverride?.customHeaders ?? {}) },
    defaultTimeoutMs: account.defaultTimeoutMs,
  };
}
