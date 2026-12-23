import type { DistributedLockPort } from '@lingshu/redis';
import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  wecomActionJobRepository,
  wecomChannelEntryRepository,
  wecomConnectionRepository,
  wecomIdentityRepository,
  wecomMessageRepository,
  wecomSessionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  IdFactory,
  JOB_QUEUES,
  matchHandoffTerms,
  RedisKeys,
  WECOM_STANDARD_COPY,
  type JobQueuePort,
  type Logger,
  type PlanCode,
  type TenantContext,
  type WecomMessageId,
  type WecomSessionId,
} from '@lingshu/shared';
import type { MeteringService } from '../../catalog-pricing/metering.service.js';
import type { EstimateAndHoldResult } from '../../catalog-pricing/domain/catalog-pricing.types.js';
import type {
  WecomAssetSearchPort,
  WecomGatewayPort,
  WecomKbSearchPort,
  WecomModelPort,
  WecomModelUsageResult,
} from '../ports.js';
import { transcodeAmrToWavSafely, type AmrTranscodeDeps } from './wecom-audio-transcoder.js';
import { checkAndRewriteWecomReply, type WecomComplianceGuardPort } from './wecom-compliance.helper.js';
import type { createWecomConnectionService } from './wecom-connection.service.js';
import type { createWecomHandoffMuteService } from './wecom-handoff-mute.service.js';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_AMR_BYTES = 2 * 1024 * 1024;
const MAX_MEDIA_PER_BATCH = 3;

export interface WecomSessionHostDeps {
  readonly db: LingShuDb;
  readonly redis: { get(key: string): Promise<string | null> };
  readonly lock?: DistributedLockPort;
  readonly gateway: WecomGatewayPort;
  readonly connectionService: ReturnType<typeof createWecomConnectionService>;
  readonly handoffMuteService: ReturnType<typeof createWecomHandoffMuteService>;
  readonly meteringService: Pick<MeteringService, 'estimateAndHold' | 'settleAggregatedCommit' | 'releaseHold'>;
  readonly complianceGuard: WecomComplianceGuardPort;
  readonly modelPort: WecomModelPort;
  readonly kbSearchPort?: WecomKbSearchPort;
  readonly assetSearchPort?: WecomAssetSearchPort;
  readonly jobQueue: JobQueuePort;
  readonly getTenantPlanCode: (ctx: TenantContext) => Promise<PlanCode>;
  readonly transcoderDeps?: AmrTranscodeDeps;
  readonly logger: Logger;
}

/**
 * 微信客服 3 秒防抖 AI 自动承接核心服务（FR-04 / P0-1 / P0-3 / P0-5 / P1-1）：
 * - 防抖序号二次校验 + 短事务复核 muteVersion 与 5 条上限，彻底防抢话/双发；
 * - 首次调 956 前走 MeteringService.estimateAndHold(wecom.kf_reply, allowOverdraft, 50)，子调用全挂 AGGREGATE_TO_PARENT；
 * - 终态 settleAggregatedCommit(capOverdraftAtLimit=true) 守恒第三会计恒等式并释放 WAIT_SETTLE ENRICH 任务。
 */
