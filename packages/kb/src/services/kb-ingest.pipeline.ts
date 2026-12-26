import type { Redis } from 'ioredis';
import {
  AppError,
  IdFactory,
  KB_CONSTANTS,
  PLATFORM_TENANT_ID,
  SYSTEM_PAYMENT_ACTOR_ID,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type FileId,
  type HoldId,
  type KbChildChunkId,
  type KbDocumentId,
  type KbIngestJobPayload,
  type KbParentChunkId,
  type Logger,
  type TenantContext,
} from '@lingshu/shared';
import { creditRepository, kbDocumentRepository, kbReplayRepository, kbRepository, withPlatformAdminTransaction, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import { createRedisLock, type DistributedLockPort, type LockHandle } from '@lingshu/redis';
import type { JobEnvelope } from '@lingshu/shared';
import { missingReplayInput, replayConflictsWithPayload } from './kb-replay-payload.js';
import { resolveKbIngestHold } from './kb-ingest-hold.js';
import type { FileQueryPort, FileService } from '@lingshu/core-domains/file';
import type { AggregatedSubCallBreakdownItem, MeteringService } from '@lingshu/core-domains/catalog-pricing';
import type { ModelRuntimeClient, ModerationItem, SubCallBillingContext } from '@lingshu/model-runtime';
import type { TokenizerPort } from '../tokenizer/jieba.tokenizer.js';
import { chunkParsedBlocks, type ParentChildDraft, type ParsedBlock } from '../ingest/chunker.js';
import {
  parseCsvBuffer,
  parseDocxBuffer,
  parseMarkdownToBlocks,
  parseXlsxBuffer,
} from '../ingest/document-parser.js';
import { bridgeExtractedImages, fetchExtractedImageFromUrl, type RawExtractedImage } from '../ingest/image-bridge.js';
import {
  classifyPdfPage,
  coalescePageRanges,
  extractPdfPageRangeBuffer,
  getPdfPageCount,
  probePdfPages,
} from '../ingest/pdf-router.js';
import {
  assertKbIngestLease,
  acquireKbIngestSlot,
  KB_INGEST_MAX_DURATION_MS,
  KbIngestConcurrencyLimitedError,
} from './kb-ingest-concurrency.js';

const KB_MODERATION_TEXT_WINDOW = 2000;
const KB_MODERATION_429_WAIT_CAP_MS = 65_000;

/** 按 Unicode 字符数切分 2000 字审核窗口，与护栏 [...content].length 计数严格一致 */
export function splitModerationTextWindows(text: string, size = KB_MODERATION_TEXT_WINDOW): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const chars = [...trimmed];
  const windows: string[] = [];
  for (let i = 0; i < chars.length; i += size) {
    windows.push(chars.slice(i, i + size).join(''));
  }
  return windows;
}

export interface KbIngestPipelineDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly modelRuntime: ModelRuntimeClient;
  readonly meteringService: MeteringService;
  readonly fileService: FileService;
  readonly fileQueryPort: FileQueryPort;
  readonly tokenizer: TokenizerPort;
  readonly logger: Logger;
  readonly redisLock?: DistributedLockPort;
  /** 可选自定义文件字节下载器（测试或内网场景注入；默认经 fileQueryPort 签发 URL 拉取） */
  readonly downloadFileBuffer?: (
    ctx: TenantContext,
    fileId: FileId,
  ) => Promise<{ readonly buffer: Buffer; readonly mimeType: string; readonly fileName: string }>;
  /**
   * 任务进程访问控制面的内部源站。
   * 本地 mock 存储签发的是 `/api/v1/public/...` 相对地址，浏览器能靠页面源站打开，任务进程必须补成绝对地址。
   */
  readonly internalApiOrigin?: string;
}

export type KbIngestPipeline = ReturnType<typeof createKbIngestPipeline>;

