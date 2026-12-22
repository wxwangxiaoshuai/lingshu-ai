import type { Redis } from 'ioredis';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  fileParseCacheRepository,
  withTenantTransaction,
  type FileParseSource,
  type LingShuDb,
} from '@lingshu/db';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import {
  AppError,
  MODALITY_DISPLAY_LABELS,
  RedisKeys,
  inferModalityFromMime,
  normalizeMimeType,
  type AgentRunId,
  type AgentThreadId,
  type AgentTraceLink,
  type AgentTurnId,
  type EffectiveCapabilities,
  type FileId,
  type Logger,
  type MaterializeProgressItem,
  type ModalityKey,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import type { CoreChatContentPart, StreamSinkPort } from '../core/types.js';
import { probeMediaDurationSeconds } from './media-duration-probe.js';
import { decodeAttachmentBuffer } from './read-attachment.tool.js';

export const INLINE_TEXT_CHAR_LIMIT = 8_000;
export const SUMMARY_PREVIEW_CHAR_LIMIT = 600;
export const MAX_CACHED_TEXT_BYTES = 2 * 1024 * 1024;
export const REDIS_PARSE_CACHE_MAX_BYTES = 64 * 1024;
export const REDIS_PARSE_CACHE_TTL_SECONDS = 86_400;
export const MATERIALIZE_CONCURRENCY = 3;
const PDF_TEXT_MIN_CHARS = 80;
const PDF_TEXT_MIN_CHARS_PER_PAGE = 20;
const LOCAL_EXTRACT_VERSION = 'local_v1';
const ASYNC_ASR_POLL_INTERVAL_MS = 2_000;
const ASYNC_ASR_MAX_WAIT_MS = 180_000;

export interface MaterializedAttachmentRecord {
  readonly fileId: FileId;
  readonly fileName: string;
  readonly modality: ModalityKey;
  readonly mode: 'INLINE' | 'POINTER' | 'NATIVE';
  readonly inlineText?: string;
  readonly summaryPreview?: string;
  readonly charCount?: number;
}

export interface MaterializedAttachmentsResult {
  readonly inlineBlocks: readonly { readonly fileId: FileId; readonly fileName: string; readonly text: string }[];
  readonly pointerAttachments: readonly {
    readonly fileId: FileId;
    readonly fileName: string;
    readonly mimeType: string;
    readonly summaryPreview?: string;
    readonly charCount?: number;
  }[];
  readonly nativeParts: readonly CoreChatContentPart[];
  readonly materializedRecords: readonly MaterializedAttachmentRecord[];
}

export interface InputMaterializeParams {
  readonly ctx: TenantContext;
  readonly fileIds: readonly FileId[];
  readonly capabilities: EffectiveCapabilities;
  readonly sessionId: SessionId;
  readonly threadId?: AgentThreadId;
  readonly turnId?: AgentTurnId;
  readonly runId: AgentRunId;
  readonly agentCode: string;
  readonly sink: StreamSinkPort;
  readonly signal: AbortSignal;
  readonly onAttachmentBilling?: (points: number) => void;
}

export interface InputMaterializerPort {
  materialize(params: InputMaterializeParams): Promise<MaterializedAttachmentsResult>;
}

/** 动态计算历史消息 Compaction 触发阈值（BR-09） */
export function computeDynamicCompactionBudget(effectiveContextWindowTokens: number): number {
  const raw = Math.floor(effectiveContextWindowTokens * 0.65);
  return Math.min(160_000, Math.max(16_000, raw));
}

/** 扫描版 PDF 判定：有效非空白字符不足则走 doc.ocr 桥接（BR-05） */
export function isScannedPdf(extractedText: string, pageCount: number): boolean {
  const nonWsChars = extractedText.replace(/\s+/g, '').length;
  const safePages = Math.max(1, pageCount);
  return nonWsChars < PDF_TEXT_MIN_CHARS || nonWsChars / safePages < PDF_TEXT_MIN_CHARS_PER_PAGE;
}

/** 有界并发执行多附件物化，任一失败或外部取消立即中止同批未完成任务（BR-07） */
export async function runBoundedMaterialization<T, R>(
  items: readonly T[],
  concurrency: number,
  parentSignal: AbortSignal,
  worker: (item: T, index: number, batchSignal: AbortSignal) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const batchAbort = new AbortController();
  const onParentAbort = () => batchAbort.abort(parentSignal.reason);
  if (parentSignal.aborted) batchAbort.abort(parentSignal.reason);
  else parentSignal.addEventListener('abort', onParentAbort, { once: true });

  const results = new Array<R>(items.length);
  let cursor = 0;

  async function consume(): Promise<void> {
    while (cursor < items.length) {
      if (batchAbort.signal.aborted) return;
      const idx = cursor++;
      try {
        results[idx] = await worker(items[idx]!, idx, batchAbort.signal);
      } catch (err) {
        batchAbort.abort(err);
        throw err;
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => consume()));
    return results;
  } finally {
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

function truncateForCache(text: string): { readonly storedText: string; readonly charCount: number } {
  const charCount = text.length;
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= MAX_CACHED_TEXT_BYTES) {
    return { storedText: text, charCount };
  }
  // 按 UTF-8 安全截断至 2MB
  const sliced = buf.subarray(0, MAX_CACHED_TEXT_BYTES).toString('utf8');
  return { storedText: sliced, charCount };
}

function inferAudioFormat(mimeType: string, fileName: string): 'wav' | 'mp3' | 'm4a' | 'ogg' | 'webm' {
  const mime = normalizeMimeType(mimeType);
  if (mime === 'audio/wav' || mime === 'audio/x-wav') return 'wav';
  if (mime === 'audio/mp4' || mime === 'audio/x-m4a') return 'm4a';
  if (mime === 'audio/ogg') return 'ogg';
  if (mime === 'audio/webm') return 'webm';
  if (fileName.toLowerCase().endsWith('.wav')) return 'wav';
  if (fileName.toLowerCase().endsWith('.m4a')) return 'm4a';
  if (fileName.toLowerCase().endsWith('.ogg')) return 'ogg';
  if (fileName.toLowerCase().endsWith('.webm')) return 'webm';
  return 'mp3';
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function buildProgressSummary(details: readonly MaterializeProgressItem[], finalStatus?: 'done' | 'failed'): string {
  if (details.length === 1) {
    const item = details[0]!;
    if (item.status === 'failed') return item.errorMessage ?? `处理 ${item.fileName} 失败`;
    if (item.status === 'done') return item.summary ?? `已处理 ${item.fileName}`;
    return item.summary ?? `正在处理 ${item.fileName}`;
  }
  const doneCount = details.filter((d) => d.status === 'done').length;
  const failedItem = details.find((d) => d.status === 'failed');
  if (finalStatus === 'failed' || failedItem) {
    return failedItem?.errorMessage ?? `附件处理失败（已完成 ${doneCount}/${details.length}）`;
  }
  if (finalStatus === 'done' || doneCount === details.length) {
    return `已完成 ${details.length} 个附件处理`;
  }
  return `正在处理 ${details.length} 个附件（${doneCount}/${details.length}）`;
}

interface CachedParsePayload {
  readonly parsedText: string;
  readonly charCount: number;
  readonly summaryPreview: string;
  readonly durationMs?: number | null;
  readonly pageCount?: number | null;
}

interface SingleFileOutcome {
  readonly inlineBlock?: { readonly fileId: FileId; readonly fileName: string; readonly text: string };
  readonly pointerAttachment?: {
    readonly fileId: FileId;
    readonly fileName: string;
    readonly mimeType: string;
    readonly summaryPreview?: string;
    readonly charCount?: number;
  };
  readonly nativePart?: CoreChatContentPart;
  readonly record: MaterializedAttachmentRecord;
}

/** 创建全模态输入物化管线（本地零成本提取 + NATIVE 直通 + BRIDGE 桥接 + PG/Redis 缓存 + SSE 聚合进度） */
export function createInputMaterializer(deps: {
  readonly db: LingShuDb;
  readonly redis?: Redis;
  readonly fileQueryPort: FileQueryPort;
  readonly modelRuntime: ModelRuntimeClient;
  readonly fileParseCacheRepo?: typeof fileParseCacheRepository;
  readonly logger: Logger;
}): InputMaterializerPort {
  const cacheRepo = deps.fileParseCacheRepo ?? fileParseCacheRepository;

  async function readParseCache(
    ctx: TenantContext,
    fileId: FileId,
    version: string,
  ): Promise<CachedParsePayload | null> {
    if (deps.redis) {
      try {
        const raw = await deps.redis.get(RedisKeys.agentFileParseCache(ctx.tenantId, fileId, version));
        if (raw) {
          return JSON.parse(raw) as CachedParsePayload;
        }
      } catch (err) {
        deps.logger.warn({ err, traceId: ctx.traceId, fileId }, '读取解析热缓存 Redis 异常，回落 PG');
      }
    }
    const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      cacheRepo.findByFileAndVersion(tx, ctx.tenantId, fileId, version),
    );
    if (!row) return null;
    const payload: CachedParsePayload = {
      parsedText: row.parsedText,
      charCount: row.charCount,
      summaryPreview: row.summaryPreview,
      durationMs: row.durationMs,
      pageCount: row.pageCount,
    };
    if (deps.redis && Buffer.byteLength(row.parsedText, 'utf8') <= REDIS_PARSE_CACHE_MAX_BYTES) {
      await deps.redis
        .set(
          RedisKeys.agentFileParseCache(ctx.tenantId, fileId, version),
          JSON.stringify(payload),
          'EX',
          REDIS_PARSE_CACHE_TTL_SECONDS,
        )
        .catch(() => undefined);
    }
    return payload;
  }

  async function writeParseCache(
    ctx: TenantContext,
    input: {
      readonly fileId: FileId;
      readonly modality: 'image' | 'audio' | 'document';
      readonly bridgeStrategyVersion: string;
      readonly parseSource: FileParseSource;
      readonly text: string;
      readonly durationMs?: number | null;
      readonly pageCount?: number | null;
    },
  ): Promise<CachedParsePayload> {
    const { storedText, charCount } = truncateForCache(input.text);
    const summaryPreview = storedText.slice(0, SUMMARY_PREVIEW_CHAR_LIMIT);
    await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      cacheRepo.upsertCache(tx, ctx.tenantId, {
        fileId: input.fileId,
        modality: input.modality,
        bridgeStrategyVersion: input.bridgeStrategyVersion,
        parseSource: input.parseSource,
        parsedText: storedText,
        charCount,
        durationMs: input.durationMs ?? null,
        pageCount: input.pageCount ?? null,
        summaryPreview,
      }),
    );
    const payload: CachedParsePayload = {
      parsedText: storedText,
      charCount,
      summaryPreview,
      durationMs: input.durationMs ?? null,
      pageCount: input.pageCount ?? null,
    };
    if (deps.redis && Buffer.byteLength(storedText, 'utf8') <= REDIS_PARSE_CACHE_MAX_BYTES) {
      await deps.redis
        .set(
          RedisKeys.agentFileParseCache(ctx.tenantId, input.fileId, input.bridgeStrategyVersion),
          JSON.stringify(payload),
          'EX',
          REDIS_PARSE_CACHE_TTL_SECONDS,
        )
        .catch(() => undefined);
    }
    return payload;
  }

  function buildTextOrPointerOutcome(
    fileId: FileId,
    fileName: string,
    mimeType: string,
    modality: ModalityKey,
    text: string,
    charCount: number,
    summaryPreview: string,
  ): SingleFileOutcome {
    if (text.length <= INLINE_TEXT_CHAR_LIMIT) {
      return {
        inlineBlock: { fileId, fileName, text },
        record: {
          fileId,
          fileName,
          modality,
          mode: 'INLINE',
          inlineText: text,
          charCount,
        },
      };
    }
    return {
      pointerAttachment: { fileId, fileName, mimeType, summaryPreview, charCount },
      record: {
        fileId,
        fileName,
        modality,
        mode: 'POINTER',
        summaryPreview,
        charCount,
      },
    };
  }

  const CHAT_ATTACHMENT_SCENES = [{ bizDomain: 'agent', bizScene: 'chat_attachment' }] as const;

  return {
    async materialize(params) {
      if (params.fileIds.length === 0) {
        return { inlineBlocks: [], pointerAttachments: [], nativeParts: [], materializedRecords: [] };
      }

      const files = deps.fileQueryPort.getConfirmedFilesBatch
        ? await (async () => {
            const batch = await deps.fileQueryPort.getConfirmedFilesBatch!(
              params.ctx.tenantId,
              params.fileIds,
              params.ctx,
              CHAT_ATTACHMENT_SCENES,
            );
            const byId = new Map(batch.map((f) => [f.fileId, f]));
            return params.fileIds.map((fid) => {
              const found = byId.get(fid);
              if (!found) {
                throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '引用的文件不存在' });
              }
              return found;
            });
          })()
        : await Promise.all(
            params.fileIds.map((fid) =>
              deps.fileQueryPort.getConfirmedFile(params.ctx.tenantId, fid, {
                actor: params.ctx,
                allowedScenes: CHAT_ATTACHMENT_SCENES,
              }),
            ),
          );

      const agentTrace: AgentTraceLink | undefined =
        params.threadId && params.turnId
          ? {
              sessionId: params.sessionId,
              threadId: params.threadId,
              turnId: params.turnId,
              runId: params.runId,
              stepSeq: 0,
              agentCode: params.agentCode,
            }
          : undefined;

      const progressItems: MaterializeProgressItem[] = files.map((f) => ({
        fileId: f.fileId,
        fileName: f.originalFileName,
        modality: inferModalityFromMime(f.mimeType) ?? 'document',
        status: 'running',
        summary: `正在处理 ${f.originalFileName}`,
      }));

      const emitProgress = async (status: 'running' | 'done' | 'failed') => {
        await params.sink.emitStepUpdate({
          step: 'input_materialize',
          status,
          summary: buildProgressSummary(progressItems, status === 'running' ? undefined : status),
          details: [...progressItems],
        });
      };

      const updateItem = async (idx: number, patch: Partial<MaterializeProgressItem>) => {
        progressItems[idx] = { ...progressItems[idx]!, ...patch };
        await emitProgress('running');
      };

      await emitProgress('running');

      try {
        const outcomes = await runBoundedMaterialization(
          files,
          MATERIALIZE_CONCURRENCY,
          params.signal,
          async (file, idx, batchSignal): Promise<SingleFileOutcome> => {
            if (batchSignal.aborted) {
              throw AppError.of({
                code: 'MODEL_ABORTED',
                httpStatus: 499,
                message: '已取消附件处理',
              });
            }

            const modality = inferModalityFromMime(file.mimeType);
            if (!modality) {
              throw AppError.of({
                code: 'MODEL_CAPABILITY_MISMATCH',
                httpStatus: 400,
                message: `暂不支持文件「${file.originalFileName}」的格式`,
              });
            }
            const rule = params.capabilities.modalities[modality];
            const label = MODALITY_DISPLAY_LABELS[modality];
            if (rule.status === 'OFF' || rule.status === 'DEGRADED') {
              throw AppError.of({
                code: 'MODEL_CAPABILITY_MISMATCH',
                httpStatus: 400,
                message:
                  rule.status === 'DEGRADED'
                    ? (rule.degradedReason ?? `${label}识别暂时繁忙，请稍后再试`)
                    : `当前数字员工暂不支持上传${label}文件`,
              });
            }

            try {
              // 1. 文档模态：NATIVE 直通，否则优先零成本本地提取，扫描版 PDF 再走 OCR 桥接
              if (modality === 'document') {
                if (rule.status === 'NATIVE') {
                  const signed = await deps.fileQueryPort.getSignedReadUrl(params.ctx.tenantId, file.fileId, 300, params.ctx, CHAT_ATTACHMENT_SCENES);
                  await updateItem(idx, { status: 'done', summary: `已直传文档 ${file.originalFileName}` });
                  return {
                    nativePart: {
                      type: 'file',
                      fileUrl: signed.url,
                      mimeType: normalizeMimeType(file.mimeType),
                      fileName: file.originalFileName,
                    },
                    record: { fileId: file.fileId, fileName: file.originalFileName, modality, mode: 'NATIVE' },
                  };
                }

                const { buffer } = await deps.fileQueryPort.getObjectBuffer(params.ctx.tenantId, file.fileId, params.ctx, CHAT_ATTACHMENT_SCENES);
                const parsed = await decodeAttachmentBuffer(buffer, file.mimeType, file.originalFileName);
                const isPdf = normalizeMimeType(file.mimeType) === 'application/pdf';

                if (isPdf && isScannedPdf(parsed.text, parsed.pageCount ?? 1) && rule.bridgeProfileKey) {
                  const ver = rule.bridgeStrategyVersion ?? 'ocr_v1';
                  const cached = await readParseCache(params.ctx, file.fileId, ver);
                  if (cached) {
                    await updateItem(idx, {
                      status: 'done',
                      cacheHit: true,
                      summary: `已完成 · 已复用历史识别结果（${cached.charCount} 字）`,
                    });
                    return buildTextOrPointerOutcome(
                      file.fileId,
                      file.originalFileName,
                      file.mimeType,
                      modality,
                      cached.parsedText,
                      cached.charCount,
                      cached.summaryPreview,
                    );
                  }

                  await updateItem(idx, { summary: `正在识别扫描文档 ${file.originalFileName}...` });
                  const ocrRes = await deps.modelRuntime.ocr.parse(params.ctx, {
                    target: { mode: 'profile', profileKey: rule.bridgeProfileKey },
                    idempotencyKey: `mat:ocr:${params.runId}:${file.fileId}`,
                    source: {
                      cosFileId: file.fileId,
                      mimeType: normalizeMimeType(file.mimeType),
                      fileName: file.originalFileName,
                    },
                    outputFormat: 'markdown',
                    estimatedPages: parsed.pageCount,
                    agentTrace,
                    signal: batchSignal,
                  });
                  if (ocrRes.billingSummary.points > 0) {
                    params.onAttachmentBilling?.(ocrRes.billingSummary.points);
                  }
                  const saved = await writeParseCache(params.ctx, {
                    fileId: file.fileId,
                    modality: 'document',
                    bridgeStrategyVersion: ver,
                    parseSource: 'bridge_ocr',
                    text: ocrRes.markdown,
                    pageCount: ocrRes.pageCount,
                  });
                  await updateItem(idx, {
                    status: 'done',
                    summary: `已识别扫描文档 ${file.originalFileName}（${saved.charCount} 字）`,
                  });
                  return buildTextOrPointerOutcome(
                    file.fileId,
                    file.originalFileName,
                    file.mimeType,
                    modality,
                    saved.parsedText,
                    saved.charCount,
                    saved.summaryPreview,
                  );
                }

                // 零成本本地提取（纯文本 / docx / xlsx / 文字版 PDF）
                const charCount = parsed.text.length;
                if (charCount > INLINE_TEXT_CHAR_LIMIT) {
                  const saved = await writeParseCache(params.ctx, {
                    fileId: file.fileId,
                    modality: 'document',
                    bridgeStrategyVersion: LOCAL_EXTRACT_VERSION,
                    parseSource: 'local_extract',
                    text: parsed.text,
                    pageCount: parsed.pageCount ?? null,
                  });
                  await updateItem(idx, {
                    status: 'done',
                    summary: `已提取文档 ${file.originalFileName}（${saved.charCount} 字，按需翻页读取）`,
                  });
                  return buildTextOrPointerOutcome(
                    file.fileId,
                    file.originalFileName,
                    file.mimeType,
                    modality,
                    saved.parsedText,
                    saved.charCount,
                    saved.summaryPreview,
                  );
                }

                await updateItem(idx, {
                  status: 'done',
                  summary: `已提取文档 ${file.originalFileName}（${charCount} 字）`,
                });
                return buildTextOrPointerOutcome(
                  file.fileId,
                  file.originalFileName,
                  file.mimeType,
                  modality,
                  parsed.text,
                  charCount,
                  parsed.text.slice(0, SUMMARY_PREVIEW_CHAR_LIMIT),
                );
              }

              // 2. 图片模态：NATIVE 签发短时 URL 直通；BRIDGE 优先查缓存，未命中走 OCR 或 Vision 桥接
              if (modality === 'image') {
                if (rule.status === 'NATIVE') {
                  const signed = await deps.fileQueryPort.getSignedReadUrl(params.ctx.tenantId, file.fileId, 300, params.ctx, CHAT_ATTACHMENT_SCENES);
                  await updateItem(idx, { status: 'done', summary: `已加载图片 ${file.originalFileName}` });
                  return {
                    nativePart: {
                      type: 'image',
                      imageUrl: signed.url,
                      mimeType: normalizeMimeType(file.mimeType),
                    },
                    record: { fileId: file.fileId, fileName: file.originalFileName, modality, mode: 'NATIVE' },
                  };
                }

                const ver = rule.bridgeStrategyVersion ?? 'img_bridge_v1';
                const cached = await readParseCache(params.ctx, file.fileId, ver);
                if (cached) {
                  await updateItem(idx, {
                    status: 'done',
                    cacheHit: true,
                    summary: `已完成 · 已复用历史识别结果（${cached.charCount} 字）`,
                  });
                  return buildTextOrPointerOutcome(
                    file.fileId,
                    file.originalFileName,
                    file.mimeType,
                    modality,
                    cached.parsedText,
                    cached.charCount,
                    cached.summaryPreview,
                  );
                }

                await updateItem(idx, { summary: `正在识别图片 ${file.originalFileName}...` });
                let extractedText = '';
                let parseSource: FileParseSource = 'bridge_ocr';
                try {
                  const ocrRes = await deps.modelRuntime.ocr.parse(params.ctx, {
                    target: { mode: 'profile', profileKey: rule.bridgeProfileKey! },
                    idempotencyKey: `mat:img_ocr:${params.runId}:${file.fileId}`,
                    source: {
                      cosFileId: file.fileId,
                      mimeType: normalizeMimeType(file.mimeType),
                      fileName: file.originalFileName,
                    },
                    outputFormat: 'markdown',
                    agentTrace,
                    signal: batchSignal,
                  });
                  extractedText = ocrRes.markdown;
                  if (ocrRes.billingSummary.points > 0) {
                    params.onAttachmentBilling?.(ocrRes.billingSummary.points);
                  }
                } catch (err) {
                  // 若桥接策略绑定的是 Vision 对话模型而非 OCR 模型，自动回落至 chat.invoke(vision)
                  if (
                    err instanceof AppError &&
                    (err.code === 'MODEL_CAPABILITY_MISMATCH' || err.code === 'MODEL_NOT_FOUND')
                  ) {
                    parseSource = 'bridge_vision';
                    const signed = await deps.fileQueryPort.getSignedReadUrl(params.ctx.tenantId, file.fileId, 300, params.ctx, CHAT_ATTACHMENT_SCENES);
                    const visionRes = await deps.modelRuntime.chat.invoke(params.ctx, {
                      target: { mode: 'profile', profileKey: rule.bridgeProfileKey! },
                      idempotencyKey: `mat:img_vis:${params.runId}:${file.fileId}`,
                      messages: [
                        {
                          role: 'user',
                          content: [
                            { type: 'text', text: '请客观、详尽地提取并描述这张图片中的全部文字、数据、关键元素与语义内容。' },
                            { type: 'image', imageUrl: signed.url, mimeType: normalizeMimeType(file.mimeType) },
                          ],
                        },
                      ],
                      enableThinking: false,
                      agentTrace,
                      signal: batchSignal,
                    });
                    extractedText = visionRes.text;
                    if (visionRes.meta.chargedPoints > 0) {
                      params.onAttachmentBilling?.(visionRes.meta.chargedPoints);
                    }
                  } else {
                    throw err;
                  }
                }

                const saved = await writeParseCache(params.ctx, {
                  fileId: file.fileId,
                  modality: 'image',
                  bridgeStrategyVersion: ver,
                  parseSource,
                  text: extractedText,
                });
                await updateItem(idx, {
                  status: 'done',
                  summary: `已识别图片 ${file.originalFileName}（${saved.charCount} 字）`,
                });
                return buildTextOrPointerOutcome(
                  file.fileId,
                  file.originalFileName,
                  file.mimeType,
                  modality,
                  saved.parsedText,
                  saved.charCount,
                  saved.summaryPreview,
                );
              }

              // 3. 音频模态：容器头真实时长兜底 + NATIVE Base64 直通或 BRIDGE 同步/异步 ASR
              if (modality === 'audio') {
                const maxDurSec = rule.maxDurationSeconds ?? 300;
                if (rule.status === 'BRIDGE' && rule.bridgeStrategyVersion) {
                  const cached = await readParseCache(params.ctx, file.fileId, rule.bridgeStrategyVersion);
                  if (cached) {
                    await updateItem(idx, {
                      status: 'done',
                      cacheHit: true,
                      summary: `已完成 · 已复用历史识别结果（${cached.charCount} 字）`,
                    });
                    return buildTextOrPointerOutcome(
                      file.fileId,
                      file.originalFileName,
                      file.mimeType,
                      modality,
                      cached.parsedText,
                      cached.charCount,
                      cached.summaryPreview,
                    );
                  }
                }

                const { buffer } = await deps.fileQueryPort.getObjectBuffer(params.ctx.tenantId, file.fileId, params.ctx, CHAT_ATTACHMENT_SCENES);
                const probedSec = probeMediaDurationSeconds(buffer, file.mimeType);
                if (probedSec !== null && probedSec > maxDurSec) {
                  throw AppError.of({
                    code: 'MEDIA_DURATION_EXCEEDED',
                    httpStatus: 400,
                    message: `音频「${file.originalFileName}」实际时长超过 ${Math.ceil(maxDurSec / 60)} 分钟上限`,
                  });
                }

                if (rule.status === 'NATIVE') {
                  await updateItem(idx, { status: 'done', summary: `已加载音频 ${file.originalFileName}` });
                  return {
                    nativePart: {
                      type: 'audio',
                      data: buffer.toString('base64'),
                      format: inferAudioFormat(file.mimeType, file.originalFileName),
                    },
                    record: { fileId: file.fileId, fileName: file.originalFileName, modality, mode: 'NATIVE' },
                  };
                }

                const ver = rule.bridgeStrategyVersion ?? 'asr_v1';
                await updateItem(idx, { summary: `正在转写语音 ${file.originalFileName}...` });

                let transcriptText = '';
                let durationMs: number | null = probedSec !== null ? Math.round(probedSec * 1000) : null;

                if (probedSec !== null && probedSec > 60) {
                  // 长音频（60s < dur <= 300s）：走异步 ASR 并响应 AbortSignal 及时取消止损
                  const handle = await deps.modelRuntime.speech.submitTranscribeJob(params.ctx, {
                    target: { mode: 'profile', profileKey: rule.bridgeProfileKey! },
                    idempotencyKey: `mat:asr_async:${params.runId}:${file.fileId}`,
                    source: {
                      cosFileId: file.fileId,
                      mimeType: normalizeMimeType(file.mimeType),
                      fileName: file.originalFileName,
                    },
                    estimatedDurationSeconds: Math.ceil(probedSec),
                    agentTrace,
                  });

                  const deadline = Date.now() + ASYNC_ASR_MAX_WAIT_MS;
                  while (true) {
                    if (batchSignal.aborted) {
                      await deps.modelRuntime.media.cancelJob(params.ctx, handle.jobId).catch(() => undefined);
                      throw AppError.of({ code: 'MODEL_ABORTED', httpStatus: 499, message: '已取消语音转写' });
                    }
                    const snap = await deps.modelRuntime.media.getJob(params.ctx, handle.jobId);
                    if (snap.status === 'SUCCEEDED') {
                      const resJson = (snap.result ?? {}) as Record<string, unknown>;
                      transcriptText = typeof resJson['text'] === 'string' ? resJson['text'] : '';
                      if (typeof resJson['durationMs'] === 'number') {
                        durationMs = resJson['durationMs'];
                      }
                      const billingJson = (snap.billingSummary ?? {}) as Record<string, unknown>;
                      const chargedPts = typeof billingJson['chargedPoints'] === 'number' ? billingJson['chargedPoints'] : 0;
                      if (chargedPts > 0) params.onAttachmentBilling?.(chargedPts);
                      // BR-08 第三层兜底：以异步 ASR 返回的真实时长校验上限，防 VBR 估算偏小漏放
                      if (durationMs !== null && durationMs / 1000 > maxDurSec) {
                        throw AppError.of({
                          code: 'MEDIA_DURATION_EXCEEDED',
                          httpStatus: 400,
                          message: `音频「${file.originalFileName}」实际时长超过 ${Math.ceil(maxDurSec / 60)} 分钟上限`,
                        });
                      }
                      break;
                    }
                    if (snap.status === 'FAILED' || snap.status === 'CANCELLED') {
                      throw AppError.of({
                        code: 'ATTACHMENT_MATERIALIZE_FAILED',
                        httpStatus: 502,
                        message: snap.errorMessage || `语音「${file.originalFileName}」转写失败，请重试`,
                      });
                    }
                    if (Date.now() > deadline) {
                      await deps.modelRuntime.media.cancelJob(params.ctx, handle.jobId).catch(() => undefined);
                      throw AppError.of({
                        code: 'ATTACHMENT_MATERIALIZE_FAILED',
                        httpStatus: 504,
                        message: `语音「${file.originalFileName}」转写超时，请稍后重试`,
                      });
                    }
                    // 休眠期间若被取消，吞掉 sleep 异常回到循环头部统一执行 cancelJob + MODEL_ABORTED
                    await sleepWithSignal(ASYNC_ASR_POLL_INTERVAL_MS, batchSignal).catch(() => undefined);
                  }
                } else {
                  const asrRes = await deps.modelRuntime.speech.transcribe(params.ctx, {
                    target: { mode: 'profile', profileKey: rule.bridgeProfileKey! },
                    idempotencyKey: `mat:asr:${params.runId}:${file.fileId}`,
                    source: {
                      buffer,
                      mimeType: normalizeMimeType(file.mimeType),
                      fileName: file.originalFileName,
                    },
                    estimatedDurationSeconds: probedSec !== null ? Math.ceil(probedSec) : undefined,
                    agentTrace,
                    signal: batchSignal,
                  });
                  if (asrRes.billingSummary.points > 0) {
                    params.onAttachmentBilling?.(asrRes.billingSummary.points);
                  }
                  durationMs = asrRes.durationMs;
                  if (asrRes.durationMs / 1000 > maxDurSec) {
                    throw AppError.of({
                      code: 'MEDIA_DURATION_EXCEEDED',
                      httpStatus: 400,
                      message: `音频「${file.originalFileName}」实际时长超过 ${Math.ceil(maxDurSec / 60)} 分钟上限`,
                    });
                  }
                  transcriptText = asrRes.text;
                }

                const saved = await writeParseCache(params.ctx, {
                  fileId: file.fileId,
                  modality: 'audio',
                  bridgeStrategyVersion: ver,
                  parseSource: 'bridge_asr',
                  text: transcriptText,
                  durationMs,
                });
                await updateItem(idx, {
                  status: 'done',
                  summary: `已转写语音 ${file.originalFileName}（${saved.charCount} 字）`,
                });
                return buildTextOrPointerOutcome(
                  file.fileId,
                  file.originalFileName,
                  file.mimeType,
                  modality,
                  saved.parsedText,
                  saved.charCount,
                  saved.summaryPreview,
                );
              }

              // 4. 视频模态：仅支持 NATIVE 直通（BR-08：签发 URL 前探测容器头真实时长）
              if (rule.status === 'NATIVE') {
                const maxVideoDurSec = rule.maxDurationSeconds ?? 120;
                const { buffer } = await deps.fileQueryPort.getObjectBuffer(params.ctx.tenantId, file.fileId, params.ctx, CHAT_ATTACHMENT_SCENES);
                const probedSec = probeMediaDurationSeconds(buffer, file.mimeType);
                if (probedSec !== null && probedSec > maxVideoDurSec) {
                  throw AppError.of({
                    code: 'MEDIA_DURATION_EXCEEDED',
                    httpStatus: 400,
                    message: `视频「${file.originalFileName}」实际时长超过 ${Math.ceil(maxVideoDurSec / 60)} 分钟上限`,
                  });
                }
                const signed = await deps.fileQueryPort.getSignedReadUrl(params.ctx.tenantId, file.fileId, 300, params.ctx, CHAT_ATTACHMENT_SCENES);
                await updateItem(idx, { status: 'done', summary: `已加载视频 ${file.originalFileName}` });
                return {
                  nativePart: {
                    type: 'video',
                    videoUrl: signed.url,
                    mimeType: normalizeMimeType(file.mimeType),
                  },
                  record: { fileId: file.fileId, fileName: file.originalFileName, modality, mode: 'NATIVE' },
                };
              }

              throw AppError.of({
                code: 'MODEL_CAPABILITY_MISMATCH',
                httpStatus: 400,
                message: '当前数字员工不支持视频模态',
              });
            } catch (err) {
              const message =
                err instanceof AppError
                  ? err.message
                  : `附件「${file.originalFileName}」处理失败，请重试`;
              progressItems[idx] = { ...progressItems[idx]!, status: 'failed', errorMessage: message };
              throw err instanceof AppError
                ? err
                : AppError.of({
                    code: 'ATTACHMENT_MATERIALIZE_FAILED',
                    httpStatus: 502,
                    message,
                    detail: err,
                  });
            }
          },
        );

        await emitProgress('done');

        return {
          inlineBlocks: outcomes
            .map((o) => o.inlineBlock)
            .filter((x): x is NonNullable<typeof x> => Boolean(x)),
          pointerAttachments: outcomes
            .map((o) => o.pointerAttachment)
            .filter((x): x is NonNullable<typeof x> => Boolean(x)),
          nativeParts: outcomes
            .map((o) => o.nativePart)
            .filter((x): x is NonNullable<typeof x> => Boolean(x)),
          materializedRecords: outcomes.map((o) => o.record),
        };
      } catch (err) {
        await emitProgress('failed');
        throw err;
      }
    },
  };
}