export function createWecomSessionHostService(deps: WecomSessionHostDeps) {
  async function sendGuardedText(
    ctx: TenantContext,
    input: {
      readonly sessionId: WecomSessionId;
      readonly expectedSeq: number;
      readonly expectedMuteVersion: number;
      readonly messageIdsToMark: readonly WecomMessageId[];
      readonly openKfId: string;
      readonly toExternalUserId: string;
      readonly text: string;
      readonly citations?: Array<{ kind: 'KB' | 'ASSET'; id: string; title: string }>;
      readonly registerEnrichJob?: boolean;
      readonly attachmentAsset?: { readonly assetId: string; readonly title: string; readonly storageKey: string } | null;
    },
  ): Promise<boolean> {
    const debounceKey = RedisKeys.tenant(ctx.tenantId, 'wecom', `debounce:${input.sessionId}`);
    if (Number((await deps.redis.get(debounceKey)) ?? '0') !== input.expectedSeq) {
      return false;
    }

    // P1-5：复用会话状态短锁防止与 origin=5 并发抢话
    const sessionLease = deps.lock
      ? await deps.lock.acquire({
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:session-state:${input.sessionId}` },
          ttlMs: 10_000,
        })
      : null;
    if (deps.lock && !sessionLease) return false;

    try {
      const pre = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const sess = await wecomSessionRepository.findById(tx, ctx.tenantId, input.sessionId);
        if (!sess) return null;
        const isMuted = sess.mutedUntil !== null && sess.mutedUntil > new Date();
        if (
          sess.hostState !== 'AI_HOSTED' ||
          isMuted ||
          sess.muteVersion !== input.expectedMuteVersion ||
          sess.windowSentCount >= 5
        ) {
          return null;
        }
        const connCtx = await deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
        return connCtx ? { sess, connCtx } : null;
      });
      if (!pre) return false;

      try {
        await deps.gateway.sendKfMessage(ctx.tenantId, pre.connCtx.connection.id, pre.connCtx.creds, {
          openKfId: input.openKfId,
          toExternalUserId: input.toExternalUserId,
          msgType: 'text',
          content: input.text,
        });
      } catch (err) {
        // P0-5：外发结果未知时不抛出重试（队列 attempts=1），仅打告警日志
        deps.logger.error(
          { traceId: ctx.traceId, tenantId: ctx.tenantId, sessionId: input.sessionId, err },
          'external_send_unknown: kf/send_msg 外发异常，禁止自动重试防双发',
        );
        return false;
      }

      const now = new Date();
      const recorded = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const ok = await wecomSessionRepository.recordAiOutboundAtomically(tx, ctx.tenantId, {
          sessionId: input.sessionId,
          expectedMuteVersion: input.expectedMuteVersion,
          preview: input.text,
          now,
        });
        if (!ok) return false;
        await wecomMessageRepository.insertIdempotent(tx, ctx.tenantId, {
          sessionId: input.sessionId,
          origin: 99,
          direction: 'OUTBOUND',
          msgType: 'text',
          contentText: input.text,
          aiCitationsJson: input.citations ?? null,
          sentAt: now,
        });
        await wecomMessageRepository.markRepliedByDebounceSeq(
          tx,
          ctx.tenantId,
          input.messageIdsToMark,
          input.expectedSeq,
        );
        if (input.registerEnrichJob) {
          await wecomActionJobRepository.createOrGet(tx, ctx.tenantId, {
            connectionId: pre.sess.connectionId,
            storeId: pre.sess.storeId,
            subjectId: input.sessionId,
            kind: 'ENRICH',
            sourceSeq: input.expectedSeq,
            idempotencyKey: `enrich:${input.sessionId}:${input.expectedSeq}`,
            status: 'WAIT_SETTLE',
            nextRunAt: now,
          });
        }
        return true;
      });
      if (!recorded) return false;

      // P0-3 / P1-10：若窗口余量充足（发送文本后已发 < 4）且命中 932 门店实拍图，best-effort 附发实拍图
      if (input.attachmentAsset && deps.assetSearchPort && pre.sess.windowSentCount + 1 < 4) {
        try {
          const downloaded = await deps.assetSearchPort.downloadAssetBuffer(input.attachmentAsset.storageKey);
          const uploaded = await deps.gateway.uploadTempMedia(
            ctx.tenantId,
            pre.connCtx.connection.id,
            pre.connCtx.creds,
            { type: 'image', buffer: downloaded.buffer, filename: downloaded.filename },
          );
          await deps.gateway.sendKfMessage(ctx.tenantId, pre.connCtx.connection.id, pre.connCtx.creds, {
            openKfId: input.openKfId,
            toExternalUserId: input.toExternalUserId,
            msgType: 'image',
            mediaId: uploaded.mediaId,
          });
          await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            await wecomSessionRepository.recordAiOutboundAtomically(tx, ctx.tenantId, {
              sessionId: input.sessionId,
              expectedMuteVersion: input.expectedMuteVersion,
              preview: `[实拍图:${input.attachmentAsset!.title}]`,
              now: new Date(),
            });
            await wecomMessageRepository.insertIdempotent(tx, ctx.tenantId, {
              sessionId: input.sessionId,
              origin: 99,
              direction: 'OUTBOUND',
              msgType: 'image',
              contentText: `[实拍图:${input.attachmentAsset!.title}]`,
              aiCitationsJson: [{ kind: 'ASSET', id: input.attachmentAsset!.assetId, title: input.attachmentAsset!.title }],
              sentAt: new Date(),
            });
          });
        } catch (err) {
          deps.logger.warn({ traceId: ctx.traceId, sessionId: input.sessionId, err }, '932 门店实拍图附发失败，已忽略');
        }
      }

      return true;
    } finally {
      await sessionLease?.release().catch(() => undefined);
    }
  }

  return {
    async handleDebouncedKfReply(
      ctx: TenantContext,
      job: { readonly sessionId: WecomSessionId; readonly expectedSeq: number },
    ): Promise<void> {
      const debounceKey = RedisKeys.tenant(ctx.tenantId, 'wecom', `debounce:${job.sessionId}`);
      if (Number((await deps.redis.get(debounceKey)) ?? '0') !== job.expectedSeq) return;

      const snapshot = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const session = await wecomSessionRepository.lockById(tx, ctx.tenantId, job.sessionId);
        if (!session) return null;
        const isMuted = session.mutedUntil !== null && session.mutedUntil > new Date();
        if (session.hostState !== 'AI_HOSTED' || isMuted) return null;
        const pending = await wecomMessageRepository.listUnrepliedCustomerMessages(tx, ctx.tenantId, job.sessionId, 10);
        if (pending.length === 0) return null;
        const connCtx = await deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
        const kf = session.kfAccountId
          ? await wecomConnectionRepository.findKfAccountById(tx, ctx.tenantId, session.kfAccountId)
          : null;
        const identity = await wecomIdentityRepository.findById(tx, ctx.tenantId, session.contactIdentityId);
        const history = await wecomMessageRepository.listBySession(tx, ctx.tenantId, job.sessionId, 20);
        if (!connCtx || !kf || !identity?.kfExternalUserId) return null;
        return { session, pending, connCtx, kf, identity, history };
      });
      if (!snapshot) return;

      const msgIds = snapshot.pending.map((m) => m.id);
      const customKeywords = snapshot.connCtx.connection.customHandoffKeywordsJson;

      // 1. 0 积分前置分类：纯文本 L0/自定义词、非支持类型、本地 .amr 沙箱转码
      const plainTexts: string[] = [];
      const wavBuffers: Buffer[] = [];
      const images: Array<{ buffer: Buffer; mimeType: string }> = [];
      let unsupportedCount = 0;

      let mediaHandledCount = 0;

      for (const m of snapshot.pending) {
        if (m.msgType === 'text') {
          plainTexts.push(m.contentText);
        } else if (m.msgType === 'voice') {
          if (mediaHandledCount >= MAX_MEDIA_PER_BATCH) continue;
          const mediaId = (m.mediaMetaJson as { mediaId?: string } | null)?.mediaId;
          if (!mediaId) {
            unsupportedCount += 1;
            continue;
          }
          mediaHandledCount += 1;
          try {
            const dl = await deps.gateway.downloadMedia(
              ctx.tenantId,
              snapshot.connCtx.connection.id,
              snapshot.connCtx.creds,
              { mediaId, maxBytes: MAX_AMR_BYTES },
            );
            const tr = await transcodeAmrToWavSafely(deps.transcoderDeps ?? {}, { amrBuffer: dl.buffer });
            if (tr.ok) wavBuffers.push(tr.wavBuffer);
            else unsupportedCount += 1;
          } catch {
            unsupportedCount += 1;
          }
        } else if (m.msgType === 'image') {
          if (mediaHandledCount >= MAX_MEDIA_PER_BATCH) continue;
          const mediaId = (m.mediaMetaJson as { mediaId?: string } | null)?.mediaId;
          if (!mediaId) {
            unsupportedCount += 1;
            continue;
          }
          mediaHandledCount += 1;
          try {
            const dl = await deps.gateway.downloadMedia(
              ctx.tenantId,
              snapshot.connCtx.connection.id,
              snapshot.connCtx.creds,
              { mediaId, maxBytes: MAX_IMAGE_BYTES },
            );
            images.push({ buffer: dl.buffer, mimeType: dl.contentType });
          } catch {
            unsupportedCount += 1;
          }
        } else {
          unsupportedCount += 1;
        }
      }

      const combinedPlain = plainTexts.join('\n').trim();
      if (!combinedPlain && wavBuffers.length === 0 && images.length === 0 && unsupportedCount > 0) {
        await sendGuardedText(ctx, {
          sessionId: snapshot.session.id,
          expectedSeq: job.expectedSeq,
          expectedMuteVersion: snapshot.session.muteVersion,
          messageIdsToMark: msgIds,
          openKfId: snapshot.kf.openKfId,
          toExternalUserId: snapshot.identity.kfExternalUserId!,
          text: WECOM_STANDARD_COPY.COPY_06_UNSUPPORTED_MEDIA_FALLBACK,
        });
        return;
      }

      if (combinedPlain) {
        const l0Hits = matchHandoffTerms(combinedPlain, customKeywords);
        if (l0Hits.length > 0) {
          await deps.handoffMuteService.triggerHandoffToHuman(ctx, {
            sessionId: snapshot.session.id,
            reason: `客户消息命中转人工关键词「${l0Hits[0]!.term}」`,
            triggerSource: 'KEYWORD_L0',
          });
          return;
        }
      }

      // 2. 首次调 956 前最前置父 Hold（P1-1：透支态多模态照常放行）
      const planCode = await deps.getTenantPlanCode(ctx);
      const ent = getWecomPlanEntitlements(planCode);
      const parentBizKey = `wecom:kf-reply:${snapshot.session.id}:${job.expectedSeq}`;
      let hold: EstimateAndHoldResult;
      try {
        hold = await deps.meteringService.estimateAndHold(ctx, {
          meterKey: 'wecom.kf_reply',
          estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 + wavBuffers.length + images.length },
          idempotencyKey: parentBizKey,
          allowOverdraft: ent.allowEmergencyOverdraft,
          overdraftLimitPoints: ent.emergencyOverdraftLimitPoints,
          ttlSeconds: 180,
        });
      } catch {
        await deps.handoffMuteService.triggerHandoffToHuman(ctx, {
          sessionId: snapshot.session.id,
          reason: '算力余额触及私域应急底线或账户受限，已转人工接管',
          triggerSource: 'CREDIT_EXHAUSTED',
        });
        return;
      }

      const billingContext = {
        mode: 'AGGREGATE_TO_PARENT' as const,
        parentBizKey,
        parentHoldId: hold.holdId,
      };
      const usages: WecomModelUsageResult[] = [];

      const settleAll = async () => {
        const totalPoints = usages.reduce((s, u) => s + u.points, 0);
        const totalCost = usages.reduce((s, u) => s + u.costCnyMicros, 0);
        await deps.meteringService.settleAggregatedCommit(ctx, {
          holdId: hold.holdId,
          actualPoints: totalPoints,
          costCnyMicros: totalCost,
          capOverdraftAtLimit: true,
          breakdown: usages.map((u) => ({
            invocationId: u.invocationId,
            modelKey: u.modelKey,
            capabilityFamily: u.capabilityFamily,
            points: u.points,
            costCnyMicros: u.costCnyMicros,
          })),
        });
      };

      try {
        const parts: string[] = [];
        if (combinedPlain) parts.push(combinedPlain);

        for (const wav of wavBuffers) {
          const res = await deps.modelPort.transcribeSpeech(ctx, { wavBuffer: wav, billingContext });
          usages.push(res.usage);
          if (res.text.trim()) parts.push(`[语音转文字] ${res.text.trim()}`);
        }
        for (const img of images) {
          const res = await deps.modelPort.describeImage(ctx, {
            imageBuffer: img.buffer,
            mimeType: img.mimeType,
            billingContext,
          });
          usages.push(res.usage);
          if (res.text.trim()) parts.push(`[图片内容] ${res.text.trim()}`);
        }

        const mergedCustomerText = parts.join('\n').trim();
        const postMediaL0 = matchHandoffTerms(mergedCustomerText, customKeywords);
        if (postMediaL0.length > 0) {
          await deps.handoffMuteService.triggerHandoffToHuman(ctx, {
            sessionId: snapshot.session.id,
            reason: `语音/图片内容命中转人工关键词「${postMediaL0[0]!.term}」`,
            triggerSource: 'KEYWORD_L0',
          });
          await settleAll();
          return;
        }

        // 并行召回 976 KB 与 932 系统只读素材（P0-3 / FR-04）
        const [kbHits, assetHits] = await Promise.all([
          deps.kbSearchPort
            ? deps.kbSearchPort
                .search(ctx, { query: mergedCustomerText, storeId: snapshot.session.storeId, topK: 3 })
                .catch(() => [])
            : Promise.resolve([]),
          deps.assetSearchPort
            ? deps.assetSearchPort
                .searchStorePhotos(ctx, { storeId: snapshot.session.storeId, query: mergedCustomerText, limit: 2 })
                .catch(() => [])
            : Promise.resolve([]),
        ]);

        const kbContext = kbHits.map((k) => `【${k.title}】${k.content}`).join('\n');
        const assetHint =
          assetHits.length > 0
            ? `\n可参考门店实拍素材：${assetHits.map((a) => a.title).join('、')}`
            : '';
        const historyTurns = snapshot.history
          .filter((h) => h.origin === 3 || h.origin === 99)
          .slice(-10)
          .map((h) => ({
            role: (h.origin === 3 ? 'user' : 'assistant') as 'user' | 'assistant',
            content: h.contentText,
          }));

        const llmRes = await deps.modelPort.generateKfReply(ctx, {
          systemPrompt: `你是门店专业私域 AI 接待助手，请礼貌、准确、简洁地回复客户咨询。${kbContext ? `\n参考知识：\n${kbContext}` : ''}${assetHint}`,
          history: historyTurns,
          customerMessage: mergedCustomerText,
          billingContext,
        });
        usages.push(llmRes.usage);

        if (llmRes.needsHandoff) {
          await deps.handoffMuteService.triggerHandoffToHuman(ctx, {
            sessionId: snapshot.session.id,
            reason: llmRes.handoffReason ?? 'AI 评估需专属顾问人工跟进',
            triggerSource: 'AI_OR_COMPLIANCE',
            suggestedReplyText: llmRes.suggestedReplyForHuman ?? null,
          });
          await settleAll();
          return;
        }

        // P1-10：第 4 条回复临近 5 条上限时，若门店有启用中的顾问好友活码，顺势引导添加顾问企微
        let draftReply = llmRes.replyText;
        if (snapshot.session.windowSentCount === 3) {
          const contactWays = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomChannelEntryRepository.list(tx, ctx.tenantId, {
              connectionId: snapshot.session.connectionId,
              entryType: 'CONTACT_WAY',
              storeIds: [snapshot.session.storeId],
              enabledOnly: true,
            }),
          );
          const cw = contactWays[0];
          if (cw?.qrCodeUrl) {
            draftReply = `${draftReply}\n\n如需持续一对一沟通，您也可以添加门店专属顾问企业微信：${cw.qrCodeUrl}`;
          }
        }

        const compRes = await checkAndRewriteWecomReply(deps.complianceGuard, ctx, {
          draftText: draftReply,
          isFirstTurn: !snapshot.session.aiDisclosureSent,
          aiDisclosureAlreadySent: snapshot.session.aiDisclosureSent,
        });
        if (compRes.action === 'HANDOFF') {
          await deps.handoffMuteService.triggerHandoffToHuman(ctx, {
            sessionId: snapshot.session.id,
            reason: compRes.reason,
            triggerSource: 'AI_OR_COMPLIANCE',
          });
          await settleAll();
          return;
        }

        const citations: Array<{ kind: 'KB' | 'ASSET'; id: string; title: string }> = [
          ...kbHits.map((k) => ({ kind: 'KB' as const, id: k.chunkId, title: k.title })),
          ...assetHits.slice(0, 1).map((a) => ({ kind: 'ASSET' as const, id: a.assetId, title: a.title })),
        ];

        const sentOk = await sendGuardedText(ctx, {
          sessionId: snapshot.session.id,
          expectedSeq: job.expectedSeq,
          expectedMuteVersion: snapshot.session.muteVersion,
          messageIdsToMark: msgIds,
          openKfId: snapshot.kf.openKfId,
          toExternalUserId: snapshot.identity.kfExternalUserId!,
          text: compRes.finalText,
          citations,
          registerEnrichJob: true,
          attachmentAsset: assetHits[0] ?? null,
        });

        await settleAll();

        // 结算成功后唤醒 ENRICH 持久任务入队（R3-01）
        if (sentOk) {
          const woken = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            wecomActionJobRepository.wakeBySubject(tx, ctx.tenantId, {
              connectionId: snapshot.session.connectionId,
              subjectId: snapshot.session.id,
              kind: 'ENRICH',
              fromStatus: 'WAIT_SETTLE',
              sourceSeq: job.expectedSeq,
            }),
          );
          for (const w of woken) {
            await deps.jobQueue.enqueue(
              JOB_QUEUES.ASYNC_WORKLOAD,
              ASYNC_WORKLOAD_JOB_NAMES.WECOM_LEAD_ENRICH_AND_TAG,
              {
                traceId: ctx.traceId,
                tenantId: ctx.tenantId,
                idempotencyKey: `wecom:enrich:${w.id}`,
                deliveryId: IdFactory.trace(),
                triggerSource: 'event',
                payload: { actionJobId: w.id },
              },
              { attempts: 2 },
            );
          }
        }
      } catch (err) {
        if (usages.length > 0) {
          await settleAll().catch(() => undefined);
        } else {
          await deps.meteringService.releaseHold(ctx, { holdId: hold.holdId, failureReason: 'wecom_kf_reply_error' }).catch(() => undefined);
        }
        throw err;
      }
    },
  };
}
