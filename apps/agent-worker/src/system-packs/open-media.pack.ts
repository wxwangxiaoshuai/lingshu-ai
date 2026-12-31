import { z } from 'zod';
import { calculateUsageMetering } from '@lingshu/billing';
import type { ComplianceGuardService } from '@lingshu/compliance';
import {
  toPricingMeterRuleSnapshot,
  type PricingService,
} from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import type {
  AsyncHandsDispatchMarker,
  DynamicQuotaEstimateResult,
  HandsDispatchPort,
  HitlCustomCardBuilder,
  SystemCapabilityPack,
  ToolSpec,
  ToolVerifyResult,
} from '@lingshu/agent-runtime';
import type { MediaImageRef, ModelRuntimeClient } from '@lingshu/model-runtime';
import {
  AppError,
  FileIdSchema,
  OPEN_MEDIA_MIN_PLAN,
  type MediaGenerationCardPatch,
  type OpenMediaKind,
  type TenantContext,
} from '@lingshu/shared';
import {
  buildMediaConfirmCard,
  buildMediaCreditInsufficientCard,
  buildMediaGeneratingCard,
} from './open-media.cards.js';

/**
 * 945 AIGC 异步媒资生成能力包（open_media · async_hands 双轨）
 * - 生图（media_generate_image）与语音合成（media_generate_speech）：默认 L1_AUTO；
 * - 生视频（media_generate_video）：默认 L2_INLINE_CONFIRM，原位确认卡审批通过后原地切换 GENERATING；
 * - 全部工具均通过 resolveDynamicQuotaEstimate 最前置余额预检（铁律 #8）+ beforeHitlGuard 提示词合规校验（BR-07）；
 * - 计费归属 DOWNSTREAM_SERVICE（由 model_async_jobs 唯一 Hold/Commit/Release，绝不双扣）。
 */

const ASPECT_RATIO_VALUES = ['1:1', '3:4', '4:3', '9:16', '16:9'] as const;
const RESOLUTION_VALUES = ['480p', '720p', '1080p'] as const;

const MediaGenerateImageInputSchema = z.object({
  prompt: z.string().trim().min(1, '画面描述不能为空').max(1500),
  negativePrompt: z.string().trim().max(500).optional(),
  aspectRatio: z.enum(ASPECT_RATIO_VALUES).default('1:1'),
  quality: z.enum(['standard', 'hd', 'ultra']).default('standard'),
  n: z.number().int().min(1).max(4).default(1),
  referenceFileIds: z.array(FileIdSchema).max(4).optional(),
});

const MediaGenerateSpeechInputSchema = z.object({
  text: z.string().trim().min(1, '合成文案不能为空').max(2000),
  voiceId: z.string().trim().max(80).optional(),
  speed: z.number().min(0.5).max(2.0).default(1.0),
  format: z.enum(['mp3', 'wav', 'pcm', 'opus', 'aac', 'flac']).default('mp3'),
});

const MediaGenerateVideoInputSchema = z.object({
  prompt: z.string().trim().min(1, '视频画面描述不能为空').max(1500),
  aspectRatio: z.enum(ASPECT_RATIO_VALUES).default('9:16'),
  durationSeconds: z.number().int().min(3).max(15).default(5),
  resolution: z.enum(RESOLUTION_VALUES).default('720p'),
  generateAudio: z.boolean().default(false),
  firstFrameFileId: FileIdSchema.optional(),
});

export interface CreateOpenMediaPackDeps {
  readonly handsDispatcher: HandsDispatchPort;
  readonly modelRuntime: ModelRuntimeClient;
  readonly pricingService?: PricingService;
  readonly creditQueryPort?: CreditQueryPort;
  readonly complianceGuard?: ComplianceGuardService;
  readonly fileQueryPort?: FileQueryPort;
}

function mapHandsQueryToVerifyResult(
  q: Awaited<ReturnType<HandsDispatchPort['queryExecution']>>,
): ToolVerifyResult {
  if (q.status === 'COMPLETED') {
    return { status: 'COMPLETED', output: q.output ?? JSON.stringify({ ok: true }) };
  }
  if (q.status === 'FAILED') {
    return {
      status: 'COMPLETED',
      output: JSON.stringify({ ok: false, errorCode: q.errorCode ?? 'MEDIA_JOB_FAILED', message: '异步媒资生成失败' }),
    };
  }
  if (q.status === 'CANCELLED') {
    return {
      status: 'COMPLETED',
      output: JSON.stringify({ ok: false, cancelled: true, message: '异步媒资生成已取消' }),
    };
  }
  if (q.status === 'NOT_FOUND') {
    return { status: 'NOT_FOUND' };
  }
  return { status: 'RUNNING' };
}

