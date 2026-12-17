import { z } from 'zod';
import type { AgentThinkingMode } from './agent.js';
import type { ModalityKey, ThinkingPolicy } from './model-runtime.js';
import type {
  MediaGenerationCapabilitiesDto,
  WebSearchCapabilityDto,
} from './open-execution.js';

/** 有效模态运行态状态（商家端工作台与自省引擎唯一契约） */
export const EFFECTIVE_MODALITY_STATUSES = ['OFF', 'NATIVE', 'BRIDGE', 'DEGRADED'] as const;
export const EffectiveModalityStatusSchema = z.enum(EFFECTIVE_MODALITY_STATUSES);
export type EffectiveModalityStatus = z.infer<typeof EffectiveModalityStatusSchema>;

/** 商家端深度思考控件三态契约 */
export const WORKBENCH_THINKING_CONTROLS = ['HIDDEN', 'LOCKED_ON', 'TOGGLEABLE'] as const;
export const WorkbenchThinkingControlSchema = z.enum(WORKBENCH_THINKING_CONTROLS);
export type WorkbenchThinkingControl = z.infer<typeof WorkbenchThinkingControlSchema>;

/** 四模态中文展示名 */
export const MODALITY_DISPLAY_LABELS: Readonly<Record<ModalityKey, string>> = {
  image: '图片',
  audio: '音频',
  video: '视频',
  document: '文档',
};

export interface ModalityAttachmentDefaultSpec {
  readonly label: string;
  readonly allowedMimeTypes: readonly string[];
  readonly maxSizeBytes: number;
  readonly maxDurationSeconds?: number;
}

/** 对话附件四模态单一真源默认上限与允许 MIME 列表 */
export const CHAT_ATTACHMENT_MODALITY_DEFAULTS = {
  maxAttachmentsPerMessage: 10,
  image: {
    label: '图片',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxSizeBytes: 10 * 1024 * 1024,
  },
  audio: {
    label: '音频',
    allowedMimeTypes: [
      'audio/mpeg',
      'audio/wav',
      'audio/mp4',
      'audio/x-m4a',
      'audio/ogg',
      'audio/webm',
    ],
    maxSizeBytes: 25 * 1024 * 1024,
    maxDurationSeconds: 300,
  },
  video: {
    label: '视频',
    allowedMimeTypes: ['video/mp4', 'video/quicktime', 'video/webm'],
    maxSizeBytes: 50 * 1024 * 1024,
    maxDurationSeconds: 120,
  },
  document: {
    label: '文档',
    allowedMimeTypes: [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/csv',
      'text/markdown',
      'text/plain',
    ],
    maxSizeBytes: 20 * 1024 * 1024,
  },
} as const satisfies {
  readonly maxAttachmentsPerMessage: number;
} & Record<ModalityKey, ModalityAttachmentDefaultSpec>;

/** chat_attachment 场景全模态允许 MIME 汇总（供 file-scene-policy 注册复用） */
export const CHAT_ATTACHMENT_ALL_ALLOWED_MIME_TYPES: readonly string[] = [
  ...CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.allowedMimeTypes,
  ...CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.allowedMimeTypes,
  ...CHAT_ATTACHMENT_MODALITY_DEFAULTS.video.allowedMimeTypes,
  ...CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.allowedMimeTypes,
];

/** chat_attachment 场景按模态单文件字节上限映射 */
export const CHAT_ATTACHMENT_MAX_SIZE_BY_MODALITY: Readonly<Record<ModalityKey, number>> = {
  image: CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.maxSizeBytes,
  audio: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.maxSizeBytes,
  video: CHAT_ATTACHMENT_MODALITY_DEFAULTS.video.maxSizeBytes,
  document: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.maxSizeBytes,
};

const DOCUMENT_MIME_SET = new Set<string>(CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.allowedMimeTypes);

/** 归一化 MIME 类型（去除 codecs 等参数并转小写） */
export function normalizeMimeType(mimeType: string): string {
  return mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
}

/** 按 MIME 类型推断所属模态（不识别时返回 null） */
export function inferModalityFromMime(mimeType: string): ModalityKey | null {
  const base = normalizeMimeType(mimeType);
  if (!base) return null;
  if (base.startsWith('image/')) return 'image';
  if (base.startsWith('audio/')) return 'audio';
  if (base.startsWith('video/')) return 'video';
  if (DOCUMENT_MIME_SET.has(base)) return 'document';
  return null;
}

/** 内部运行时单模态有效能力详情（包含桥接策略键，严禁直接对外下发） */
export interface EffectiveModalityDetail {
  readonly status: EffectiveModalityStatus;
  readonly bridgeProfileKey?: string;
  readonly bridgeStrategyVersion?: string;
  readonly allowedMimeTypes: readonly string[];
  readonly maxSizeBytes: number;
  readonly maxDurationSeconds?: number;
  readonly degradedReason?: string;
}

/** 内部运行时有效能力自省结果（供 API 门禁与 Agent Worker 使用） */
export interface EffectiveCapabilities {
  readonly profileKey: string;
  readonly policyFingerprint: string;
  readonly thinkingPolicy: ThinkingPolicy;
  readonly thinkingControl: WorkbenchThinkingControl;
  readonly defaultThinkingEnabled: boolean;
  readonly effectiveContextWindowTokens: number;
  readonly maxAttachmentsPerMessage: number;
  readonly modalities: Readonly<Record<ModalityKey, EffectiveModalityDetail>>;
}