/** 把 mock 存储的站内相对地址补成任务进程可访问的绝对地址 */
export function resolveIngestDownloadUrl(url: string, internalApiOrigin: string | undefined): string {
  if (/^https?:\/\//i.test(url)) return url;
  const origin = internalApiOrigin?.replace(/\/$/, '');
  if (url.startsWith('/') && origin) return `${origin}${url}`;
  throw AppError.of({
    code: 'STORAGE_PROVIDER_UNAVAILABLE',
    httpStatus: 503,
    retryable: true,
    message: url.startsWith('/')
      ? '文档下载地址是站内相对路径，解析任务无法访问。请配置 API 内部地址后重试。'
      : '文档下载地址无效，请重新上传后再试。',
  });
}

/** 可展示的业务错误写回文档，未知异常的原文仅留给任务处理链路。 */
export function describeKbIngestFailure(err: unknown): { errorCode: string; errorMessage: string } {
  if (err instanceof AppError) {
    return { errorCode: err.code, errorMessage: err.message.slice(0, 240) };
  }
  return {
    errorCode: 'SYS_INTERNAL_ERROR',
    errorMessage: '文档解析入库发生系统异常，请重试',
  };
}

const VLM_IMAGE_PROMPT =
  '请仔细阅读这张图片：1）逐字忠实抄录图片中的全部可见文字、价格、型号、日期与表格；2）用简洁准确的中文描述图片核心画面与商品信息，供知识库精准检索使用。禁止编造图中不存在的内容。';

/** 知识库异步入库与聚合计费编排引擎（FR-02/03/04/05/06/09, BR-06/08） */
export function createKbIngestPipeline(deps: KbIngestPipelineDeps) {
  async function loadFileBuffer(
    ctx: TenantContext,
    fileId: FileId,
  ): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
    if (deps.downloadFileBuffer) {
      const res = await deps.downloadFileBuffer(ctx, fileId);
      return { buffer: res.buffer, mimeType: res.mimeType, fileName: res.fileName };
    }
    const meta = await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, fileId, {actor:ctx});
    const { url } = await deps.fileQueryPort.getSignedReadUrl(ctx.tenantId, fileId, 300, ctx);
    const downloadUrl = resolveIngestDownloadUrl(url, deps.internalApiOrigin);
    const res = await fetch(downloadUrl);
    if (!res.ok) {
      throw AppError.of({
        code: 'STORAGE_PROVIDER_UNAVAILABLE',
        httpStatus: 503,
        retryable: true,
        message: `下载待解析文档失败（HTTP ${res.status}）`,
      });
    }
    const arr = await res.arrayBuffer();
    return { buffer: Buffer.from(arr), mimeType: meta.mimeType, fileName: meta.originalFileName };
  }

  async function describeImageViaVlm(params: {
    ctx: TenantContext;
    idemKey: string;
    buffer: Buffer;
    mimeType: string;
    caption?: string;
    billingContext?: SubCallBillingContext;
    breakdown: AggregatedSubCallBreakdownItem[];
  }): Promise<string> {
    const dataUri = `data:${params.mimeType};base64,${params.buffer.toString('base64')}`;
    const res = await deps.modelRuntime.chat.invoke(params.ctx, {
      target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_MULTIMODAL },
      idempotencyKey: params.idemKey,
      messages: [
        { role: 'system', content: VLM_IMAGE_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: params.caption ? `图片标题参考：${params.caption}` : '请解析此图片内容。' },
            { type: 'image', imageUrl: dataUri, mimeType: params.mimeType },
          ],
        },
      ],
      maxOutputTokens: 1024,
      billingContext: params.billingContext,
    });
    if (res.billingSummary) {
      params.breakdown.push({
        invocationId: res.meta.invocationId,
        modelKey: res.meta.modelKey,
        capabilityFamily: 'chat.invoke',
        points: res.billingSummary.points,
        costCnyMicros: res.billingSummary.costCnyMicros,
      });
    }
    return res.text.trim();
  }

  async function estimatePages(
    ctx: TenantContext,
    payload: KbIngestJobPayload,
    loadedFile?: { buffer: Buffer; mimeType: string; fileName: string },
  ): Promise<number> {
    if (payload.sourceType === 'IMAGE') return 1;
    if (payload.sourceType === 'PLAIN_TEXT') {
      return Math.max(1, Math.ceil((payload.plainText?.length ?? 0) / KB_CONSTANTS.CHARS_PER_ESTIMATED_PAGE));
    }
    if (payload.sourceType === 'QA_SET') {
      const totalChars = (payload.qaItems ?? []).reduce(
        (sum, q) => sum + q.question.length + q.answer.length + q.similarQuestions.join('').length,
        0,
      );
      return Math.max(1, Math.ceil(totalChars / KB_CONSTANTS.CHARS_PER_ESTIMATED_PAGE));
    }
    if (loadedFile?.mimeType === 'application/pdf') {
      const pages = await getPdfPageCount(loadedFile.buffer);
      if (pages > KB_CONSTANTS.MAX_PDF_PAGES) {
        throw AppError.of({
          code: 'KB_GUARDRAIL_EXCEEDED',
          httpStatus: 422,
          message: `PDF 页数（${pages} 页）超过平台单文档上限（${KB_CONSTANTS.MAX_PDF_PAGES} 页），请拆分后上传`,
        });
      }
      return Math.max(1, pages);
    }
    const approxChars = loadedFile ? Math.ceil(loadedFile.buffer.byteLength / 2) : 2000;
    return Math.max(1, Math.ceil(approxChars / KB_CONSTANTS.CHARS_PER_ESTIMATED_PAGE));
  }

  async function parsePdfToBlocks(params: {
    ctx: TenantContext;
    payload: KbIngestJobPayload;
    buffer: Buffer;
    fileName: string;
    maxVlmConcurrency: number;
    billingContext?: SubCallBillingContext;
    breakdown: AggregatedSubCallBreakdownItem[];
  }): Promise<{ blocks: ParsedBlock[]; pageCount: number }> {
    let probes;
    try {
      probes = await probePdfPages(params.buffer);
    } catch {
      const total = await getPdfPageCount(params.buffer);
      probes = Array.from({ length: total }, (_, idx) => ({
        pageNo: idx + 1,
        extractedText: '',
        nonWsChars: 0,
        garbledCharRatio: 1,
        hasImageOp: true,
        hasMultiColumnOrTable: false,
      }));
    }

    const pageMarkdownMap = new Map<number, string>();
    const ocrPages: number[] = [];
    for (const p of probes) {
      if (classifyPdfPage(p, Boolean(params.payload.forceOcr)) === 'LOCAL_TEXT') {
        pageMarkdownMap.set(p.pageNo, p.extractedText);
      } else {
        ocrPages.push(p.pageNo);
      }
    }

    const rawImages: RawExtractedImage[] = [];
    const ranges = coalescePageRanges(ocrPages, 20);
    for (let rIdx = 0; rIdx < ranges.length; rIdx++) {
      const range = ranges[rIdx]!;
      const subBuf = await extractPdfPageRangeBuffer(params.buffer, range.start, range.end);
      const ocrRes = await deps.modelRuntime.ocr.parse(params.ctx, {
        target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.DOC_OCR },
        idempotencyKey: `kb_ocr:${params.payload.documentId}:v${params.payload.targetVersion}:r${rIdx}`,
        source: {
          buffer: subBuf,
          mimeType: 'application/pdf',
          fileName: params.fileName,
        },
        outputFormat: 'markdown',
        // subBuf 已按区间拆分为 1..K 页子 PDF，严禁再传原文档绝对 pageRange，避免上游按绝对页码越界报错
        estimatedPages: range.end - range.start + 1,
        billingContext: params.billingContext,
      });
      params.breakdown.push({
        invocationId: ocrRes.meta.invocationId,
        modelKey: ocrRes.meta.modelKey,
        capabilityFamily: 'ocr.parse',
        points: ocrRes.billingSummary.points,
        costCnyMicros: ocrRes.billingSummary.costCnyMicros,
      });

      for (let idx = 0; idx < ocrRes.pages.length; idx++) {
        const p = ocrRes.pages[idx]!;
        const realPageNo = range.start + idx;
        pageMarkdownMap.set(realPageNo, p.content);
        if (!p.extractedImages?.length) continue;
        for (let imgIdx = 0; imgIdx < p.extractedImages.length; imgIdx++) {
          const img = p.extractedImages[imgIdx]!;
          const imageId = img.imageId ?? `pdf_p${realPageNo}_${imgIdx + 1}`;
          if (img.base64) {
            rawImages.push({
              imageId,
              buffer: Buffer.from(img.base64, 'base64'),
              mimeType: img.mimeType ?? 'image/png',
              pageNo: realPageNo,
              caption: img.caption,
            });
          } else if (img.url) {
            // 智谱 GLM-OCR / 阿里云 OCR / URL 模式 PaddleOCR 以 url 返回内嵌图，受控拉取并优雅降级
            try {
              const downloaded = await fetchExtractedImageFromUrl(img.url);
              rawImages.push({
                imageId,
                buffer: downloaded.buffer,
                mimeType: img.mimeType ?? downloaded.mimeType,
                pageNo: realPageNo,
                caption: img.caption,
              });
            } catch (err) {
              deps.logger.warn(
                {
                  traceId: params.ctx.traceId,
                  tenantId: params.ctx.tenantId,
                  documentId: params.payload.documentId,
                  pageNo: realPageNo,
                  imageId,
                  err,
                },
                '拉取 OCR 内嵌图 URL 失败，已降级跳过该子图',
              );
            }
          }
        }
      }
    }

    const anchoredImages = await bridgeExtractedImages({
      ctx: params.ctx,
      documentId: params.payload.documentId,
      images: rawImages,
      fileService: deps.fileService,
      maxConcurrency: params.maxVlmConcurrency,
      describeImage: async (img) =>
        describeImageViaVlm({
          ctx: params.ctx,
          idemKey: `kb_vlm:${params.payload.documentId}:v${params.payload.targetVersion}:${img.storageFileId}`,
          buffer: img.buffer,
          mimeType: img.mimeType,
          caption: img.caption,
          billingContext: params.billingContext,
          breakdown: params.breakdown,
        }),
    });

    const blocks: ParsedBlock[] = [];
    for (let pageNo = 1; pageNo <= probes.length; pageNo++) {
      const md = pageMarkdownMap.get(pageNo) ?? '';
      if (md) blocks.push(...parseMarkdownToBlocks(md, pageNo));
      for (const img of anchoredImages.filter((a) => a.pageNo === pageNo)) {
        blocks.push({
          kind: 'IMAGE',
          text: img.vlmDescription,
          pageNo,
          assetRef: {
            storageFileId: img.storageFileId,
            caption: img.caption,
            vlmDescription: img.vlmDescription,
          },
        });
      }
    }

    return { blocks, pageCount: probes.length };
  }

  async function parseDocumentToDrafts(params: {
    ctx: TenantContext;
    payload: KbIngestJobPayload;
    loadedFile?: { buffer: Buffer; mimeType: string; fileName: string };
    maxVlmConcurrency: number;
    billingContext?: SubCallBillingContext;
    breakdown: AggregatedSubCallBreakdownItem[];
  }): Promise<{ drafts: ParentChildDraft[]; pageCount: number; charCount: number }> {
    const { payload, loadedFile } = params;
    let blocks: ParsedBlock[] = [];
    let pageCount = 1;

    if (payload.sourceType === 'PLAIN_TEXT') {
      blocks = parseMarkdownToBlocks(payload.plainText ?? '');
    } else if (payload.sourceType === 'QA_SET') {
      blocks = (payload.qaItems ?? []).map((item) => ({
        kind: 'QA',
        text: `${item.question}\n${item.answer}`,
        qa: {
          question: item.question,
          similarQuestions: item.similarQuestions,
          answer: item.answer,
          attachmentFileIds: item.attachmentFileIds,
          metadata: item.metadata,
          effectiveFrom: item.effectiveFrom ? new Date(item.effectiveFrom) : null,
          expiresAt: item.expiresAt ? new Date(item.expiresAt) : null,
        },
      }));
    } else if (payload.sourceType === 'IMAGE' && loadedFile && payload.storageFileId) {
      const vlmDesc = await describeImageViaVlm({
        ctx: params.ctx,
        idemKey: `kb_img_vlm:${payload.documentId}:v${payload.targetVersion}`,
        buffer: loadedFile.buffer,
        mimeType: loadedFile.mimeType,
        billingContext: params.billingContext,
        breakdown: params.breakdown,
      });
      let fullText = vlmDesc;
      if (payload.imageParseMode === 'HIGH_DENSITY_OCR') {
        const ocrRes = await deps.modelRuntime.ocr.parse(params.ctx, {
          target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.DOC_OCR },
          idempotencyKey: `kb_img_ocr:${payload.documentId}:v${payload.targetVersion}`,
          source: { buffer: loadedFile.buffer, mimeType: loadedFile.mimeType, fileName: loadedFile.fileName },
          outputFormat: 'markdown',
          estimatedPages: 1,
          billingContext: params.billingContext,
        });
        params.breakdown.push({
          invocationId: ocrRes.meta.invocationId,
          modelKey: ocrRes.meta.modelKey,
          capabilityFamily: 'ocr.parse',
          points: ocrRes.billingSummary.points,
          costCnyMicros: ocrRes.billingSummary.costCnyMicros,
        });
        if (ocrRes.markdown.trim()) fullText = `${vlmDesc}\n\n${ocrRes.markdown.trim()}`;
      }
      blocks = [
        {
          kind: 'IMAGE',
          text: fullText,
          pageNo: 1,
          assetRef: {
            storageFileId: payload.storageFileId,
            caption: loadedFile.fileName,
            vlmDescription: fullText,
          },
        },
      ];
    } else if (payload.sourceType === 'FILE' && loadedFile) {
      const mime = loadedFile.mimeType.toLowerCase();
      if (mime === 'application/pdf') {
        const pdfRes = await parsePdfToBlocks({
          ctx: params.ctx,
          payload,
          buffer: loadedFile.buffer,
          fileName: loadedFile.fileName,
          maxVlmConcurrency: params.maxVlmConcurrency,
          billingContext: params.billingContext,
          breakdown: params.breakdown,
        });
        blocks = pdfRes.blocks;
        pageCount = pdfRes.pageCount;
      } else if (mime.includes('wordprocessingml')) {
        const docx = await parseDocxBuffer(loadedFile.buffer);
        blocks = [...docx.blocks];
        const anchored = await bridgeExtractedImages({
          ctx: params.ctx,
          documentId: payload.documentId,
          images: docx.extractedImages,
          fileService: deps.fileService,
          maxConcurrency: params.maxVlmConcurrency,
          describeImage: async (img) =>
            describeImageViaVlm({
              ctx: params.ctx,
              idemKey: `kb_vlm:${payload.documentId}:v${payload.targetVersion}:${img.storageFileId}`,
              buffer: img.buffer,
              mimeType: img.mimeType,
              caption: img.caption,
              billingContext: params.billingContext,
              breakdown: params.breakdown,
            }),
        });
        for (const img of anchored) {
          blocks.push({
            kind: 'IMAGE',
            text: img.vlmDescription,
            assetRef: {
              storageFileId: img.storageFileId,
              caption: img.caption,
              vlmDescription: img.vlmDescription,
            },
          });
        }
      } else if (mime.includes('spreadsheetml')) {
        blocks = await parseXlsxBuffer(loadedFile.buffer);
      } else if (mime === 'text/csv') {
        blocks = parseCsvBuffer(loadedFile.buffer, loadedFile.fileName);
      } else {
        blocks = parseMarkdownToBlocks(loadedFile.buffer.toString('utf8'));
      }
    }

    const drafts = chunkParsedBlocks(blocks);
    const charCount = drafts.reduce((sum, d) => sum + d.content.length, 0);
    return { drafts, pageCount, charCount };
  }

  async function runModerationFailClose(params: {
    ctx: TenantContext;
    documentId: KbDocumentId;
    targetVersion: number;
    drafts: readonly ParentChildDraft[];
    billingContext?: SubCallBillingContext;
    breakdown: AggregatedSubCallBreakdownItem[];
    assertLeaseFn?: () => Promise<void>;
  }): Promise<{ passed: boolean; reasonSummary?: string; categories?: unknown }> {
    const calls: Array<{ readonly idempotencyKey: string; readonly items: ModerationItem[] }> = [];
    let textBatchIdx = 0;
    let imgBatchIdx = 0;
    let mixedBatchIdx = 0;

    for (const d of params.drafts) {
      const text = d.content.trim();
      const images = d.assets ?? [];
      const isDerivedImageDesc = d.chunkType === 'IMAGE_DESC';

      if (isDerivedImageDesc) {
        // 纯图片资料或文档内嵌图：原图逐条走图片审核，VLM/文件名派生文本另走文字审核，严禁误判为图文联合
        for (const img of images) {
          calls.push({
            idempotencyKey: `kb_mod:${params.documentId}:v${params.targetVersion}:i${imgBatchIdx}`,
            items: [{ type: 'image', cosFileId: img.storageFileId }],
          });
          imgBatchIdx += 1;
        }
        if (text) {
          for (const [windowIndex, win] of splitModerationTextWindows(text).entries()) {
            calls.push({
              idempotencyKey: `kb_mod:${params.documentId}:v${params.targetVersion}:t${windowIndex}:b${textBatchIdx}`,
              items: [{ type: 'text', text: win }],
            });
            textBatchIdx += 1;
          }
        }
      } else if (text && images.length === 0) {
        for (const [windowIndex, win] of splitModerationTextWindows(text).entries()) {
          calls.push({
            idempotencyKey: `kb_mod:${params.documentId}:v${params.targetVersion}:t${windowIndex}:b${textBatchIdx}`,
            items: [{ type: 'text', text: win }],
          });
          textBatchIdx += 1;
        }
      } else if (!text && images.length > 0) {
        for (const img of images) {
          calls.push({
            idempotencyKey: `kb_mod:${params.documentId}:v${params.targetVersion}:i${imgBatchIdx}`,
            items: [{ type: 'image', cosFileId: img.storageFileId }],
          });
          imgBatchIdx += 1;
        }
      } else if (text && images.length > 0) {
        // 用户提交的带图问答：按 2000 字窗口 × 图片逐对串行送审图文联合模型
        for (const [windowIndex, win] of splitModerationTextWindows(text).entries()) {
          for (const img of images) {
            calls.push({
              idempotencyKey: `kb_mod:${params.documentId}:v${params.targetVersion}:t${windowIndex}:m${mixedBatchIdx}`,
              items: [
                { type: 'text', text: win },
                { type: 'image', cosFileId: img.storageFileId },
              ],
            });
            mixedBatchIdx += 1;
          }
        }
      }
    }

    if (calls.length === 0) return { passed: true };

    const checkWithRpmRetry = async (call: { readonly idempotencyKey: string; readonly items: ModerationItem[] }) => {
      const exec = () =>
        deps.modelRuntime.moderation.check(params.ctx, {
          target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.SAFETY_MODERATION },
          idempotencyKey: call.idempotencyKey,
          items: call.items,
          billingContext: params.billingContext,
          inputModerationOnly: true,
        });
      try {
        return await exec();
      } catch (err) {
        if (err instanceof AppError && err.code === 'MODEL_RATE_LIMITED') {
          const msToNextMinute = 60_000 - (Date.now() % 60_000) + 1_000;
          const waitMs = Math.min(KB_MODERATION_429_WAIT_CAP_MS, Math.max(1_000, msToNextMinute));
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          if (params.assertLeaseFn) await params.assertLeaseFn();
          return await exec();
        }
        throw err;
      }
    };

    for (const call of calls) {
      // P1-07：每次付费审核外调前校验任务租约，失权立即中止，杜绝持续空耗算力
      if (params.assertLeaseFn) await params.assertLeaseFn();
      const res = await checkWithRpmRetry(call);
      params.breakdown.push({
        invocationId: res.meta.invocationId,
        modelKey: res.meta.modelKey,
        capabilityFamily: 'moderation.check',
        points: res.billingSummary.points,
        costCnyMicros: res.billingSummary.costCnyMicros,
      });
      // FR-04 / BR-06 Fail-Close：任一 block 或 review 立即阻断整篇入库
      if (res.decision !== 'pass') {
        return {
          passed: false,
          reasonSummary: '内容未通过安全审核，请修改后重试',
          categories: res.categories,
        };
      }
    }
    return { passed: true };
  }

  async function settleAggregated(
    ctx: TenantContext,
    holdId: HoldId,
    breakdown: readonly AggregatedSubCallBreakdownItem[],
  ): Promise<void> {
    const actualPoints = breakdown.reduce((s, i) => s + i.points, 0);
    const costCnyMicros = breakdown.reduce((s, i) => s + i.costCnyMicros, 0);
    await deps.meteringService.settleAggregatedCommit(ctx, {
      holdId,
      actualPoints,
      costCnyMicros,
      breakdown,
    });
  }

  async function resettleReadyHolds(limit = 20, tenantId?: TenantContext['tenantId']) {
    const docs = await withPlatformAdminTransaction(deps.db, (tx) =>
      kbDocumentRepository.listPendingSettlementDocumentsPlatform(tx, new Date(Date.now() - 60_000), limit, tenantId));
    let settled = 0;
    for (const doc of docs) {
      if (!doc.activeHoldId) continue;
      const tenantId = doc.tenantId as TenantContext['tenantId'];
      const snap = await withTenantTransaction(deps.db, tenantId, (tx) =>
        creditRepository.readHoldMeteringSnapshot(tx, tenantId, doc.activeHoldId as HoldId));
      if (!snap) continue;
      const ctx: TenantContext = {
        tenantId, userId: SYSTEM_PAYMENT_ACTOR_ID, role: 'platform_admin', traceId: IdFactory.trace(),
      };
      // 已发布或已删除的文档都按快照结算一次；过期或仍冻结都要扣，已扣过的只摘指针
      if (snap.status === 'HELD' || snap.status === 'EXPIRED') {
        await deps.meteringService.settleAggregatedCommit(ctx, {
          holdId: doc.activeHoldId as HoldId,
          actualPoints: snap.actualPoints,
          costCnyMicros: snap.costCnyMicros,
          breakdown: snap.breakdown as unknown as AggregatedSubCallBreakdownItem[],
        });
      } else if (snap.status !== 'COMMITTED') {
        continue;
      }
      await withTenantTransaction(deps.db, tenantId, (tx) =>
        kbDocumentRepository.clearActiveHoldId(tx, tenantId, doc.id as KbDocumentId));
      settled += 1;
    }
    return { settled };
  }

  return {
    resettleReadyHolds,
    async executeIngestJob(
      ctx: TenantContext,
      incoming: KbIngestJobPayload,
      exec?: { readonly envelope?: JobEnvelope<unknown>; readonly jobId?: string },
    ): Promise<void> {
      let payload = incoming;
      if (payload.tenantId !== ctx.tenantId) {
        throw AppError.of({
          code: 'JOB_TENANT_MISMATCH',
          httpStatus: 409,
          message: '任务信封租户与载荷租户不一致',
          retryable: false,
        });
      }
      if (exec?.envelope && payload.tenantId !== exec.envelope.tenantId) {
        throw AppError.of({
          code: 'JOB_TENANT_MISMATCH',
          httpStatus: 409,
          message: '任务信封租户与载荷租户不一致',
          retryable: false,
        });
      }

      const isPlatform = ctx.tenantId === PLATFORM_TENANT_ID;
      const redisLock = deps.redisLock ?? createRedisLock(deps.redis, deps.logger);
      const versionLock = await redisLock.acquire({
        target: {
          scope: 'tenant',
          tenantId: ctx.tenantId,
          resource: `kb:ingest:${payload.documentId}:v${payload.targetVersion}`,
        },
        ttlMs: 600_000,
        maxDurationMs: KB_INGEST_MAX_DURATION_MS,
        autoRenew: true,
      });
      if (!versionLock) throw new KbIngestConcurrencyLimitedError(ctx.tenantId, 0);

      const jobId = exec?.jobId ?? `${payload.documentId}:v${payload.targetVersion}`;
      const deliveryId = exec?.envelope?.deliveryId ?? `dlv_direct_${payload.documentId}_${payload.targetVersion}`;
      let slot: { guard?: import('@lingshu/redis').LeaseGuard; limit: number; release: () => Promise<void> } = { limit: 10, release: async () => undefined };
      const breakdown: AggregatedSubCallBreakdownItem[] = [];
      let holdId: HoldId | null = null;
      let renewTimer: ReturnType<typeof setInterval> | null = null;
      let published = false;
      let rejectedUnsafe = false;

      const assertLease = (lock: LockHandle) => assertKbIngestLease(lock, slot.guard);

      try {
        const { kb, doc } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => ({
          kb: await kbRepository.findById(tx, ctx.tenantId, payload.kbId),
          doc: await kbDocumentRepository.findDocumentById(tx, ctx.tenantId, payload.documentId),
        }));
        // AC-30 / AC-49：文档已删除或目标版本已被同版/新版覆盖，直接幂等退出，绝不复活或重复计费
        if (!kb || !doc || doc.activeVersion >= payload.targetVersion) return;

        slot = isPlatform
          ? { limit: 10, release: async () => undefined }
          : await acquireKbIngestSlot(deps.redis, ctx, jobId);

        await assertLease(versionLock);
        const replay = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          kbReplayRepository.findByDocumentVersion(tx, ctx.tenantId, payload.documentId, payload.targetVersion),
        );
        if (replay && replayConflictsWithPayload(payload, replay)) {
          throw AppError.conflict('同一文档版本对应了不同的入库原文', 'JOB_DELIVERY_CONFLICT');
        }
        const hydrated: KbIngestJobPayload = replay
          ? {
              ...payload,
              plainText: replay.plainText ?? payload.plainText,
              qaItems: (Array.isArray(replay.qaItemsJson) ? replay.qaItemsJson : payload.qaItems) as KbIngestJobPayload['qaItems'],
              forceOcr: replay.forceOcr ?? payload.forceOcr,
              imageParseMode: (replay.imageParseMode ?? payload.imageParseMode) as KbIngestJobPayload['imageParseMode'],
            }
          : payload;
        const fileMissing =
          (hydrated.sourceType === 'FILE' || hydrated.sourceType === 'IMAGE') && !hydrated.storageFileId;
        const textMissing =
          (hydrated.sourceType === 'PLAIN_TEXT' || hydrated.sourceType === 'QA_SET') &&
          (!replay || missingReplayInput(hydrated, replay));
        if (textMissing || fileMissing) {
          await assertLease(versionLock);
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            kbDocumentRepository.updateDocument(tx, ctx.tenantId, payload.documentId, {
              status: 'FAILED',
              errorCode: 'KB_DOCUMENT_SOURCE_MISSING',
              errorMessage: '找不到该版本提交时的原文',
            }),
          );
          deps.logger.warn(
            { traceId: ctx.traceId, tenantId: ctx.tenantId, documentId: payload.documentId, targetVersion: payload.targetVersion },
            '知识库入库缺少该版本可重放输入，已在冻结积分前失败',
          );
          return;
        }
        payload = hydrated;

        const loadedFile = payload.storageFileId ? await loadFileBuffer(ctx, payload.storageFileId) : undefined;
        const estimatedPages = await estimatePages(ctx, payload, loadedFile);

        if (!isPlatform) {
          const hold = await resolveKbIngestHold({
            db: deps.db,
            meteringService: deps.meteringService,
            ctx,
            latest: doc,
            targetVersion: payload.targetVersion,
            deliveryId,
            estimatedPages,
          });
          holdId = hold.holdId;
          await assertLease(versionLock);
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            kbDocumentRepository.updateDocument(tx, ctx.tenantId, payload.documentId, { activeHoldId: hold.holdId }),
          );
          renewTimer = setInterval(() => {
            void assertLease(versionLock).then(() => deps.meteringService.renewHold(ctx, { holdId: hold.holdId, extendSeconds: 120 })).catch((err) => {
              deps.logger.warn({ traceId: ctx.traceId, holdId: hold.holdId, err }, 'kb.ingest Hold 心跳续期失败');
            });
          }, 60_000);
        }

        const billingContext: SubCallBillingContext | undefined = holdId
          ? { mode: 'AGGREGATE_TO_PARENT', parentBizKey: 'kb.ingest', parentHoldId: holdId }
          : undefined;

        // 1) 解析与防碎片化切片
        await assertLease(versionLock);
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          kbDocumentRepository.updateDocument(tx, ctx.tenantId, payload.documentId, {
            status: 'PARSING',
            errorCode: null,
            errorMessage: null,
          }),
        );
        const { drafts, pageCount, charCount } = await parseDocumentToDrafts({
          ctx,
          payload,
          loadedFile,
          maxVlmConcurrency: Math.min(3, slot.limit),
          billingContext,
          breakdown,
        });

        // 2) 多模态安全审核（Fail-Close）
        await assertLease(versionLock);
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          kbDocumentRepository.updateDocument(tx, ctx.tenantId, payload.documentId, { status: 'MODERATION' }),
        );
        await assertLease(versionLock);
        const mod = await runModerationFailClose({
          ctx,
          documentId: payload.documentId,
          targetVersion: payload.targetVersion,
          drafts,
          billingContext,
          breakdown,
          assertLeaseFn: () => assertLease(versionLock),
        });
        if (!mod.passed) {
          await assertLease(versionLock);
          await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            // D18：与 READY 分支一致，先同事务持久化计量快照并保留 activeHoldId，防结算异常后被外层 catch 覆写为 FAILED 或免单
            if (holdId) {
              const actualPoints = breakdown.reduce((sum, item) => sum + item.points, 0);
              const costCnyMicros = breakdown.reduce((sum, item) => sum + item.costCnyMicros, 0);
              await creditRepository.saveHoldMeteringSnapshot(tx, ctx.tenantId, holdId, {
                actualPoints,
                costCnyMicros,
                breakdown,
              });
            }
            await kbDocumentRepository.updateDocument(tx, ctx.tenantId, payload.documentId, {
              status: 'REJECTED_UNSAFE',
              errorCode: 'KB_DOCUMENT_UNSAFE',
              errorMessage: mod.reasonSummary ?? '文档内容未通过平台内容安全审核',
              moderationReasonJson: { reasonSummary: mod.reasonSummary, categories: mod.categories },
              activeHoldId: holdId,
            });
          });
          rejectedUnsafe = true;
          // 违规驳回按已消耗子调用独立结算（方案 A 防白嫖）：结算异常绝不覆写 REJECTED_UNSAFE，也不释放冻结
          if (holdId) {
            try {
              await assertLease(versionLock);
              await settleAggregated(ctx, holdId, breakdown);
              await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
                kbDocumentRepository.updateDocument(tx, ctx.tenantId, payload.documentId, { activeHoldId: null }),
              ).catch(() => undefined);
            } catch (settleErr) {
              deps.logger.error(
                { traceId: ctx.traceId, tenantId: ctx.tenantId, documentId: payload.documentId, holdId, err: settleErr },
                'kb.ingest 文档已驳回 REJECTED_UNSAFE 但聚合结算失败，保留驳回态与 activeHoldId 待独立补结',
              );
            }
          }
          return;
        }

        // 3) 批量向量化
        await assertLease(versionLock);
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          kbDocumentRepository.updateDocument(tx, ctx.tenantId, payload.documentId, { status: 'EMBEDDING' }),
        );

        const parentRows: Array<{ id: KbParentChunkId; draft: ParentChildDraft; index: number }> = drafts.map(
          (draft, index) => ({ id: IdFactory.kbParentChunk(), draft, index }),
        );
        const flatChildren: Array<{
          id: KbChildChunkId;
          parentId: KbParentChunkId;
          chunkIndex: number;
          chunkType: ParentChildDraft['chunkType'];
          sectionPath: readonly string[];
          pageNo?: number;
          content: string;
          effectiveFrom?: Date | null;
          expiresAt?: Date | null;
        }> = [];

        for (const p of parentRows) {
          p.draft.children.forEach((child, cIdx) => {
            flatChildren.push({
              id: IdFactory.kbChildChunk(),
              parentId: p.id,
              chunkIndex: cIdx,
              chunkType: p.draft.chunkType,
              sectionPath: p.draft.sectionPath,
              pageNo: child.pageNo,
              content: child.content,
              effectiveFrom: p.draft.effectiveFrom,
              expiresAt: p.draft.expiresAt,
            });
          });
        }

        const vectorsByChildId = new Map<string, readonly number[]>();
        let resolvedModelKey = kb.embeddingModelKey;
        let resolvedDimensions = kb.embeddingDimensions;
        const EMB_BATCH = 32;
        for (let i = 0; i < flatChildren.length; i += EMB_BATCH) {
          await assertLease(versionLock);
          const batch = flatChildren.slice(i, i + EMB_BATCH);
          const embRes = await deps.modelRuntime.embedding.embedBatch(ctx, {
            // 与检索/Re-index/切片微调保持一致：知识库已绑定具体向量模型键时直连，避免与全局 Profile 错位
            target:
              kb.embeddingModelKey && kb.embeddingModelKey !== 'embedding.default'
                ? { mode: 'model', modelKey: kb.embeddingModelKey }
                : { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.KB_EMBEDDING },
            idempotencyKey: `kb_emb:${payload.documentId}:v${payload.targetVersion}:b${i}`,
            texts: batch.map((c) => c.content),
            dimensions: kb.embeddingDimensions,
            billingContext,
          });
          resolvedModelKey = embRes.meta.modelKey;
          resolvedDimensions = embRes.dimensions;
          breakdown.push({
            invocationId: embRes.meta.invocationId,
            modelKey: embRes.meta.modelKey,
            capabilityFamily: 'embedding.embedBatch',
            points: embRes.billingSummary.points,
            costCnyMicros: embRes.billingSummary.costCnyMicros,
          });
          batch.forEach((c, idx) => {
            if (embRes.vectors[idx]) vectorsByChildId.set(c.id, embRes.vectors[idx]!);
          });
          await assertLease(versionLock);
        }

        // 4) 单事务锁定知识库行，校验并发切换/删除/版本覆盖后原子发布，保留 activeHoldId 供独立结算解耦（AC-28/29/49）
        await assertLease(versionLock);
        const didPublish = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const currentKb = await kbRepository.findByIdForUpdate(tx, ctx.tenantId, payload.kbId);
          const currentDoc = await kbDocumentRepository.findDocumentById(tx, ctx.tenantId, payload.documentId);
          if (!currentKb || !currentDoc || currentDoc.activeVersion >= payload.targetVersion) return false;
          if (
            currentKb.activeIndexVersion !== kb.activeIndexVersion &&
            (currentKb.embeddingModelKey !== resolvedModelKey || currentKb.embeddingDimensions !== resolvedDimensions)
          ) {
            throw AppError.of({
              code: 'KB_REINDEX_IN_PROGRESS',
              httpStatus: 409,
              retryable: true,
              message: '知识库索引模型在解析期间已切换，需按新维度重跑入库',
            });
          }
          const isFirstReady = currentDoc.activeVersion === 0;
          const targetIndexVersion = currentKb.activeIndexVersion;

          await kbDocumentRepository.insertParentChunks(
            tx,
            ctx.tenantId,
            parentRows.map((p) => ({
              id: p.id,
              kbId: payload.kbId,
              documentId: payload.documentId,
              docVersion: payload.targetVersion,
              chunkIndex: p.index,
              chunkType: p.draft.chunkType,
              sectionPath: p.draft.sectionPath,
              pageStart: p.draft.pageStart ?? null,
              pageEnd: p.draft.pageEnd ?? null,
              content: p.draft.content,
              qaQuestion: p.draft.qaQuestion ?? null,
              qaSimilarQuestions: p.draft.qaSimilarQuestions ?? [],
              qaAnswer: p.draft.qaAnswer ?? null,
              metadataJson: p.draft.metadata ?? currentDoc.metadataJson,
              effectiveFrom: p.draft.effectiveFrom ?? currentDoc.effectiveFrom,
              expiresAt: p.draft.expiresAt ?? currentDoc.expiresAt,
            })),
          );

          await kbDocumentRepository.insertChildChunks(
            tx,
            ctx.tenantId,
            flatChildren.map((c) => ({
              id: c.id,
              kbId: payload.kbId,
              documentId: payload.documentId,
              parentChunkId: c.parentId,
              docVersion: payload.targetVersion,
              chunkIndex: c.chunkIndex,
              chunkType: c.chunkType,
              sectionPath: c.sectionPath,
              pageNo: c.pageNo ?? null,
              content: c.content,
              tokenString: deps.tokenizer.tokenizeForIndex(c.content),
              effectiveFrom: c.effectiveFrom ?? currentDoc.effectiveFrom,
              expiresAt: c.expiresAt ?? currentDoc.expiresAt,
            })),
          );

          await kbDocumentRepository.insertChunkVectors(
            tx,
            ctx.tenantId,
            flatChildren
              .filter((c) => vectorsByChildId.has(c.id))
              .map((c) => ({
                id: IdFactory.kbChunkVector(),
                kbId: payload.kbId,
                documentId: payload.documentId,
                childChunkId: c.id,
                docVersion: payload.targetVersion,
                indexVersion: targetIndexVersion,
                embeddingModelKey: resolvedModelKey,
                embeddingDimensions: resolvedDimensions,
                embedding: vectorsByChildId.get(c.id)!,
              })),
          );

          const assetsToInsert = parentRows.flatMap((p) =>
            (p.draft.assets ?? []).map((a, sIdx) => ({
              id: IdFactory.kbChunkAsset(),
              kbId: payload.kbId,
              documentId: payload.documentId,
              parentChunkId: p.id,
              docVersion: payload.targetVersion,
              mediaType: 'IMAGE' as const,
              storageFileId: a.storageFileId,
              pageNo: a.pageNo ?? null,
              caption: a.caption ?? null,
              vlmDescription: a.vlmDescription ?? null,
              sortOrder: sIdx,
            })),
          );
          await kbDocumentRepository.insertChunkAssets(tx, ctx.tenantId, assetsToInsert);

          if (holdId) {
            const actualPoints = breakdown.reduce((sum, item) => sum + item.points, 0);
            const costCnyMicros = breakdown.reduce((sum, item) => sum + item.costCnyMicros, 0);
            await creditRepository.saveHoldMeteringSnapshot(tx, ctx.tenantId, holdId, {
              actualPoints, costCnyMicros, breakdown,
            });
          }
          await kbDocumentRepository.updateDocument(tx, ctx.tenantId, payload.documentId, {
            status: 'READY',
            activeVersion: payload.targetVersion,
            pageCount,
            charCount,
            // 保持 activeHoldId 直到步骤 5 独立结算成功后清零，计量凭据已写入冻结元数据
            activeHoldId: holdId,
          });
          await kbDocumentRepository.retirePreviousVersions(tx, ctx.tenantId, payload.documentId, payload.targetVersion);

          await kbRepository.adjustStats(tx, ctx.tenantId, payload.kbId, {
            docCount: isFirstReady ? 1 : 0,
            chunkCount: parentRows.length,
            storageBytes: isFirstReady ? currentDoc.fileSizeBytes : 0,
          });
          await assertLease(versionLock);
          return true;
        });

        if (!didPublish) {
          const current = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            kbDocumentRepository.findDocumentById(tx, ctx.tenantId, payload.documentId),
          );
          if (current && current.activeVersion >= payload.targetVersion) return;
          await assertLease(versionLock);
          if (holdId) {
            await deps.meteringService
              .releaseHold(ctx, { holdId, failureReason: 'KB_INGEST_SUPERSEDED_OR_DELETED' })
              .catch(() => undefined);
          }
          return;
        }
        published = true;

        // 5) 独立聚合结算（AC-29 / AC-49）：结算异常绝不覆写已发布 READY 文档，也不释放冻结，保留 activeHoldId 待补结
        if (holdId) {
          try {
            await assertLease(versionLock);
            await settleAggregated(ctx, holdId, breakdown);
            await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              kbDocumentRepository.updateDocument(tx, ctx.tenantId, payload.documentId, { activeHoldId: null }),
            ).catch(() => undefined);
          } catch (settleErr) {
            deps.logger.error(
              { traceId: ctx.traceId, tenantId: ctx.tenantId, documentId: payload.documentId, holdId, err: settleErr },
              'kb.ingest 文档已发布 READY 但聚合结算失败，保留可用版本与 activeHoldId 待独立补结',
            );
          }
        }
      } catch (err) {
        if (published || rejectedUnsafe) throw err;
        if (err instanceof KbIngestConcurrencyLimitedError) throw err;
        const current = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          kbDocumentRepository.findDocumentById(tx, ctx.tenantId, payload.documentId),
        ).catch(() => null);
        if (current && current.activeVersion >= payload.targetVersion) throw err;
        await assertLease(versionLock).catch(() => { throw err; });
        const described = describeKbIngestFailure(err);
        const errorCode = described.errorCode;
        const errorMessage = described.errorMessage;
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          kbDocumentRepository.updateDocument(tx, ctx.tenantId, payload.documentId, {
            status: 'FAILED',
            errorCode,
            errorMessage: errorMessage.slice(0, 240),
            activeHoldId: null,
          }),
        ).catch(() => undefined);
        // 系统异常按 freeOnFailure=true 全额免单释放预冻结
        if (holdId) {
          await deps.meteringService
            .releaseHold(ctx, { holdId, failureReason: 'KB_INGEST_SYSTEM_FAILURE' })
            .catch((e) => deps.logger.warn({ traceId: ctx.traceId, holdId, err: e }, 'kb.ingest 异常释放 Hold 失败'));
        }
        throw err;
      } finally {
        if (renewTimer) clearInterval(renewTimer);
        await slot.release();
        await versionLock.release();
      }
    },
  };
}