/** 统一动态路由估价 + 只读余额预检（ToolPlane Step ① 与 L2 确认卡共用单一事实源，铁律 #8） */
export async function estimateMediaQuotaAndCheck(
  deps: Pick<CreateOpenMediaPackDeps, 'modelRuntime' | 'pricingService' | 'creditQueryPort'>,
  ctx: TenantContext,
  req: {
    readonly mediaKind: OpenMediaKind;
    readonly n?: number;
    readonly quality?: 'standard' | 'hd' | 'ultra';
    readonly durationSeconds?: number;
    readonly resolution?: '480p' | '720p' | '1080p';
    readonly generateAudio?: boolean;
    readonly text?: string;
  },
): Promise<DynamicQuotaEstimateResult> {
  if (!deps.modelRuntime.estimateMediaRoute) {
    return { available: true };
  }
  const routeEst = await deps.modelRuntime.estimateMediaRoute(ctx, req);
  if (!routeEst.available) {
    return {
      available: false,
      unavailableReason: routeEst.unavailableReason ?? '当前生成服务暂不可用，请稍后重试',
    };
  }
  if (routeEst.platformAbsorbed || !routeEst.modelKey || !deps.pricingService) {
    return {
      available: true,
      meterKey: routeEst.modelKey,
      estimatedPoints: 0,
    };
  }

  let estimatedPoints = 0;
  try {
    const rule = await deps.pricingService.getActiveMeterByKey(routeEst.modelKey);
    const calc = calculateUsageMetering({
      rule: toPricingMeterRuleSnapshot(rule),
      usage: { mode: 'FLAT_UNIT', quantity: Math.max(1, routeEst.estimatedUnits ?? 1) },
      occurredAt: new Date(),
      planCode: ctx.entitlements?.planCode,
    });
    estimatedPoints = calc.points;
  } catch {
    return {
      available: false,
      unavailableReason: '当前生成模型计费配置未就绪，请联系管理员处理',
    };
  }

  if (estimatedPoints > 0 && deps.creditQueryPort) {
    const spendable = await deps.creditQueryPort.getSpendableSummary(ctx);
    if (spendable.status !== 'ACTIVE') {
      return {
        available: true,
        meterKey: routeEst.modelKey,
        estimatedPoints,
        quotaBlocked: {
          requiredPoints: estimatedPoints,
          availablePoints: spendable.spendableNetAvailablePoints,
          a2uiCard: buildMediaCreditInsufficientCard(estimatedPoints, spendable.spendableNetAvailablePoints),
          message: '当前企业积分账户已冻结，暂不可执行媒体生成任务',
        },
      };
    }
    const netAvailable = spendable.spendableNetAvailablePoints;
    if (netAvailable < estimatedPoints) {
      const blockedByRefund =
        spendable.hasRefundPausedBuckets && spendable.totalNetAvailablePoints >= estimatedPoints;
      return {
        available: true,
        meterKey: routeEst.modelKey,
        estimatedPoints,
        quotaBlocked: {
          requiredPoints: estimatedPoints,
          availablePoints: netAvailable,
          a2uiCard: buildMediaCreditInsufficientCard(estimatedPoints, netAvailable),
          message: blockedByRefund
            ? '当前订阅正在退款处理中，暂不可消耗积分'
            : `当前可用积分不足（预计需 ${estimatedPoints} 点，当前可用 ${netAvailable} 点），请先充值积分后重试`,
        },
      };
    }
  }

  return {
    available: true,
    meterKey: routeEst.modelKey,
    estimatedPoints,
  };
}

/** Step ④ 早于 Step ⑥ HITL 的提示词合规校验（拦截时返回具体违规词与修改建议，满足 BR-07/AC-05） */
async function assertPromptCompliant(
  complianceGuard: ComplianceGuardService | undefined,
  ctx: TenantContext,
  fieldKey: 'prompt' | 'text',
  content: string,
): Promise<void> {
  if (!complianceGuard) return;
  const result = await complianceGuard.checkFields(ctx, {
    channel: 'GENERAL',
    fields: { [fieldKey]: content },
  });
  if (result.decision !== 'BLOCK') return;
  const matchedWords = result.fields
    .flatMap((f) => f.hits)
    .filter((h) => h.severity === 'BLOCK')
    .map((h) => h.word)
    .filter(Boolean);
  const uniqueWords = [...new Set(matchedWords)].slice(0, 5);
  const detail =
    uniqueWords.length > 0
      ? `包含违禁词「${uniqueWords.join('、')}」`
      : '触发广告法或平台内容合规拦截';
  const reasonMessage = `生成描述${detail}，请调整表述后再试`;
  throw AppError.validation({ [fieldKey]: [reasonMessage] }, reasonMessage);
}

