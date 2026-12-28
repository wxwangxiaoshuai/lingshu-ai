import {
  MODALITY_DISPLAY_LABELS,
  type AgentCapabilitiesDto,
} from './multimodal-capabilities.js';
import type { ModalityKey } from './model-runtime.js';

/** 对话附件 MIME → 文件扩展名（不含点号），供系统文件选择器 accept 使用 */
export const CHAT_ATTACHMENT_MIME_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'audio/mpeg': ['mp3'],
  'audio/wav': ['wav'],
  'audio/mp4': ['m4a'],
  'audio/x-m4a': ['m4a'],
  'audio/ogg': ['ogg'],
  'audio/webm': ['webm'],
  'video/mp4': ['mp4'],
  'video/quicktime': ['mov'],
  'video/webm': ['webm'],
  'application/pdf': ['pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'text/csv': ['csv'],
  'text/markdown': ['md'],
  'text/plain': ['txt'],
};

const PICKER_MODALITY_ORDER = ['image', 'document', 'audio', 'video'] as const satisfies readonly ModalityKey[];

export interface ChatAttachmentPickerSpec {
  /** 系统文件选择器 accept，形如 `.jpg,.png,.pdf`；无可用能力时为空串 */
  readonly accept: string;
  readonly extensions: readonly string[];
  readonly modalityLabels: readonly string[];
  readonly enabled: boolean;
}

/**
 * 按当前数字员工能力快照生成文件选择器规则。
 * 仅 NATIVE / BRIDGE 模态参与；OFF 与 DEGRADED 不进入可选扩展名。
 */
export function resolveChatAttachmentPicker(
  capabilities: Pick<AgentCapabilitiesDto, 'modalities'> | null | undefined,
): ChatAttachmentPickerSpec {
  const labels: string[] = [];
  const extensions: string[] = [];
  const seen = new Set<string>();

  for (const key of PICKER_MODALITY_ORDER) {
    const rule = capabilities?.modalities[key];
    if (!rule || (rule.status !== 'NATIVE' && rule.status !== 'BRIDGE')) continue;

    const mimeExts = rule.allowedMimeTypes.flatMap((mime) => CHAT_ATTACHMENT_MIME_EXTENSIONS[mime] ?? []);
    if (mimeExts.length === 0) continue;

    labels.push(MODALITY_DISPLAY_LABELS[key]);
    for (const ext of mimeExts) {
      if (seen.has(ext)) continue;
      seen.add(ext);
      extensions.push(ext);
    }
  }

  return {
    accept: extensions.map((ext) => `.${ext}`).join(','),
    extensions,
    modalityLabels: labels,
    enabled: extensions.length > 0,
  };
}
