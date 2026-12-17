import { createHash } from 'node:crypto';
import { inferModalityFromMime, type FileId, type ModalityKey } from '@lingshu/shared';
import type { SequencedChatMessage } from './session-format.js';
import type { CoreChatContentPart, CoreChatMessage, CoreToolDefinition } from './types.js';

export interface FiveLayerAssembleInput {
  /** 层 1：平台安全与 A2UI 输出协议底线（静态常量） */
  readonly platformBaselinePrompt: string;
  /** 层 2：员工 Preset 人设 + 工具目录 + Skill 摘要（按名称稳定排序） */
  readonly presetPrompt: string;
  readonly toolDefinitions: readonly CoreToolDefinition[];
  readonly skillCatalogSummary?: string;
  /** 层 3：租户/门店静态画像 + L3 偏好记忆快照（W2-5b 注入） */
  readonly tenantProfileSummary: string;
  readonly memorySlotSummary?: string;
  /** 插件扩展注入的静态系统提示片段（纳入层 3 之后） */
  readonly extraSystemSections?: readonly string[];
  /** 层 4：历史消息与 Compaction 滚动摘要 */
  readonly historyMessages: readonly CoreChatMessage[];
  /** 层 5：本轮瞬时尾注（东八区时间、门店上下文、动态经营脉搏、文档附件指针）与用户多模态输入 */
  readonly shanghaiNowIso: string;
  readonly storeRuntimeHint?: string;
  /** 动态尾注（如实时经营脉搏、活跃规划白板锚点），仅进入 Layer 5，不影响 stablePrefixHash */
  readonly dynamicTailHints?: readonly string[];
  readonly documentAttachments: readonly {
    readonly fileId: string;
    readonly fileName: string;
    readonly mimeType: string;
    readonly summaryPreview?: string;
    readonly charCount?: number;
  }[];
  /** 本轮内联注入的短文本/转写/识别结果块 */
  readonly inlineAttachmentBlocks?: readonly {
    readonly fileName: string;
    readonly text: string;
  }[];
  readonly userText: string;
  readonly userImages: readonly { readonly imageUrl: string; readonly mimeType: string }[];
  /** 本轮 NATIVE 直通多模态 Content Parts（image/audio/video/file） */
  readonly nativeParts?: readonly CoreChatContentPart[];
}

