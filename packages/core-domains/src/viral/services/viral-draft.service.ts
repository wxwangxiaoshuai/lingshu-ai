import {
  AppError,
  IdFactory,
  assertPermission,
  type AssetId,
  type FeedViralTaskBody,
  type GenerateViralDraftsBody,
  type RenderViralDraftBody,
  type StoreId,
  type TenantContext,
  type UpdateViralDraftBody,
  type ViralDraftId,
  type ViralRenderJobId,
  type ViralTaskId,
} from '@lingshu/shared';
import { viralRepository, wecomChannelEntryRepository, withTenantTransaction, type TenantTx } from '@lingshu/db';
import { checkCrossPlatformDifferentiation } from '../domain/differentiation.js';
import { computeContentSnapshotHash } from '../domain/snapshot-hash.js';
import type { ViralCoreDeps } from '../ports.js';

const ESTIMATED_FEED_DECONSTRUCT_POINTS = 10;
const ESTIMATED_GENERATE_DRAFT_POINTS = 15;
const ESTIMATED_RENDER_POINTS = 30;

const VIRAL_PLATFORM_LABELS: Record<string, string> = {
  douyin: '抖音',
  xiaohongshu: '小红书',
  wechat_channels: '视频号',
};

/** 联动重算同任务下所有非纯脚本草稿的跨平台差异化门禁（BR-16 / P1-5：剥离平台中文名与引流暗号） */
async function recalculateTaskDiffCheckInTx(
  tx: TenantTx,
  tenantId: TenantContext['tenantId'],
  taskId: ViralTaskId,
): Promise<void> {
  const siblings = await viralRepository.listDraftsByTask(tx, tenantId, taskId);
  const comparable = siblings
    .filter((d) => d.contentFormat !== 'SPOKEN_SCRIPT')
    .map((d) => {
      const hook = (d.attributionHookJson ?? {}) as { token?: string };
      const platformLabel = VIRAL_PLATFORM_LABELS[d.platform] ?? d.platform;
      const stripTokens = [
        d.platform,
        platformLabel,
        ...d.hashtagsJson,
        ...(hook.token ? [hook.token] : []),
      ];
      return {
        draftId: d.id,
        platform: d.platform,
        sections: d.sectionsJson,
        stripTokens,
      };
    });
  if (comparable.length < 2) return;
  const diffRes = checkCrossPlatformDifferentiation(comparable);
  const blockedSet = new Set<string>();
  const reasonByDraft = new Map<string, string>();
  if (!diffRes.ok) {
    for (const c of diffRes.conflicts) {
      blockedSet.add(c.a);
      blockedSet.add(c.b);
      reasonByDraft.set(c.a, c.reason);
      reasonByDraft.set(c.b, c.reason);
    }
  }
  await viralRepository.updateDraftDiffBatch(
    tx,
    tenantId,
    comparable.map((c) => ({
      draftId: c.draftId as ViralDraftId,
      status: blockedSet.has(c.draftId) ? 'BLOCKED' : 'PASS',
      summary: reasonByDraft.get(c.draftId) ?? null,
    })),
  );
}

function resolveScopedStoreId(ctx: TenantContext, requestedStoreId?: StoreId | null): StoreId {
  if (ctx.role === 'tenant_owner') {
    const resolved = requestedStoreId ?? ctx.storeId;
    if (!resolved) throw AppError.forbidden('请先指定所属门店');
    return resolved;
  }
  if (!ctx.storeId) throw AppError.forbidden('当前账号缺少归属门店');
  if (requestedStoreId && requestedStoreId !== ctx.storeId) {
    throw AppError.forbidden('不可跨门店操作其他门店任务');
  }
  return ctx.storeId;
}

function extractAssetIdsFromStoryboard(storyboard: readonly Record<string, unknown>[]): AssetId[] {
  const ids: AssetId[] = [];
  for (const seg of storyboard) {
    if (typeof seg.assetId === 'string' && seg.assetId.startsWith('ast_')) {
      ids.push(seg.assetId as AssetId);
    }
  }
  return [...new Set(ids)];
}