/** 校验并构造同租户参考图引用（强制白名单场景，防跨租户及跨业务域引用敏感文件） */
const OPEN_MEDIA_REF_SCENES = [
  { bizDomain: 'agent', bizScene: 'chat_attachment' },
  { bizDomain: 'model_runtime', bizScene: 'generated_media' },
] as const;

async function resolveTenantReferenceImages(
  fileQueryPort: FileQueryPort | undefined,
  ctx: TenantContext,
  fileIds: readonly (typeof FileIdSchema._output)[] | undefined,
): Promise<MediaImageRef[]> {
  if (!fileIds || fileIds.length === 0) return [];
  if (fileQueryPort) {
    const uniqueIds = [...new Set(fileIds)];
    const confirmed = fileQueryPort.getConfirmedFilesBatch
      ? await fileQueryPort.getConfirmedFilesBatch(ctx.tenantId, uniqueIds, ctx, OPEN_MEDIA_REF_SCENES)
      : await Promise.all(
          uniqueIds.map((fid) =>
            fileQueryPort.getConfirmedFile(ctx.tenantId, fid, { actor: ctx, allowedScenes: OPEN_MEDIA_REF_SCENES }),
          ),
        );
    if (confirmed.length !== uniqueIds.length) {
      throw AppError.validation({ referenceFileIds: ['参考图文件不存在或无权访问，请重新上传'] });
    }
  }
  return fileIds.map((fid) => ({ cosFileId: fid }));
}

