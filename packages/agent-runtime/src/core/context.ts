import { createHash } from 'node:crypto';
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
  /** 层 5：本轮瞬时尾注（东八区时间、门店上下文、文档附件指针）与用户多模态输入 */
  readonly shanghaiNowIso: string;
  readonly storeRuntimeHint?: string;
  readonly documentAttachments: readonly {
    readonly fileId: string;
    readonly fileName: string;
    readonly mimeType: string;
  }[];
  readonly userText: string;
  readonly userImages: readonly { readonly imageUrl: string; readonly mimeType: string }[];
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
    input.documentAttachments.length > 0
      ? `[本轮引用文档（如需查阅内容，请按需调用 read_attachment 工具并传入对应 fileId，支持 meta/range/search 模式）] ${input.documentAttachments
          .map((d) => `${d.fileName}(fileId=${d.fileId}, type=${d.mimeType})`)
          .join('; ')}`
      : null,
  ]
    .filter(Boolean)
    .join('\n');

  const combinedUserText = layer5TailNote ? `${layer5TailNote}\n\n${input.userText}` : input.userText;

  const userParts: CoreChatContentPart[] = [
    { type: 'text', text: combinedUserText },
    ...input.userImages.map((img) => ({
      type: 'image' as const,
      imageUrl: img.imageUrl,
      mimeType: img.mimeType,
    })),
  ];

  const userMessage: CoreChatMessage = {
    role: 'user',
    content: userParts.length === 1 ? combinedUserText : userParts,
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