/** 931 投喂拆解、成稿与改稿编排服务（最前置余额预检、0 积分 980 复检、差异化联动重算与旧审批作废） */
export function createViralDraftService(deps: ViralCoreDeps) {
  return {
    /** POST /tasks/feed：最前置只读余额预检 -> 创建任务并落盘拆解结构 */
    async feedAndDeconstruct(ctx: TenantContext, body: FeedViralTaskBody) {
      assertPermission(ctx, 'content.generate');
      const storeId = resolveScopedStoreId(ctx, body.storeId);

      // 1. 本地输入校验（避免无效输入消耗算力）
      if (body.inputType === 'MANUAL_LINK' && !body.referenceLink?.trim()) {
        throw AppError.validation({ referenceLink: ['请填写有效的爆款作品链接'] });
      }
      if (body.inputType === 'MANUAL_IMAGE' && (!body.imageFileIds || body.imageFileIds.length === 0)) {
        throw AppError.validation({ imageFileIds: ['请至少上传 1 张参考截图'] });
      }
      if (body.inputType === 'MANUAL_TEXT' && !body.referenceText?.trim()) {
        throw AppError.validation({ referenceText: ['请粘贴参考口播或图文正文'] });
      }

      // 2. 最前置只读余额预检（动态读 pricing_meters.viral.deconstruct，零外调、零抓取、零 Hold，AC-03/16）
      const requiredFeedPoints = deps.creditSettlement?.estimatePoints
        ? await deps.creditSettlement.estimatePoints(ctx, { meterKey: 'viral.deconstruct', quantity: 1 })
        : ESTIMATED_FEED_DECONSTRUCT_POINTS;
      if (requiredFeedPoints > 0) {
        const availablePoints = await deps.creditGate.getSpendablePoints(ctx);
        if (availablePoints < requiredFeedPoints) {
          throw AppError.of({
            code: 'BILLING_INSUFFICIENT_CREDITS',
            httpStatus: 402,
            message: `当前可用积分不足（本次拆解预计需 ${requiredFeedPoints} 积分，可用 ${availablePoints} 积分）`,
          });
        }
      }

      // 3. 985 积分预冻结（PLATFORM_ABSORBED 时 holdId 为 null，全链路包裹在 try/catch + holdHandled 防泄漏防双释放）
      const hold =
        requiredFeedPoints > 0 && deps.creditSettlement
          ? await deps.creditSettlement.reserveHold(ctx, {
              meterKey: 'viral.deconstruct',
              estimatedPoints: requiredFeedPoints,
              quantity: 1,
              idempotencyKey: `viral_feed_hold:${body.idempotencyKey}`,
            })
          : null;

      let holdHandled = false;
      try {
        const taskId = IdFactory.viralTask();
        const rawSnippet = (body.referenceText ?? body.referenceLink ?? '').trim();
        let aiDeconstructFailed = false;
        const aiDeconstruct = deps.contentAi?.deconstructReference
          ? await deps.contentAi
              .deconstructReference(ctx, {
                inputType: body.inputType,
                referenceLink: body.referenceLink,
                referenceText: body.referenceText,
                imageFileIds: body.imageFileIds,
              })
              .catch(() => {
                aiDeconstructFailed = true;
                return null;
              })
          : null;
        const title =
          aiDeconstruct?.title ||
          (body.inputType === 'MANUAL_LINK'
            ? `爆款链接拆解 · ${(body.referenceLink ?? '').slice(0, 36)}`
            : body.inputType === 'MANUAL_IMAGE'
              ? `截图灵感拆解（${body.imageFileIds?.length ?? 0} 张）`
              : `口播拆解 · ${(body.referenceText ?? '').slice(0, 28)}`);

        const task = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          await deps.actorVerifier.assertActorAndTenantActiveInTx(tx, ctx, storeId, ['content.generate']);
          const created = await viralRepository.createTask(tx, ctx.tenantId, {
            id: taskId,
            storeId,
            sourceType: body.inputType,
            radarItemId: body.radarItemId ?? null,
            geneId: body.geneId ?? null,
            title,
            inputPayloadJson: {
              inputType: body.inputType,
              hasLink: Boolean(body.referenceLink),
              referenceLink: body.referenceLink ?? null,
              imageCount: body.imageFileIds?.length ?? 0,
              textLength: body.referenceText?.length ?? 0,
              textPreview: (aiDeconstruct?.fetchedPreview ?? rawSnippet).slice(0, 120),
            },
            deconstructJson: {
              hookType:
                aiDeconstruct?.hookType ??
                (rawSnippet.includes('避坑') || rawSnippet.includes('别再') ? '痛点反差钩子' : '场景对比钩子'),
              recommendedFormat:
                aiDeconstruct?.recommendedFormat ?? (body.inputType === 'MANUAL_IMAGE' ? 'IMAGE_NOTE' : 'LIGHT_VIDEO'),
              rhythmSegments: aiDeconstruct?.rhythmSegments
                ? [...aiDeconstruct.rhythmSegments]
                : [
                    `前 3 秒抛出核心话题：${rawSnippet.slice(0, 24) || title}`,
                    '中段展示真实门店实拍画面与透明标准证据',
                    '结尾给出可核验到店福利或私信暗号钩子',
                  ],
            },
            status: 'DRAFTING',
            createdBy: ctx.userId,
          });
          if (body.radarItemId) {
            await viralRepository.updateRadarStatus(tx, ctx.tenantId, body.radarItemId, 'CONVERTED');
          }
          return created;
        });

        if (hold?.holdId && deps.creditSettlement) {
          if (aiDeconstructFailed) {
            // 配置了外部 AI 但调用失败降级兜底：释放 Hold（0 扣分），严禁吞错扣全额
            await deps.creditSettlement.releaseHold(ctx, {
              holdId: hold.holdId,
              reason: 'AI_DECONSTRUCT_FAILED',
            });
          } else {
            await deps.creditSettlement.settleHold(ctx, {
              holdId: hold.holdId,
              actualPoints: requiredFeedPoints,
              quantity: 1,
              idempotencyKey: `viral_feed_settle:${body.idempotencyKey}`,
            });
          }
          holdHandled = true;
        }
        return task;
      } catch (err) {
        if (!holdHandled && hold?.holdId && deps.creditSettlement) {
          holdHandled = true;
          await deps.creditSettlement
            .releaseHold(ctx, { holdId: hold.holdId, reason: 'FEED_FAILED' })
            .catch(() => {});
        }
        throw err;
      }
    },

    /** POST /tasks/:id/generate：最前置余额预检 -> 978 Hold -> 生成多平台差异化草稿 + 980 初检 + BR-16 差异化校验 */
    async generateDrafts(ctx: TenantContext, taskId: ViralTaskId, body: GenerateViralDraftsBody) {
      assertPermission(ctx, 'content.generate');
      const requiredGenPoints = deps.creditSettlement?.estimatePoints
        ? await deps.creditSettlement.estimatePoints(ctx, { meterKey: 'viral.draft_generate', quantity: 1 })
        : ESTIMATED_GENERATE_DRAFT_POINTS;
      if (requiredGenPoints > 0) {
        const availablePoints = await deps.creditGate.getSpendablePoints(ctx);
        if (availablePoints < requiredGenPoints) {
          throw AppError.of({
            code: 'BILLING_INSUFFICIENT_CREDITS',
            httpStatus: 402,
            message: `当前可用积分不足（本次生成预计需 ${requiredGenPoints} 积分，可用 ${availablePoints} 积分）`,
          });
        }
      }

      const hold =
        requiredGenPoints > 0 && deps.creditSettlement
          ? await deps.creditSettlement.reserveHold(ctx, {
              meterKey: 'viral.draft_generate',
              estimatedPoints: requiredGenPoints,
              quantity: 1,
              idempotencyKey: `viral_gen_hold:${body.idempotencyKey}`,
            })
          : null;

      let holdHandled = false;
      try {
        // 事务 1（短只读）：查任务、撤权校验与选材，绝不把外部 LLM / 合规网络 I/O 放进 PG 事务
        const { task, storeId, candidateAssetIds } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const foundTask = await viralRepository.findTaskById(tx, ctx.tenantId, taskId);
          if (!foundTask) throw AppError.notFound('追爆任务不存在');
          const scopedStoreId = resolveScopedStoreId(ctx, foundTask.storeId as StoreId);
          await deps.actorVerifier.assertActorAndTenantActiveInTx(tx, ctx, scopedStoreId, ['content.generate']);
          const candidateAssets = deps.assets.pickCandidateAssets
            ? await deps.assets
                .pickCandidateAssets(tx, ctx.tenantId, { storeId: scopedStoreId, limit: 6, kind: 'ANY' })
                .catch(() => [])
            : [];
          return {
            task: foundTask,
            storeId: scopedStoreId,
            candidateAssetIds: candidateAssets.map((a) => a.id),
          };
        });

        // 事务外：执行多平台 AI 草稿生成与 980 合规初检
        let aiAttemptCount = 0;
        let aiSuccessCount = 0;
        const preparedDrafts: Array<{
          readonly platform: (typeof body.platforms)[number];
          readonly format: (typeof body.formats)[number];
          readonly title: string;
          readonly bodyText: string;
          readonly sections: { opening: string; body: string; cta: string };
          readonly hashtags: string[];
          readonly storyboard: Array<{
            segmentId: string;
            order: number;
            timeRangeLabel: string;
            assetId: (typeof candidateAssetIds)[number] | null;
            spokenText: string;
          }>;
          readonly contentHash: string;
          readonly complianceStatus: 'PASS' | 'WARNING' | 'BLOCKED';
          readonly complianceHits: readonly { readonly field: string; readonly matchedText: string; readonly severity: string }[];
        }> = [];

        for (let idx = 0; idx < body.platforms.length; idx += 1) {
          const platform = body.platforms[idx]!;
          const format = body.formats[Math.min(idx, body.formats.length - 1)]!;
          let aiGenerated: Awaited<ReturnType<NonNullable<NonNullable<ViralCoreDeps['contentAi']>['generatePlatformDraft']>>> | null = null;
          if (deps.contentAi?.generatePlatformDraft) {
            aiAttemptCount += 1;
            aiGenerated = await deps.contentAi
              .generatePlatformDraft(ctx, {
                taskTitle: task.title,
                deconstructJson: (task.deconstructJson ?? {}) as Record<string, unknown>,
                platform,
                contentFormat: format,
                candidateAssetIds,
              })
              .then((res) => {
                if (res) aiSuccessCount += 1;
                return res;
              })
              .catch(() => null);
          }
          const sections =
            aiGenerated?.sections ??
            (platform === 'xiaohongshu'
              ? {
                  opening: `实测避坑清单：${task.title.slice(0, 14)}选店前先看这 3 个细节`,
                  body: `整理了门店近期真实接待记录与公开价目对照，全程透明无隐形加项并附带实拍环境。`,
                  cta: `收藏本篇笔记，私信回复暗号领取本周体验权益`,
                }
              : platform === 'wechat_channels'
                ? {
                    opening: `老客复购推荐：${task.title.slice(0, 14)}为什么大家认准这家门店`,
                    body: `真实记录从到店评估到交付全过程，用公开流程与口碑案例帮同城客户少走弯路。`,
                    cta: `转发给身边有需要的朋友，评论区留言即可预约体验`,
                  }
                : {
                    opening: `别再盲目比价了，30 秒带你直击门店真实交付现场`,
                    body: `镜头直拍技师操作流程与材料溯源，透明标准一眼看清，适合同城首次到店体验。`,
                    cta: `点击下方定位或评论区留言预约本周到店名额`,
                  });
          const platformLabel = VIRAL_PLATFORM_LABELS[platform] ?? platform;
          const title =
            aiGenerated?.title ??
            `${task.title.slice(0, 22)} · ${platformLabel}${format === 'IMAGE_NOTE' ? '图文版' : '短视频版'}`;
          const hashtags = aiGenerated?.hashtags ? [...aiGenerated.hashtags] : ['#同城好店', '#真实实拍'];
          const bodyText = `${sections.opening}\n${sections.body}\n${sections.cta}`;
          const compliance = await deps.compliance.checkFields(ctx, { title, bodyText });
          const storyboard =
            format === 'LIGHT_VIDEO'
              ? [
                  { segmentId: 'seg_1', order: 1, timeRangeLabel: '0-5s', assetId: candidateAssetIds[0] ?? null, spokenText: sections.opening },
                  { segmentId: 'seg_2', order: 2, timeRangeLabel: '5-20s', assetId: candidateAssetIds[1] ?? candidateAssetIds[0] ?? null, spokenText: sections.body },
                  { segmentId: 'seg_3', order: 3, timeRangeLabel: '20-30s', assetId: candidateAssetIds[2] ?? candidateAssetIds[0] ?? null, spokenText: sections.cta },
                ]
              : [];
          const contentHash = computeContentSnapshotHash({
            title,
            bodyText,
            sections,
            hashtags,
            storyboard,
            videoPack: { lightVideoPath: 'PHOTO_KEN_BURNS', voiceId: 'voice_female_warm', bgmId: 'bgm_rhythm', subtitleStyle: 'sub_clean_stroke' },
          });
          preparedDrafts.push({
            platform,
            format,
            title,
            bodyText,
            sections,
            hashtags,
            storyboard,
            contentHash,
            complianceStatus: compliance.status,
            complianceHits: compliance.hits,
          });
        }

        // 事务 2（短写事务）：二次校验任务仍存在且操作者未撤权后落库
        const result = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const latestTask = await viralRepository.findTaskById(tx, ctx.tenantId, taskId);
          if (!latestTask) throw AppError.notFound('追爆任务不存在');
          await deps.actorVerifier.assertActorAndTenantActiveInTx(tx, ctx, storeId, ['content.generate']);

          for (const item of preparedDrafts) {
            await viralRepository.upsertDraft(tx, ctx.tenantId, {
              id: IdFactory.viralDraft(),
              storeId,
              taskId,
              platform: item.platform,
              contentFormat: item.format,
              version: 1,
              contentSnapshotHash: item.contentHash,
              title: item.title,
              bodyText: item.bodyText,
              sectionsJson: item.sections,
              hashtagsJson: item.hashtags,
              scriptText: item.bodyText,
              storyboardJson: item.storyboard,
              videoPackJson: { lightVideoPath: 'PHOTO_KEN_BURNS', voiceId: 'voice_female_warm', bgmId: 'bgm_rhythm', subtitleStyle: 'sub_clean_stroke' },
              attributionSourceObjectId: IdFactory.viralWork(),
              attributionHookJson: { type: body.attributionHookType, token: `LS-${taskId.slice(-6).toUpperCase()}` },
              complianceStatus: item.complianceStatus,
              complianceResultJson: { hits: item.complianceHits },
              diffCheckStatus: 'PASS',
              diffSummary: null,
            });
          }

          // P1-5：生成阶段即执行跨平台差异化校验（不写死 PASS）
          await recalculateTaskDiffCheckInTx(tx, ctx.tenantId, taskId);
          const refreshedDrafts = await viralRepository.listDraftsByTask(tx, ctx.tenantId, taskId);
          await viralRepository.updateTask(tx, ctx.tenantId, taskId, { status: 'READY' });
          return { taskId, drafts: refreshedDrafts };
        });

        const allAiFailed = aiAttemptCount > 0 && aiSuccessCount === 0;
        if (hold?.holdId && deps.creditSettlement) {
          if (allAiFailed) {
            await deps.creditSettlement.releaseHold(ctx, {
              holdId: hold.holdId,
              reason: 'AI_GENERATE_FAILED',
            });
          } else {
            await deps.creditSettlement.settleHold(ctx, {
              holdId: hold.holdId,
              actualPoints: requiredGenPoints,
              quantity: 1,
              idempotencyKey: `viral_gen_settle:${body.idempotencyKey}`,
            });
          }
          holdHandled = true;
        }
        return result;
      } catch (err) {
        if (!holdHandled && hold?.holdId && deps.creditSettlement) {
          holdHandled = true;
          await deps.creditSettlement
            .releaseHold(ctx, { holdId: hold.holdId, reason: 'GENERATE_FAILED' })
            .catch(() => {});
        }
        throw err;
      }
    },

    /**
     * PUT /drafts/:draftId：
     * - 乐观锁 expectedVersion 防并发覆写
     * - 0 积分 980 合规复检 + 同任务跨平台差异化联动重算（BR-16 / AC-33）
     * - 纯口播脚本修改零副作用；非纯脚本修改同事务作废旧审批、取消未发排期并系统上下文释放 932 引用
     */
    async updateDraft(ctx: TenantContext, draftId: ViralDraftId, body: UpdateViralDraftBody) {
      assertPermission(ctx, 'content.generate');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const draft = await viralRepository.lockDraftForUpdate(tx, ctx.tenantId, draftId);
        if (!draft) throw AppError.notFound('追爆草稿不存在');
        const storeId = resolveScopedStoreId(ctx, draft.storeId as StoreId);
        await deps.actorVerifier.assertActorAndTenantActiveInTx(tx, ctx, storeId, ['content.generate']);

        if (draft.version !== body.expectedVersion) {
          throw AppError.conflict('草稿已被其他成员更新，请刷新后重试');
        }

        const nextTitle = body.title ?? draft.title;
        const nextSections = body.sections ?? draft.sectionsJson;
        const nextBodyText =
          body.bodyText ?? (body.sections ? `${nextSections.opening}\n${nextSections.body}\n${nextSections.cta}` : draft.bodyText);
        const nextHashtags = body.hashtags ?? draft.hashtagsJson;
        const nextScript = body.scriptText ?? draft.scriptText;
        const nextStoryboard = (body.storyboard ?? draft.storyboardJson) as Array<Record<string, unknown>>;
        const nextVideoPack = (body.videoPack ?? draft.videoPackJson) as Record<string, unknown>;

        // CHG-02 / P1-3：931 追爆绑定 930 专属暗号归因（硬禁止向公域正文写入微信二维码或外链）
        let nextAttributionHookJson: Record<string, unknown> | undefined;
        if (body.wecomChannelEntryId !== undefined) {
          if (body.wecomChannelEntryId === null) {
            nextAttributionHookJson = { type: 'NONE' };
          } else {
            const entry = await wecomChannelEntryRepository.findById(
              tx,
              ctx.tenantId,
              body.wecomChannelEntryId,
            );
            if (!entry || !entry.isEnabled) {
              throw AppError.validation({ wecomChannelEntryId: ['所选企微私域入口不存在或已停用'] });
            }
            if (!entry.secretCode) {
              throw AppError.validation({
                wecomChannelEntryId: ['931 公域追爆仅允许绑定已配置专属暗号的企微入口，禁止挂载二维码或外链'],
              });
            }
            nextAttributionHookJson = {
              type: 'SECRET_CODE',
              token: entry.secretCode,
              wecomChannelEntryId: entry.id,
            };
          }
        }

        // 0 积分 980 合规复检
        const compliance = await deps.compliance.checkFields(ctx, {
          title: nextTitle,
          bodyText: nextBodyText,
          scriptText: nextScript,
        });

        const isPureSpokenScriptOnly =
          draft.contentFormat === 'SPOKEN_SCRIPT' &&
          body.title === undefined &&
          body.bodyText === undefined &&
          body.sections === undefined &&
          body.storyboard === undefined &&
          body.videoPack === undefined;

        const nextVersion = isPureSpokenScriptOnly ? draft.version : draft.version + 1;
        const nextContentHash = isPureSpokenScriptOnly
          ? draft.contentSnapshotHash
          : computeContentSnapshotHash({
              title: nextTitle,
              bodyText: nextBodyText,
              sections: nextSections,
              hashtags: nextHashtags,
              storyboard: nextStoryboard as never,
              videoPack: nextVideoPack as never,
            });

        const updated = await viralRepository.updateDraftWithVersion(tx, ctx.tenantId, draftId, draft.version, {
          version: nextVersion,
          contentSnapshotHash: nextContentHash,
          title: nextTitle,
          bodyText: nextBodyText,
          sectionsJson: nextSections,
          hashtagsJson: nextHashtags,
          scriptText: nextScript,
          storyboardJson: nextStoryboard,
          videoPackJson: nextVideoPack,
          ...(nextAttributionHookJson ? { attributionHookJson: nextAttributionHookJson } : {}),
          complianceStatus: compliance.status,
          complianceResultJson: { hits: compliance.hits },
        });
        if (!updated) throw AppError.conflict('草稿版本冲突，请刷新重试');

        // 联动重算同任务下所有非纯脚本草稿的跨平台差异化门禁（BR-16 / P1-5）
        await recalculateTaskDiffCheckInTx(tx, ctx.tenantId, draft.taskId as ViralTaskId);

        // 非纯脚本改稿：同事务作废旧审批、取消未发排期、释放素材占位与体验预占（AC-17/27）
        if (!isPureSpokenScriptOnly) {
          await viralRepository.supersedePendingApprovalsForDraft(tx, ctx.tenantId, draftId);
          const cancelledItems = await viralRepository.cancelScheduledItemsForDraft(tx, ctx.tenantId, draftId);
          const assetIds = extractAssetIdsFromStoryboard(draft.storyboardJson);
          for (const item of cancelledItems) {
            await viralRepository.releaseAssetReservations(tx, ctx.tenantId, item.id as never, 'RELEASED');
            await viralRepository.updateTrialLedgerStatus(tx, ctx.tenantId, item.id as never, 'RELEASED');
            if (assetIds.length > 0) {
              await deps.assets.syncAssetReferencesSystemInTx(
                tx,
                ctx.tenantId,
                assetIds.map((assetId) => ({
                  idempotencyKey: `vpub_rel:${item.id}:${assetId}:2`,
                  assetId,
                  refType: 'VIRAL_PUBLISH',
                  refId: item.id,
                  displayName: draft.title.slice(0, 60),
                  active: false,
                  sequence: 2,
                })),
              );
            }
          }
        }

        return viralRepository.findDraftById(tx, ctx.tenantId, draftId);
      });
    },

    /** POST /tasks/:id/deconstruct/retry：最前置余额预检 -> 独立幂等 Hold -> 事务外 AI 重拆 -> 短事务落库并结算/释冻 */
    async retryDeconstructTask(
      ctx: TenantContext,
      taskId: ViralTaskId,
      opts?: { readonly idempotencyKey?: string },
    ) {
      assertPermission(ctx, 'content.generate');
      // 1. 短只读事务：校验任务归属与操作者撤权
      const { found, storeId } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const row = await viralRepository.findTaskById(tx, ctx.tenantId, taskId);
        if (!row) throw AppError.notFound('追爆任务不存在');
        const scopedStoreId = resolveScopedStoreId(ctx, row.storeId as StoreId);
        await deps.actorVerifier.assertActorAndTenantActiveInTx(tx, ctx, scopedStoreId, ['content.generate']);
        return { found: row, storeId: scopedStoreId };
      });

      // 2. 最前置只读余额预检（动态读 pricing_meters.viral.deconstruct，防零积分重试套利）
      const requiredPoints = deps.creditSettlement?.estimatePoints
        ? await deps.creditSettlement.estimatePoints(ctx, { meterKey: 'viral.deconstruct', quantity: 1 })
        : ESTIMATED_FEED_DECONSTRUCT_POINTS;
      if (requiredPoints > 0) {
        const availablePoints = await deps.creditGate.getSpendablePoints(ctx);
        if (availablePoints < requiredPoints) {
          throw AppError.of({
            code: 'BILLING_INSUFFICIENT_CREDITS',
            httpStatus: 402,
            message: `当前可用积分不足（本次重新拆解预计需 ${requiredPoints} 积分，可用 ${availablePoints} 积分）`,
          });
        }
      }

      // 3. 每次重试生成独立 attemptKey（支持同一任务多次重试，亦支持显式透传 Idempotency-Key）
      const attemptKey = opts?.idempotencyKey?.trim() || IdFactory.trace();
      const hold =
        requiredPoints > 0 && deps.creditSettlement
          ? await deps.creditSettlement.reserveHold(ctx, {
              meterKey: 'viral.deconstruct',
              estimatedPoints: requiredPoints,
              quantity: 1,
              idempotencyKey: `viral_retry_hold:${taskId}:${attemptKey}`,
            })
          : null;

      let holdHandled = false;
      try {
        const inputPayload = (found.inputPayloadJson ?? {}) as {
          inputType?: 'MANUAL_LINK' | 'MANUAL_IMAGE' | 'MANUAL_TEXT';
          referenceLink?: string;
          textPreview?: string;
        };
        let aiFailed = false;
        const aiDeconstruct = deps.contentAi?.deconstructReference
          ? await deps.contentAi
              .deconstructReference(ctx, {
                inputType: inputPayload.inputType ?? 'MANUAL_TEXT',
                referenceLink: inputPayload.referenceLink ?? undefined,
                referenceText: inputPayload.textPreview ?? found.title,
              })
              .catch(() => {
                aiFailed = true;
                return null;
              })
          : null;

        if (aiFailed) {
          if (hold?.holdId && deps.creditSettlement) {
            await deps.creditSettlement.releaseHold(ctx, {
              holdId: hold.holdId,
              reason: 'AI_RETRY_DECONSTRUCT_FAILED',
            });
            holdHandled = true;
          }
          // AI 拆解失败：保持原任务状态不变且 0 扣分
          return found;
        }

        const updated = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const latest = await viralRepository.findTaskById(tx, ctx.tenantId, taskId);
          if (!latest) throw AppError.notFound('追爆任务不存在');
          await deps.actorVerifier.assertActorAndTenantActiveInTx(tx, ctx, storeId, ['content.generate']);
          return viralRepository.updateTask(tx, ctx.tenantId, taskId, {
            status: 'DRAFTING',
            ...(aiDeconstruct
              ? {
                  deconstructJson: {
                    hookType: aiDeconstruct.hookType,
                    recommendedFormat: aiDeconstruct.recommendedFormat,
                    rhythmSegments: [...aiDeconstruct.rhythmSegments],
                  },
                }
              : {}),
          });
        });

        if (hold?.holdId && deps.creditSettlement) {
          await deps.creditSettlement.settleHold(ctx, {
            holdId: hold.holdId,
            actualPoints: requiredPoints,
            quantity: 1,
            idempotencyKey: `viral_retry_settle:${taskId}:${attemptKey}`,
          });
          holdHandled = true;
        }
        return updated;
      } catch (err) {
        if (!holdHandled && hold?.holdId && deps.creditSettlement) {
          holdHandled = true;
          await deps.creditSettlement
            .releaseHold(ctx, { holdId: hold.holdId, reason: 'RETRY_DECONSTRUCT_FAILED' })
            .catch(() => {});
        }
        throw err;
      }
    },

    /**
     * POST /drafts/:draftId/render：下沉至 Service（R2-P1-3 + R2-P1-4）
     * - 最前置余额预检 -> 事务内 DB 撤权/归属/版本/60s 校验 -> (tenant_id, idempotency_key) 复用已有 renderJobId 防共享 Hold 竞态
     */
    async prepareRenderJob(
      ctx: TenantContext,
      draftId: ViralDraftId,
      body: RenderViralDraftBody,
      reserveRenderHold?: (
        c: TenantContext,
        input: { readonly estimatedPoints: number; readonly quantity?: number; readonly idempotencyKey: string },
      ) => Promise<{ readonly holdId: string | null }>,
    ) {
      assertPermission(ctx, 'content.generate');
      // 1. 幂等重放优先查库复用既有 renderJobId，避免重复创建 Hold 或重复入队
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const foundDraft = await viralRepository.findDraftById(tx, ctx.tenantId, draftId);
        if (!foundDraft) throw AppError.notFound('追爆草稿不存在');
        const storeId = resolveScopedStoreId(ctx, foundDraft.storeId as StoreId);
        await deps.actorVerifier.assertActorAndTenantActiveInTx(tx, ctx, storeId, ['content.generate']);
        const prev = await viralRepository.findRenderJobByIdempotencyKey(tx, ctx.tenantId, body.idempotencyKey);
        return { draft: foundDraft, prev };
      });
      if (existing.prev) {
        // 幂等键只能重放同一草稿同一版本的渲染请求，防止跨草稿/跨门店串用他人任务与 Hold
        if (existing.prev.draftId !== draftId || existing.prev.draftVersion !== body.expectedVersion) {
          throw AppError.conflict('该幂等键已用于其他渲染请求，请更换后重试');
        }
        return { job: existing.prev, draft: existing.draft, created: false as const };
      }

      // 2. 最前置只读余额预检（动态读 pricing_meters.viral.video_render，AC-05/16）
      const requiredRenderPoints = deps.creditSettlement?.estimatePoints
        ? await deps.creditSettlement.estimatePoints(ctx, {
            meterKey: 'viral.video_render',
            quantity: ESTIMATED_RENDER_POINTS,
          })
        : ESTIMATED_RENDER_POINTS;
      if (requiredRenderPoints > 0) {
        const available = await deps.creditGate.getSpendablePoints(ctx);
        if (available < requiredRenderPoints) {
          throw AppError.of({
            code: 'BILLING_INSUFFICIENT_CREDITS',
            httpStatus: 402,
            message: `当前可用积分不足（本次轻量成片预计需 ${requiredRenderPoints} 积分，可用 ${available} 积分）`,
          });
        }
      }

      const draft = existing.draft;
      if (draft.version !== body.expectedVersion) {
        throw AppError.conflict('草稿已更新版本，请刷新后再合成视频');
      }
      if (draft.contentFormat !== 'LIGHT_VIDEO') {
        throw AppError.conflict('仅轻量短视频草稿支持一键合成');
      }
      const totalEstSec = draft.storyboardJson.reduce(
        (sum, seg) => sum + (typeof seg.durationSec === 'number' ? seg.durationSec : 10),
        0,
      );
      if (totalEstSec > 60) {
        throw AppError.validation({ storyboard: ['分镜总时长不可超过 60 秒'] });
      }

      // 3. 985 预冻结 Hold（PLATFORM_ABSORBED 时跳过预冻结且初始 settlementStatus 置 SETTLED）
      const hold =
        requiredRenderPoints <= 0
          ? null
          : reserveRenderHold
            ? await reserveRenderHold(ctx, {
                estimatedPoints: requiredRenderPoints,
                quantity: ESTIMATED_RENDER_POINTS,
                idempotencyKey: `viral_render_hold:${body.idempotencyKey}`,
              })
            : deps.creditSettlement
              ? await deps.creditSettlement.reserveHold(ctx, {
                  meterKey: 'viral.video_render',
                  estimatedPoints: requiredRenderPoints,
                  quantity: ESTIMATED_RENDER_POINTS,
                  idempotencyKey: `viral_render_hold:${body.idempotencyKey}`,
                })
              : null;

      const renderJobId = IdFactory.viralRenderJob();
      const videoPack = (draft.videoPackJson ?? {}) as {
        lightVideoPath?: 'PHOTO_KEN_BURNS' | 'CLIPS_MONTAGE' | 'TALKING_HEAD_WRAP';
      };
      try {
        const { job, created } = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          viralRepository.createRenderJobIdempotent(tx, ctx.tenantId, {
            id: renderJobId,
            storeId: draft.storeId,
            draftId: draft.id,
            draftVersion: draft.version,
            lightVideoPath: videoPack.lightVideoPath ?? 'PHOTO_KEN_BURNS',
            status: 'QUEUED',
            holdId: hold?.holdId ?? null,
            settlementStatus: hold?.holdId ? 'PENDING' : 'SETTLED',
            idempotencyKey: body.idempotencyKey,
          }),
        );
        // 并发竞争命中既有记录且未绑定本次新建 Hold 时，安全释放多余 Hold
        if (!created && hold?.holdId && job.holdId !== hold.holdId && deps.creditSettlement) {
          await deps.creditSettlement
            .releaseHold(ctx, { holdId: hold.holdId, reason: 'IDEMPOTENT_REPLAY_DUPLICATE_HOLD' })
            .catch(() => {});
        }
        return { job, draft, created };
      } catch (err) {
        if (hold?.holdId && deps.creditSettlement) {
          // 释放前复查 DB：区分“确认未绑定”与“查库失败状态未知”，查库失败绝不 forceCancel 以防误伤并发获胜者 Hold
          let lookupOk = true;
          const winner = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            viralRepository.findRenderJobByIdempotencyKey(tx, ctx.tenantId, body.idempotencyKey),
          ).catch(() => {
            lookupOk = false;
            return null;
          });
          if (lookupOk && (!winner || winner.holdId !== hold.holdId)) {
            await deps.creditSettlement
              .releaseHold(ctx, { holdId: hold.holdId, reason: 'RENDER_JOB_PERSIST_FAILED' })
              .catch(() => {});
          }
        }
        throw err;
      }
    },

    /** POST /render-jobs/:jobId/cancel：下沉至 Service 补齐事务内 DB 实时撤权校验（R2-P1-3） */
    async cancelRenderJob(ctx: TenantContext, jobId: ViralRenderJobId) {
      assertPermission(ctx, 'content.generate');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const job = await viralRepository.findRenderJobById(tx, ctx.tenantId, jobId);
        if (!job) throw AppError.notFound('渲染任务不存在');
        const storeId = resolveScopedStoreId(ctx, job.storeId as StoreId);
        await deps.actorVerifier.assertActorAndTenantActiveInTx(tx, ctx, storeId, ['content.generate']);
        if (job.status !== 'QUEUED' && job.status !== 'RUNNING') {
          throw AppError.conflict('渲染任务已结束，无法取消');
        }
        return viralRepository.updateRenderJob(tx, ctx.tenantId, jobId, {
          status: 'CANCELLED',
          finishedAt: new Date(),
        });
      });
    },
  };
}