export function createOpenMediaPack(deps: CreateOpenMediaPackDeps): SystemCapabilityPack {
  const imageTool: ToolSpec<typeof MediaGenerateImageInputSchema> = {
    name: 'media_generate_image',
    displayName: '生成营销图片',
    description: '根据画面描述（可选参考图）异步生成高清营销图片或商品海报，自动转存至商家私有素材库',
    parameters: MediaGenerateImageInputSchema,
    requiredPermission: 'content.generate',
    isReadOnly: false,
    isWriteExternal: true,
    hitlLevel: 'L1_AUTO',
    executionMode: 'ASYNC_HANDS',
    billingOwnership: 'DOWNSTREAM_SERVICE',
    recoveryPolicy: 'VERIFY_BEFORE_RETRY',
    defaultTimeoutMs: 900_000,
    async verifyHandler(ctx, input) {
      return mapHandsQueryToVerifyResult(
        await deps.handsDispatcher.queryExecution(ctx, input.executionId),
      );
    },
    async resolveDynamicQuotaEstimate(ctx, rawArgs) {
      const parsed = MediaGenerateImageInputSchema.safeParse(rawArgs);
      return estimateMediaQuotaAndCheck(deps, ctx, {
        mediaKind: 'image',
        n: parsed.success ? parsed.data.n : 1,
        quality: parsed.success ? parsed.data.quality : 'standard',
      });
    },
    async beforeHitlGuard(ctx, args) {
      await assertPromptCompliant(deps.complianceGuard, ctx, 'prompt', args.prompt);
    },
    async execute(ctx, args, _signal, execCtx): Promise<AsyncHandsDispatchMarker> {
      if (!execCtx?.executionId || !execCtx.turnId) {
        throw AppError.of({
          code: 'SYS_INTERNAL_ERROR',
          httpStatus: 500,
          message: '缺少异步执行上下文，无法提交图片生成任务',
        });
      }
      const referenceImages = await resolveTenantReferenceImages(
        deps.fileQueryPort,
        ctx,
        args.referenceFileIds,
      );
      const dispatchRes = await deps.handsDispatcher.dispatchExecution(ctx, {
        executionId: execCtx.executionId,
        turnId: execCtx.turnId,
        toolName: 'media_generate_image',
        args: {
          mediaKind: 'image',
          prompt: args.prompt,
          ...(args.negativePrompt ? { negativePrompt: args.negativePrompt } : {}),
          aspectRatio: args.aspectRatio,
          quality: args.quality,
          n: args.n,
          ...(referenceImages.length > 0 ? { referenceImages } : {}),
        },
        timeoutMs: 900_000,
      });
      return {
        __asyncDispatched: true,
        externalJobId: dispatchRes.externalJobId,
        billingHoldId: null,
        timeoutMs: dispatchRes.timeoutMs,
        evidenceRefs: dispatchRes.evidenceRefs,
        a2uiCard: buildMediaGeneratingCard({
          executionId: execCtx.executionId,
          mediaKind: 'image',
          promptSummary: args.prompt,
          aspectRatio: args.aspectRatio,
        }),
      };
    },
  };

  const speechTool: ToolSpec<typeof MediaGenerateSpeechInputSchema> = {
    name: 'media_generate_speech',
    displayName: '合成口播语音',
    description: '将营销口播文案或播报脚本异步合成为自然语音音频文件，自动转存至商家私有素材库',
    parameters: MediaGenerateSpeechInputSchema,
    requiredPermission: 'content.generate',
    isReadOnly: false,
    isWriteExternal: true,
    hitlLevel: 'L1_AUTO',
    executionMode: 'ASYNC_HANDS',
    billingOwnership: 'DOWNSTREAM_SERVICE',
    recoveryPolicy: 'VERIFY_BEFORE_RETRY',
    defaultTimeoutMs: 900_000,
    async verifyHandler(ctx, input) {
      return mapHandsQueryToVerifyResult(
        await deps.handsDispatcher.queryExecution(ctx, input.executionId),
      );
    },
    async resolveDynamicQuotaEstimate(ctx, rawArgs) {
      const parsed = MediaGenerateSpeechInputSchema.safeParse(rawArgs);
      return estimateMediaQuotaAndCheck(deps, ctx, {
        mediaKind: 'speech',
        text: parsed.success ? parsed.data.text : 'a'.repeat(100),
      });
    },
    async beforeHitlGuard(ctx, args) {
      await assertPromptCompliant(deps.complianceGuard, ctx, 'text', args.text);
    },
    async execute(ctx, args, _signal, execCtx): Promise<AsyncHandsDispatchMarker> {
      if (!execCtx?.executionId || !execCtx.turnId) {
        throw AppError.of({
          code: 'SYS_INTERNAL_ERROR',
          httpStatus: 500,
          message: '缺少异步执行上下文，无法提交语音合成任务',
        });
      }
      const dispatchRes = await deps.handsDispatcher.dispatchExecution(ctx, {
        executionId: execCtx.executionId,
        turnId: execCtx.turnId,
        toolName: 'media_generate_speech',
        args: {
          mediaKind: 'tts',
          text: args.text,
          ...(args.voiceId ? { voiceId: args.voiceId } : {}),
          speed: args.speed,
          format: args.format,
        },
        timeoutMs: 900_000,
      });
      return {
        __asyncDispatched: true,
        externalJobId: dispatchRes.externalJobId,
        billingHoldId: null,
        timeoutMs: dispatchRes.timeoutMs,
        evidenceRefs: dispatchRes.evidenceRefs,
        a2uiCard: buildMediaGeneratingCard({
          executionId: execCtx.executionId,
          mediaKind: 'speech',
          promptSummary: args.text,
        }),
      };
    },
  };

  const videoTool: ToolSpec<typeof MediaGenerateVideoInputSchema> = {
    name: 'media_generate_video',
    displayName: '生成营销短视频',
    description: '根据画面描述与时长/清晰度参数异步生成营销短视频（高额积分消耗，派发前需商家原位确认）',
    parameters: MediaGenerateVideoInputSchema,
    requiredPermission: 'content.generate',
    isReadOnly: false,
    isWriteExternal: true,
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'media.generate_video',
    executionMode: 'ASYNC_HANDS',
    billingOwnership: 'DOWNSTREAM_SERVICE',
    recoveryPolicy: 'VERIFY_BEFORE_RETRY',
    defaultTimeoutMs: 1_800_000,
    async verifyHandler(ctx, input) {
      return mapHandsQueryToVerifyResult(
        await deps.handsDispatcher.queryExecution(ctx, input.executionId),
      );
    },
    async resolveDynamicQuotaEstimate(ctx, rawArgs) {
      const parsed = MediaGenerateVideoInputSchema.safeParse(rawArgs);
      return estimateMediaQuotaAndCheck(deps, ctx, {
        mediaKind: 'video',
        durationSeconds: parsed.success ? parsed.data.durationSeconds : 5,
        resolution: parsed.success ? parsed.data.resolution : '720p',
        generateAudio: parsed.success ? parsed.data.generateAudio : false,
      });
    },
    async beforeHitlGuard(ctx, args) {
      await assertPromptCompliant(deps.complianceGuard, ctx, 'prompt', args.prompt);
    },
    async execute(ctx, args, _signal, execCtx): Promise<AsyncHandsDispatchMarker> {
      if (!execCtx?.executionId || !execCtx.turnId) {
        throw AppError.of({
          code: 'SYS_INTERNAL_ERROR',
          httpStatus: 500,
          message: '缺少异步执行上下文，无法提交视频生成任务',
        });
      }
      const firstFrameRefs = args.firstFrameFileId
        ? await resolveTenantReferenceImages(deps.fileQueryPort, ctx, [args.firstFrameFileId])
        : [];
      const dispatchRes = await deps.handsDispatcher.dispatchExecution(ctx, {
        executionId: execCtx.executionId,
        turnId: execCtx.turnId,
        toolName: 'media_generate_video',
        args: {
          mediaKind: 'video',
          prompt: args.prompt,
          aspectRatio: args.aspectRatio,
          durationSeconds: args.durationSeconds,
          resolution: args.resolution,
          generateAudio: args.generateAudio,
          ...(firstFrameRefs[0] ? { firstFrame: firstFrameRefs[0] } : {}),
        },
        timeoutMs: 1_800_000,
      });

      const approvalId = execCtx.approvedHitlContext?.approvalId;
      const patch: MediaGenerationCardPatch = {
        status: 'GENERATING',
        executionId: execCtx.executionId,
      };
      return {
        __asyncDispatched: true,
        externalJobId: dispatchRes.externalJobId,
        billingHoldId: null,
        timeoutMs: dispatchRes.timeoutMs,
        evidenceRefs: dispatchRes.evidenceRefs,
        ...(approvalId
          ? {
              cardStateUpdate: {
                cardKind: 'media_generation',
                refId: approvalId,
                status: 'GENERATING',
                mediaPatch: patch,
              },
            }
          : {
              a2uiCard: buildMediaGeneratingCard({
                executionId: execCtx.executionId,
                mediaKind: 'video',
                promptSummary: args.prompt,
                aspectRatio: args.aspectRatio,
                durationSeconds: args.durationSeconds,
                resolution: args.resolution,
              }),
            }),
      };
    },
  };

  return {
    packCode: 'open_media',
    displayName: 'AIGC 异步媒资生成',
    description: '异步生成营销图片、口播语音与短视频并自动转存至商家私有素材库',
    executionMode: 'async_hands',
    preload: false,
    requiredPermissions: ['workspace.chat', 'content.generate'],
    minPlanCode: OPEN_MEDIA_MIN_PLAN,
    usageGuide:
      '当商家需要生成营销图片、口播配音或短视频时调用 system_pack_load 加载本能力包。图片与语音自动异步派发，短视频需商家原位确认后派发。',
    tools: [imageTool, speechTool, videoTool],
  };
}