export interface FiveLayerAssembleResult {
  readonly messages: readonly CoreChatMessage[];
  /** 按工具名 ASCII 字典序稳定排序后的工具清单 */
  readonly sortedTools: readonly CoreToolDefinition[];
  /** 包含前 3 层文本 + sortedTools 规范化摘要的稳定前缀哈希（供 KV Cache 不变式验证） */
  readonly stablePrefixHash: string;
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Cache-Friendly 5 层上下文装配器：
 * - 前 3 层严格字节级稳定：绝不混入时间戳、traceId、runId 或随机数；
 * - toolDefinitions 强制按工具名 ASCII 字典序稳定排序并纳入 stablePrefixHash；
 * - 层 4 为历史消息，层 5 为本轮瞬时尾注（含 read_attachment 按需阅读指引）与多模态用户输入。
 */
export function assembleFiveLayerMessages(input: FiveLayerAssembleInput): FiveLayerAssembleResult {
  const sortedTools = [...input.toolDefinitions].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const canonicalToolDigest = JSON.stringify(
    sortedTools.map((t) => ({
      name: t.name,
      description: t.description.trim(),
    })),
  );

  const layer1 = input.platformBaselinePrompt.trim();
  const layer2Parts = [input.presetPrompt.trim()];
  if (input.skillCatalogSummary?.trim()) {
    layer2Parts.push(input.skillCatalogSummary.trim());
  }
  const layer2 = layer2Parts.join('\n\n');

  const layer3Parts = [input.tenantProfileSummary.trim()];
  if (input.memorySlotSummary?.trim()) {
    layer3Parts.push(input.memorySlotSummary.trim());
  }
  if (input.extraSystemSections?.length) {
    for (const sec of input.extraSystemSections) {
      if (sec.trim()) layer3Parts.push(sec.trim());
    }
  }
  const layer3 = layer3Parts.join('\n\n');

  const stableSystemContent = [layer1, layer2, layer3].filter(Boolean).join('\n\n---\n\n');

  const layer5TailNote = [
    `[当前上下文时间(Asia/Shanghai)] ${input.shanghaiNowIso}`,
    input.storeRuntimeHint ? `[当前门店] ${input.storeRuntimeHint}` : null,
    ...(input.dynamicTailHints?.filter((h) => h.trim().length > 0) ?? []),
    input.documentAttachments.length > 0
      ? `[本轮引用文档（如需查阅内容，请按需调用 read_attachment 工具并传入对应 fileId，支持 meta/range/search 模式）] ${input.documentAttachments
          .map((d) => {
            const extra = d.charCount ? `, 共${d.charCount}字` : '';
            const preview = d.summaryPreview ? `, 摘要：${d.summaryPreview.slice(0, 200)}` : '';
            return `${d.fileName}(fileId=${d.fileId}, type=${d.mimeType}${extra}${preview})`;
          })
          .join('; ')}`
      : null,
  ]
    .filter(Boolean)
    .join('\n');

  const inlineSection =
    input.inlineAttachmentBlocks && input.inlineAttachmentBlocks.length > 0
      ? input.inlineAttachmentBlocks.map((b) => `[附件内容：${b.fileName}]\n${b.text}`).join('\n\n')
      : '';

  const textSegments = [layer5TailNote, input.userText, inlineSection].filter((s) => s.length > 0);
  const combinedUserText = textSegments.join('\n\n');

  const userParts: CoreChatContentPart[] = [
    ...(combinedUserText ? [{ type: 'text' as const, text: combinedUserText }] : []),
    ...input.userImages.map((img) => ({
      type: 'image' as const,
      imageUrl: img.imageUrl,
      mimeType: img.mimeType,
    })),
    ...(input.nativeParts ?? []),
  ];

  const userMessage: CoreChatMessage = {
    role: 'user',
    content: userParts.length === 1 && userParts[0]?.type === 'text' ? combinedUserText : userParts,
  };

  return {
    messages: [
      { role: 'system', content: stableSystemContent, cacheable: true },
      ...input.historyMessages,
      userMessage,
    ],
    sortedTools,
    stablePrefixHash: sha256Hex(`${stableSystemContent}\n\n[TOOLS]\n${canonicalToolDigest}`),
  };
}

/** 格式化当前时间为东八区 ISO 字符串（仅用于第 5 层瞬时尾注） */
export function formatShanghaiNowIso(now: Date = new Date()): string {
  const cst = new Date(now.getTime() + 8 * 60 * 60_000);
  return `${cst.toISOString().slice(0, 19)}+08:00`;
}

export interface HistoryAttachmentMeta {
  readonly fileId: FileId;
  readonly fileName: string;
  readonly mimeType: string;
  readonly modality: ModalityKey | null;
}

const HISTORY_NATIVE_IMAGE_MAX_TURNS = 2;
const HISTORY_NATIVE_IMAGE_MAX_COUNT = 4;

/**
 * 多轮历史多模态分级保留（方案 C，BR-06）：
 * - NATIVE 图片：倒序滑动窗口保留最近 2 轮且累计最多 4 张原图（按需刷新签名 URL），超出折叠为文本占位；
 * - NATIVE 音频/视频：历史轮次一律折叠为轻量占位，防上下文膨胀；
 * - NATIVE 文档：历史轮次折叠为 read_attachment 指针。
 */
export async function applyMultimodalHistoryRetention(
  historyItems: readonly SequencedChatMessage[],
  options: {
    readonly nativeImageEnabled: boolean;
    readonly attachmentMetaMap: ReadonlyMap<FileId, HistoryAttachmentMeta>;
    readonly signUrlFn: (fileId: FileId) => Promise<string | null>;
  },
): Promise<CoreChatMessage[]> {
  let keptImageTurns = 0;
  let keptImageCount = 0;

  const reversedOutput = new Array<CoreChatMessage>(historyItems.length);
  for (let i = historyItems.length - 1; i >= 0; i -= 1) {
    const item = historyItems[i]!;
    if (item.message.role !== 'user' || !item.fileIds || item.fileIds.length === 0) {
      reversedOutput[i] = item.message;
      continue;
    }

    const baseText = typeof item.message.content === 'string' ? item.message.content : '';
    const extraPlaceholders: string[] = [];
    const imageParts: CoreChatContentPart[] = [];
    let turnUsedImage = false;

    for (const fid of item.fileIds) {
      const meta = options.attachmentMetaMap.get(fid);
      if (!meta) continue;
      const mod = meta.modality ?? inferModalityFromMime(meta.mimeType);
      if (mod === 'image') {
        if (
          options.nativeImageEnabled &&
          keptImageTurns < HISTORY_NATIVE_IMAGE_MAX_TURNS &&
          keptImageCount < HISTORY_NATIVE_IMAGE_MAX_COUNT
        ) {
          const url = await options.signUrlFn(fid);
          if (url) {
            imageParts.push({ type: 'image', imageUrl: url, mimeType: meta.mimeType });
            keptImageCount += 1;
            turnUsedImage = true;
            continue;
          }
        }
        extraPlaceholders.push(`[历史图片：${meta.fileName}]`);
      } else if (mod === 'audio') {
        if (!baseText.includes(`[附件内容：${meta.fileName}]`) && !baseText.includes(`fileId=${fid}`)) {
          extraPlaceholders.push(`[历史音频：${meta.fileName}]`);
        }
      } else if (mod === 'video') {
        extraPlaceholders.push(`[历史视频：${meta.fileName}]`);
      } else if (mod === 'document') {
        if (!baseText.includes(`[附件内容：${meta.fileName}]`) && !baseText.includes(`fileId=${fid}`)) {
          extraPlaceholders.push(
            `[历史文档：${meta.fileName}(fileId=${fid})，如需查阅请调用 read_attachment 工具]`,
          );
        }
      }
    }
    if (turnUsedImage) {
      keptImageTurns += 1;
    }

    const combinedText = [baseText, ...extraPlaceholders].filter(Boolean).join('\n');
    if (imageParts.length > 0) {
      reversedOutput[i] = {
        role: 'user',
        content: [
          ...(combinedText ? [{ type: 'text' as const, text: combinedText }] : []),
          ...imageParts,
        ],
      };
    } else {
      reversedOutput[i] = { role: 'user', content: combinedText };
    }
  }

  return reversedOutput;
}