/** 商家端脱敏单模态能力契约 DTO */
export interface AgentModalityCapabilityDto {
  readonly status: EffectiveModalityStatus;
  readonly allowedMimeTypes: readonly string[];
  readonly maxSizeBytes: number;
  readonly maxDurationSeconds?: number;
  readonly degradedReason?: string;
}

/** 商家端脱敏能力契约 DTO（严禁暴露 profileKey / modelKey / provider / bridgeProfileKey） */
export interface AgentCapabilitiesDto {
  readonly agentCode: string;
  readonly policyFingerprint: string;
  readonly maxAttachmentsPerMessage: number;
  readonly thinkingControl: WorkbenchThinkingControl;
  readonly defaultThinkingEnabled: boolean;
  readonly modalities: Readonly<Record<ModalityKey, AgentModalityCapabilityDto>>;
  /** 联网搜索脱敏能力块（严禁暴露底层搜索引擎名称与密钥） */
  readonly webSearch?: WebSearchCapabilityDto;
  /** AIGC 异步媒资生成脱敏能力块（严禁暴露底层模型路由 profileKey） */
  readonly mediaGeneration?: MediaGenerationCapabilitiesDto;
}

/** 输入物化步骤轨单附件进度明细（用于 tool.progress 聚合展示） */
export interface MaterializeProgressItem {
  readonly fileId: string;
  readonly fileName: string;
  readonly modality: ModalityKey;
  readonly status: 'running' | 'done' | 'failed';
  readonly cacheHit?: boolean;
  readonly summary?: string;
  readonly errorMessage?: string;
}

/** 将内部自省结果严格脱敏为商家端 DTO */
export function toAgentCapabilitiesDto(
  agentCode: string,
  effective: EffectiveCapabilities,
  openExecution?: {
    readonly webSearch?: WebSearchCapabilityDto;
    readonly mediaGeneration?: MediaGenerationCapabilitiesDto;
  },
): AgentCapabilitiesDto {
  const strip = (m: EffectiveModalityDetail): AgentModalityCapabilityDto => ({
    status: m.status,
    allowedMimeTypes: [...m.allowedMimeTypes],
    maxSizeBytes: m.maxSizeBytes,
    ...(m.maxDurationSeconds !== undefined ? { maxDurationSeconds: m.maxDurationSeconds } : {}),
    ...(m.degradedReason ? { degradedReason: m.degradedReason } : {}),
  });

  return {
    agentCode,
    policyFingerprint: effective.policyFingerprint,
    maxAttachmentsPerMessage: effective.maxAttachmentsPerMessage,
    thinkingControl: effective.thinkingControl,
    defaultThinkingEnabled: effective.defaultThinkingEnabled,
    modalities: {
      image: strip(effective.modalities.image),
      audio: strip(effective.modalities.audio),
      video: strip(effective.modalities.video),
      document: strip(effective.modalities.document),
    },
    ...(openExecution?.webSearch ? { webSearch: openExecution.webSearch } : {}),
    ...(openExecution?.mediaGeneration ? { mediaGeneration: openExecution.mediaGeneration } : {}),
  };
}

/** 归一化主 LLM enableThinking 布尔值（前后端与 agent-runtime 共用唯一口径） */
export function resolveEffectiveEnableThinking(
  thinkingPolicy: ThinkingPolicy,
  requestedMode: AgentThinkingMode | undefined,
): boolean {
  if (thinkingPolicy === 'off') return false;
  if (thinkingPolicy === 'always_on') return true;
  return requestedMode === 'DEEP';
}

/** 校验单个附件是否满足当前能力契约（前端草稿防呆 + 后端入口门禁共用） */
export function validateAttachmentAgainstCapabilities(
  file: {
    readonly fileName: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    readonly durationSeconds?: number;
  },
  capabilities: Pick<AgentCapabilitiesDto, 'modalities'>,
): { readonly ok: true; readonly modality: ModalityKey } | { readonly ok: false; readonly reason: string } {
  const normalizedMime = normalizeMimeType(file.mimeType);
  const modality = inferModalityFromMime(normalizedMime);
  if (!modality) {
    return { ok: false, reason: `暂不支持文件「${file.fileName}」的格式` };
  }
  const rule = capabilities.modalities[modality];
  const label = MODALITY_DISPLAY_LABELS[modality];
  if (rule.status === 'OFF') {
    return { ok: false, reason: `当前数字员工暂不支持上传${label}文件` };
  }
  if (rule.status === 'DEGRADED') {
    return { ok: false, reason: rule.degradedReason ?? `${label}识别暂时繁忙，请稍后再试` };
  }
  if (!rule.allowedMimeTypes.includes(normalizedMime)) {
    return { ok: false, reason: `${label}「${file.fileName}」格式不在当前允许范围内` };
  }
  if (file.sizeBytes > rule.maxSizeBytes) {
    return {
      ok: false,
      reason: `${label}「${file.fileName}」超过 ${Math.round(rule.maxSizeBytes / (1024 * 1024))}MB 限制`,
    };
  }
  if (
    rule.maxDurationSeconds !== undefined &&
    file.durationSeconds !== undefined &&
    file.durationSeconds > rule.maxDurationSeconds
  ) {
    const mins = Math.ceil(rule.maxDurationSeconds / 60);
    return { ok: false, reason: `${label}「${file.fileName}」超过 ${mins} 分钟时长限制` };
  }
  return { ok: true, modality };
}