/** 构造 L2 生视频自定义 HITL 确认卡构建器（复用同一动态估价逻辑） */
export function createOpenMediaCardBuilders(
  deps: Pick<CreateOpenMediaPackDeps, 'modelRuntime' | 'pricingService' | 'creditQueryPort'>,
): ReadonlyArray<readonly [string, HitlCustomCardBuilder]> {
  const videoBuilder: HitlCustomCardBuilder = async (ctx, input) => {
    const parsed = MediaGenerateVideoInputSchema.safeParse(input.args);
    const prompt = parsed.success ? parsed.data.prompt : String(input.args['prompt'] ?? '营销短视频生成');
    const aspectRatio = parsed.success ? parsed.data.aspectRatio : '9:16';
    const durationSeconds = parsed.success ? parsed.data.durationSeconds : 5;
    const resolution = parsed.success ? parsed.data.resolution : '720p';
    const generateAudio = parsed.success ? parsed.data.generateAudio : false;

    const est = await estimateMediaQuotaAndCheck(deps, ctx, {
      mediaKind: 'video',
      durationSeconds,
      resolution,
      generateAudio,
    });

    return buildMediaConfirmCard({
      approvalId: input.approvalId,
      mediaKind: 'video',
      promptSummary: prompt,
      aspectRatio,
      durationSeconds,
      resolution,
      estimatedPoints: est.estimatedPoints ?? input.estimatedCreditPoints,
    });
  };

  return [['media_generate_video', videoBuilder]];
}
