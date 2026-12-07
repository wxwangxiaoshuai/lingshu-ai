import {
  parseModelConfigByType,
  type AsrModelConfig,
  type ImageGenModelConfig,
  type ModelConfigJson,
  type ModelType,
  type ModelWireProtocol,
  type TtsModelConfig,
  type VideoGenModelConfig,
} from '@lingshu/shared';

export interface ModelPresetSpec {
  readonly id: string;
  readonly modelType: 'image_gen' | 'video_gen' | 'asr' | 'tts';
  readonly protocols?: readonly ModelWireProtocol[];
  /** 厂商原始模型 ID 前缀列表（小写前缀匹配） */
  readonly modelIdPrefixes: readonly string[];
  readonly vendorLabel: string;
  readonly config: ImageGenModelConfig | VideoGenModelConfig | AsrModelConfig | TtsModelConfig;
}

/**
 * 19 组主流媒资与语音模型内置规格/音色预设（PRD 第 8 节表 2 真源）：
 * - 运营在管理端新增或一键同步模型时按 protocol + providerModelId 前缀自动预填 model_assets.config_json
 * - 未命中时回退 parseModelConfigByType(modelType, {}) 协议级安全默认模板
 */
export const MODEL_PRESET_SPECS: readonly ModelPresetSpec[] = [
  // ==================== 1. 图像生成（6 组） ====================
  {
    id: 'img:bailian_wan',
    modelType: 'image_gen',
    protocols: ['dashscope_image_async', 'image_openai'],
    modelIdPrefixes: ['wan2.', 'wanx'],
    vendorLabel: '阿里云百炼',
    config: {
      supportedSizes: ['1024x1024', '1280x720', '720x1280', '1440x1440'],
      supportedAspectRatios: ['1:1', '16:9', '9:16', '3:4', '4:3'],
      maxImagesPerCall: 4,
      maxReferenceImages: 2,
      supportsEdit: true,
      qualityMultipliers: { standard: 10_000, hd: 15_000 },
    },
  },
  {
    id: 'img:bailian_qwen_image',
    modelType: 'image_gen',
    protocols: ['dashscope_image_async', 'image_openai'],
    modelIdPrefixes: ['qwen-image'],
    vendorLabel: '阿里云百炼',
    config: {
      supportedSizes: ['1024x1024', '1328x1328', '1664x928', '928x1664'],
      supportedAspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
      maxImagesPerCall: 4,
      maxReferenceImages: 1,
      supportsEdit: false,
      qualityMultipliers: { standard: 10_000, hd: 15_000 },
    },
  },
  {
    id: 'img:ark_seedream',
    modelType: 'image_gen',
    protocols: ['image_openai'],
    modelIdPrefixes: ['doubao-seedream', 'seedream'],
    vendorLabel: '火山方舟',
    config: {
      supportedSizes: ['1024x1024', '2048x2048', '1920x1080', '1080x1920'],
      supportedAspectRatios: ['1:1', '16:9', '9:16', '3:4', '4:3'],
      maxImagesPerCall: 4,
      maxReferenceImages: 2,
      supportsEdit: true,
      qualityMultipliers: { standard: 10_000, hd: 15_000, ultra: 20_000 },
    },
  },
  {
    id: 'img:zhipu_cogview',
    modelType: 'image_gen',
    protocols: ['image_openai'],
    modelIdPrefixes: ['cogview-'],
    vendorLabel: '智谱 GLM',
    config: {
      supportedSizes: ['1024x1024', '1440x720', '720x1440', '1280x1280'],
      supportedAspectRatios: ['1:1', '16:9', '9:16'],
      maxImagesPerCall: 1,
      maxReferenceImages: 0,
      supportsEdit: false,
      qualityMultipliers: { standard: 10_000, hd: 15_000 },
    },
  },
  {
    id: 'img:openai_gpt_image',
    modelType: 'image_gen',
    protocols: ['image_openai'],
    modelIdPrefixes: ['gpt-image-'],
    vendorLabel: 'OpenAI 兼容',
    config: {
      supportedSizes: ['1024x1024', '1024x1536', '1536x1024'],
      supportedAspectRatios: ['1:1', '9:16', '16:9'],
      maxImagesPerCall: 4,
      maxReferenceImages: 4,
      supportsEdit: true,
      qualityMultipliers: { standard: 10_000, hd: 20_000, ultra: 40_000 },
    },
  },
  {
    id: 'img:openai_dalle3',
    modelType: 'image_gen',
    protocols: ['image_openai'],
    modelIdPrefixes: ['dall-e-3'],
    vendorLabel: 'OpenAI 兼容',
    config: {
      supportedSizes: ['1024x1024', '1792x1024', '1024x1792'],
      supportedAspectRatios: ['1:1', '16:9', '9:16'],
      maxImagesPerCall: 1,
      maxReferenceImages: 0,
      supportsEdit: false,
      qualityMultipliers: { standard: 10_000, hd: 20_000 },
    },
  },

  // ==================== 2. 视频生成（5 组） ====================
  {
    id: 'vid:bailian_wan_pro',
    modelType: 'video_gen',
    protocols: ['dashscope_video_async'],
    modelIdPrefixes: ['wan2.6', 'wan2.7', 'wan3'],
    vendorLabel: '阿里云百炼',
    config: {
      supportedResolutions: ['480p', '720p', '1080p'],
      supportedDurations: [5, 10],
      supportedAspectRatios: ['16:9', '9:16', '1:1'],
      supportsFirstFrame: true,
      supportsLastFrame: true,
      maxReferenceImages: 2,
      supportsAudio: true,
      resolutionMultipliers: { '480p': 7_000, '720p': 10_000, '1080p': 18_000 },
      audioMultiplier: 15_000,
    },
  },
  {
    id: 'vid:bailian_wan_turbo',
    modelType: 'video_gen',
    protocols: ['dashscope_video_async'],
    modelIdPrefixes: ['wan2.1'],
    vendorLabel: '阿里云百炼极速版',
    config: {
      supportedResolutions: ['480p', '720p'],
      supportedDurations: [5],
      supportedAspectRatios: ['16:9', '9:16', '1:1'],
      supportsFirstFrame: true,
      supportsLastFrame: false,
      maxReferenceImages: 0,
      supportsAudio: false,
      resolutionMultipliers: { '480p': 7_000, '720p': 10_000 },
      audioMultiplier: 10_000,
    },
  },
  {
    id: 'vid:ark_seedance',
    modelType: 'video_gen',
    protocols: ['ark_video_async'],
    modelIdPrefixes: ['doubao-seedance', 'seedance'],
    vendorLabel: '火山方舟',
    config: {
      supportedResolutions: ['480p', '720p', '1080p'],
      supportedDurations: [4, 5, 6, 10],
      supportedAspectRatios: ['16:9', '9:16', '1:1', '3:4', '4:3'],
      supportsFirstFrame: true,
      supportsLastFrame: true,
      maxReferenceImages: 2,
      supportsAudio: true,
      resolutionMultipliers: { '480p': 7_000, '720p': 10_000, '1080p': 18_000 },
      audioMultiplier: 15_000,
    },
  },
  {
    id: 'vid:zhipu_cogvideox3',
    modelType: 'video_gen',
    protocols: ['zhipu_video_async'],
    modelIdPrefixes: ['cogvideox-3'],
    vendorLabel: '智谱 GLM',
    config: {
      supportedResolutions: ['720p', '1080p'],
      supportedDurations: [5, 10],
      supportedAspectRatios: ['16:9', '9:16', '1:1'],
      supportsFirstFrame: true,
      supportsLastFrame: true,
      maxReferenceImages: 0,
      supportsAudio: false,
      resolutionMultipliers: { '720p': 10_000, '1080p': 18_000 },
      audioMultiplier: 10_000,
    },
  },
  {
    id: 'vid:zhipu_cogvideox2',
    modelType: 'video_gen',
    protocols: ['zhipu_video_async'],
    modelIdPrefixes: ['cogvideox-2', 'cogvideox-flash'],
    vendorLabel: '智谱 GLM',
    config: {
      supportedResolutions: ['720p', '1080p'],
      supportedDurations: [5],
      supportedAspectRatios: ['16:9', '9:16', '1:1'],
      supportsFirstFrame: true,
      supportsLastFrame: false,
      maxReferenceImages: 0,
      supportsAudio: false,
      resolutionMultipliers: { '720p': 10_000, '1080p': 18_000 },
      audioMultiplier: 10_000,
    },
  },

  // ==================== 3. 语音转写 ASR（3 组） ====================
  {
    id: 'asr:bailian_paraformer',
    modelType: 'asr',
    protocols: ['dashscope_asr_async'],
    modelIdPrefixes: ['paraformer', 'sensevoice'],
    vendorLabel: '阿里云百炼',
    config: {
      supportedFormats: ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'mp4'],
      maxSyncDurationSeconds: 60,
      maxSyncFileSizeBytes: 25 * 1024 * 1024,
      maxAsyncDurationSeconds: 3600,
      supportsDiarization: true,
      supportsHotwords: true,
    },
  },
  {
    id: 'asr:openai_whisper',
    modelType: 'asr',
    protocols: ['asr_openai'],
    modelIdPrefixes: ['whisper', 'gpt-transcribe'],
    vendorLabel: 'OpenAI 兼容',
    config: {
      supportedFormats: ['mp3', 'wav', 'm4a', 'webm', 'mp4'],
      maxSyncDurationSeconds: 60,
      maxSyncFileSizeBytes: 25 * 1024 * 1024,
      maxAsyncDurationSeconds: 3600,
      supportsDiarization: false,
      supportsHotwords: true,
    },
  },
  {
    id: 'asr:selfhosted_opensource',
    modelType: 'asr',
    protocols: ['asr_openai'],
    modelIdPrefixes: ['faster-whisper', 'funasr'],
    vendorLabel: '私有化开源',
    config: {
      supportedFormats: ['mp3', 'wav', 'm4a', 'flac', 'ogg'],
      maxSyncDurationSeconds: 60,
      maxSyncFileSizeBytes: 25 * 1024 * 1024,
      maxAsyncDurationSeconds: 3600,
      supportsDiarization: true,
      supportsHotwords: true,
    },
  },

  // ==================== 4. 语音合成 TTS（5 组） ====================
  {
    id: 'tts:bailian_cosyvoice_v2_v3',
    modelType: 'tts',
    protocols: ['dashscope_tts'],
    modelIdPrefixes: ['cosyvoice-v2', 'cosyvoice-v3-flash', 'cosyvoice-v3-plus'],
    vendorLabel: '阿里云百炼',
    config: {
      voiceCatalog: [
        { id: 'longanyang', label: '龙安洋·阳光男', gender: 'male', style: '阳光' },
        { id: 'longanhuan', label: '龙安欢·元气女', gender: 'female', style: '元气' },
        { id: 'longxiaochun', label: '龙小春·自然女', gender: 'female', style: '自然' },
        { id: 'longlaotie', label: '龙老铁·东北男', gender: 'male', style: '东北' },
        { id: 'longwan', label: '龙婉·温婉女', gender: 'female', style: '温婉' },
      ],
      defaultVoice: 'longanyang',
      allowCustomVoiceId: true,
      supportedFormats: ['mp3', 'wav', 'pcm'],
      maxSyncChars: 2_000,
      maxAsyncChars: 50_000,
      charCountMode: 'cjk_double',
    },
  },
  {
    id: 'tts:bailian_cosyvoice_v35',
    modelType: 'tts',
    protocols: ['dashscope_tts'],
    modelIdPrefixes: ['cosyvoice-v3.5'],
    vendorLabel: '阿里云百炼',
    config: {
      voiceCatalog: [],
      defaultVoice: '',
      allowCustomVoiceId: true,
      supportedFormats: ['mp3', 'wav', 'pcm'],
      maxSyncChars: 2_000,
      maxAsyncChars: 50_000,
      charCountMode: 'cjk_double',
    },
  },
  {
    id: 'tts:bailian_qwen_tts',
    modelType: 'tts',
    protocols: ['dashscope_tts'],
    modelIdPrefixes: ['qwen3-tts', 'qwen-tts'],
    vendorLabel: '阿里云百炼',
    config: {
      voiceCatalog: [
        { id: 'Cherry', label: '芊悦·阳光女', gender: 'female', style: '阳光' },
        { id: 'Serena', label: '苏瑶·温柔女', gender: 'female', style: '温柔' },
        { id: 'Ethan', label: '晨煦·温暖男', gender: 'male', style: '温暖' },
        { id: 'Chelsie', label: '千雪·二次元女', gender: 'female', style: '二次元' },
        { id: 'Momo', label: '茉兔·活泼女', gender: 'female', style: '活泼' },
      ],
      defaultVoice: 'Cherry',
      allowCustomVoiceId: true,
      supportedFormats: ['mp3', 'wav', 'pcm'],
      maxSyncChars: 2_000,
      maxAsyncChars: 50_000,
      charCountMode: 'cjk_double',
    },
  },
  {
    id: 'tts:openai_tts',
    modelType: 'tts',
    protocols: ['tts_openai'],
    modelIdPrefixes: ['tts-1', 'gpt-4o-mini-tts'],
    vendorLabel: 'OpenAI 兼容',
    config: {
      voiceCatalog: [
        { id: 'alloy', label: 'Alloy·中性平衡', gender: 'neutral' },
        { id: 'echo', label: 'Echo·沉稳男声', gender: 'male' },
        { id: 'fable', label: 'Fable·叙事声线', gender: 'neutral' },
        { id: 'onyx', label: 'Onyx·低沉男声', gender: 'male' },
        { id: 'nova', label: 'Nova·清亮女声', gender: 'female' },
        { id: 'shimmer', label: 'Shimmer·柔和女声', gender: 'female' },
        { id: 'coral', label: 'Coral·自然女声', gender: 'female' },
        { id: 'sage', label: 'Sage·知性女声', gender: 'female' },
      ],
      defaultVoice: 'alloy',
      allowCustomVoiceId: true,
      supportedFormats: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
      maxSyncChars: 2_000,
      maxAsyncChars: 50_000,
      charCountMode: 'unicode',
    },
  },
  {
    id: 'tts:selfhosted_tts',
    modelType: 'tts',
    protocols: ['tts_openai'],
    modelIdPrefixes: ['fish-speech', 'gpt-sovits'],
    vendorLabel: '私有化 TTS',
    config: {
      voiceCatalog: [],
      defaultVoice: '',
      allowCustomVoiceId: true,
      supportedFormats: ['mp3', 'wav', 'pcm'],
      maxSyncChars: 2_000,
      maxAsyncChars: 50_000,
      charCountMode: 'unicode',
    },
  },
];

/** 按 modelType + protocol + providerModelId 前缀解析内置规格预设，未命中时返回协议默认配置 */
export function resolveModelPresetConfig(
  modelType: ModelType,
  protocol: ModelWireProtocol,
  providerModelId: string,
): { readonly matchedPresetId: string | null; readonly config: ModelConfigJson } {
  const normalizedId = providerModelId.trim().toLowerCase();
  const matched = MODEL_PRESET_SPECS.find(
    (spec) =>
      spec.modelType === modelType &&
      (!spec.protocols || spec.protocols.includes(protocol)) &&
      spec.modelIdPrefixes.some((prefix) => normalizedId.startsWith(prefix)),
  );
  if (matched) {
    return {
      matchedPresetId: matched.id,
      config: parseModelConfigByType(modelType, matched.config),
    };
  }
  return {
    matchedPresetId: null,
    config: parseModelConfigByType(modelType, {}),
  };
}
