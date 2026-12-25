import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  storeRepository,
  subscriptionRepository,
  wecomChannelEntryRepository,
  wecomConnectionRepository,
  wecomGroupRepository,
  wecomIdentityRepository,
  withTenantTransaction,
  type LingShuDb,
  type WecomGroupWelcomeAttachment,
} from '@lingshu/db';
import type { DistributedLockPort, RedisHandle } from '@lingshu/redis';
import {
  AppError,
  assertPermission,
  ASYNC_WORKLOAD_JOB_NAMES,
  IdFactory,
  JOB_QUEUES,
  RedisKeys,
  type AssetId,
  type JobQueuePort,
  type LeadId,
  type Logger,
  type StoreId,
  type TenantContext,
  type WecomGroupHealthStatus,
  type WecomGroupWelcomeTemplateId,
} from '@lingshu/shared';
import type { MeteringService } from '../../catalog-pricing/metering.service.js';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import type { LeadSidebarPort } from '../../lead/lead-sidebar.port.js';
import type { WecomAssetSearchPort, WecomGatewayPort, WecomModelPort } from '../ports.js';
import type { WecomComplianceGuardPort } from './wecom-compliance.helper.js';
import type { createWecomConnectionService } from './wecom-connection.service.js';
import { assertWecomNurtureCreditOrThrow } from './wecom-credit-precheck.helper.js';
import type { createWecomIdentityService } from './wecom-identity.service.js';
import type { WecomBrandCardPort } from './wecom-sidebar-copilot.service.js';

export interface WecomGroupServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly lock: DistributedLockPort;
  readonly gateway: WecomGatewayPort;
  readonly connectionService: ReturnType<typeof createWecomConnectionService>;
  readonly identityService: ReturnType<typeof createWecomIdentityService>;
  readonly leadSidebarPort: LeadSidebarPort;
  readonly creditQuery: CreditQueryPort;
  readonly meteringService: MeteringService;
  readonly modelPort: WecomModelPort;
  readonly complianceGuard: WecomComplianceGuardPort;
  readonly assetSearchPort: WecomAssetSearchPort;
  readonly brandCardPort?: WecomBrandCardPort;
  readonly jobQueue?: JobQueuePort;
  readonly geoPublicBaseUrl?: string;
  readonly logger: Logger;
}

export function createWecomGroupService(deps: WecomGroupServiceDeps) {
  function assertGroupWritePermission(ctx: TenantContext, storeId: StoreId | null): void {
    assertPermission(ctx, 'connector.manage');
    if (ctx.role !== 'tenant_owner' && storeId && ctx.storeId && ctx.storeId !== storeId) {
      throw AppError.forbidden('仅允许管理本门店的客户群与入群欢迎语');
    }
  }

  return {
    /**
     * 单群同步与成员 diff 强归因（R2-P2-6 / R3-P1-2）：
     * - 批量 upsert 群成员并处理退群重入与空数组退群；
     * - 仅对本次新增且 stateCode 非空的外部成员按有界并发 <= 5 统一调用 wecomIdentityService.resolveAndIngestContact(isFriend: false)；
     * - 尾检 group-dirty:{chatId} 时间戳，若同步期间又有新回调且 round < 3，自动闭环重扫防吞事件。
     */
    async executeGroupChatSync(
      ctx: TenantContext,
      input: { readonly chatId: string; readonly round?: number },
    ) {
      const round = input.round ?? 1;
      const syncStartedAt = Date.now();
      return deps.lock.withLock(
        { target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `wecom:group-sync:${input.chatId}` }, ttlMs: 15_000 },
        async () => {
          const connCtx = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId),
          );
          if (!connCtx || !deps.gateway.getGroupChatDetail) return null;

          const detail = await deps.gateway.getGroupChatDetail(
            ctx.tenantId,
            connCtx.connection.id,
            connCtx.creds,
            input.chatId,
          );

          const now = new Date();
          const { group, newlyAddedExternal, ownerStoreId } = await withTenantTransaction(
            deps.db,
            ctx.tenantId,
            async (tx) => {
              const ownerMember = await wecomConnectionRepository.findMemberByWecomUserId(
                tx,
                ctx.tenantId,
                connCtx.connection.id,
                detail.owner,
              );
              const externalCount = detail.members.filter((m) => m.type === 2).length;
              const upsertedGroup = await wecomGroupRepository.upsertGroup(tx, ctx.tenantId, {
                connectionId: connCtx.connection.id,
                chatId: detail.chatId,
                name: detail.name,
                storeId: ownerMember?.storeId ?? null,
                ownerWecomUserId: detail.owner,
                ownerName: ownerMember?.name ?? detail.owner,
                officialStatus: detail.status,
                memberCount: detail.members.length,
                externalMemberCount: externalCount,
                lastSyncedAt: now,
              });

              const memberSync = await wecomGroupRepository.syncGroupMembersBatch(tx, ctx.tenantId, {
                groupId: upsertedGroup.id,
                chatId: detail.chatId,
                members: detail.members.map((m) => ({
                  memberType: m.type,
                  memberUserId: m.userId,
                  unionid: m.unionid ?? null,
                  nickname: m.name || '群成员',
                  joinScene: m.joinScene ?? null,
                  joinTime: new Date((m.joinTime || Math.floor(now.getTime() / 1000)) * 1000),
                  stateCode: m.state ?? null,
                })),
                now,
              });

              const healthStatus: WecomGroupHealthStatus =
                detail.members.length >= 180
                  ? 'NEAR_FULL'
                  : upsertedGroup.healthStatus;

              const finalGroup = await wecomGroupRepository.upsertGroup(tx, ctx.tenantId, {
                connectionId: connCtx.connection.id,
                chatId: detail.chatId,
                name: detail.name,
                storeId: upsertedGroup.storeId ?? ownerMember?.storeId ?? null,
                ownerWecomUserId: detail.owner,
                ownerName: ownerMember?.name ?? detail.owner,
                officialStatus: detail.status,
                memberCount: detail.members.length,
                externalMemberCount: externalCount,
                joins7dCount: memberSync.joins7dCount,
                leaves7dCount: memberSync.leaves7dCount,
                healthStatus,
                lastSyncedAt: now,
              });

              return {
                group: finalGroup,
                newlyAddedExternal: memberSync.newlyAddedExternal,
                ownerStoreId: finalGroup.storeId ?? ownerMember?.storeId ?? null,
              };
            },
          );

          // 仅对本次 diff 新增且带 stateCode 的外部成员按有界并发 <= 5 走身份服务归因入池（isFriend: false，禁误唤醒 TAG）
          const attributed = newlyAddedExternal.filter((m) => Boolean(m.stateCode));
          if (attributed.length > 0) {
            let fallbackStoreId = ownerStoreId;
            if (!fallbackStoreId) {
              const sample = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
                storeRepository.listActiveSample(tx, ctx.tenantId, 1),
              );
              fallbackStoreId = (sample[0]?.id as StoreId | undefined) ?? null;
            }
            const CONCURRENCY = 5;
            for (let i = 0; i < attributed.length; i += CONCURRENCY) {
              const batch = attributed.slice(i, i + CONCURRENCY);
              await Promise.all(
                batch.map(async (m) => {
                  const entry = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
                    wecomChannelEntryRepository.findByStateCode(tx, ctx.tenantId, connCtx.connection.id, m.stateCode!, false),
                  );
                  const targetStoreId = entry?.storeId ?? fallbackStoreId;
                  if (!targetStoreId) return;
                  const ingestCtx: TenantContext = { ...ctx, storeId: targetStoreId };
                  await deps.identityService
                    .resolveAndIngestContact(ingestCtx, {
                      connectionId: connCtx.connection.id,
                      storeId: targetStoreId,
                      channelEntryId: entry?.id ?? null,
                      unionid: m.unionid,
                      contactExternalUserId: m.memberUserId,
                      nickname: m.nickname,
                      isFriend: false,
                      sourceChannel: entry?.sourceChannel ?? 'WECOM_PRIVATE',
                      stateOrSceneCode: m.stateCode,
                      intentTag: entry?.intentTag ?? null,
                      promisedOffer: entry?.promisedOffer ?? null,
                      idempotencyKey: `wecom:group-join:${ctx.tenantId}:${detail.chatId}:${m.memberUserId}`,
                    })
                    .catch((err) =>
                      deps.logger.warn({ err, traceId: ctx.traceId, tenantId: ctx.tenantId, chatId: detail.chatId }, '群成员 diff 归因入池失败'),
                    );
                }),
              );
            }
          }

          // dirty 闭环尾检：若同步期间有新回调且轮次 < 3，重新入队补扫
          const dirtyTsRaw = await deps.redis.get(RedisKeys.wecomGroupDirty(ctx.tenantId, input.chatId));
          if (dirtyTsRaw && Number(dirtyTsRaw) > syncStartedAt && round < 3 && deps.jobQueue) {
            await deps.jobQueue.enqueue(
              JOB_QUEUES.ASYNC_WORKLOAD,
              ASYNC_WORKLOAD_JOB_NAMES.WECOM_GROUP_CHAT_SYNC,
              {
                traceId: ctx.traceId,
                tenantId: ctx.tenantId,
                idempotencyKey: `wecom:group-sync:${input.chatId}:r${round + 1}:${dirtyTsRaw}`,
                deliveryId: IdFactory.trace(),
                triggerSource: 'event',
                payload: { chatId: input.chatId, round: round + 1 },
              },
              { delayMs: 2500, attempts: 3 },
            );
          }
          return group;
        },
      );
    },

    /** 手动全量同步客户群（10 分钟冷却防刷屏） */
    async triggerManualSyncAllGroups(ctx: TenantContext) {
      assertPermission(ctx, 'connector.manage');
      const cdKey = RedisKeys.wecomGroupSyncCooldown(ctx.tenantId);
      const locked = await deps.redis.set(cdKey, '1', 'EX', 600, 'NX');
      if (!locked) {
        throw AppError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 429, message: '客户群同步冷却中，请 10 分钟后再试', retryable: true });
      }
      const connCtx = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId),
      );
      if (!connCtx || !deps.gateway.listGroupChats) {
        throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '请先绑定企业微信连接' });
      }

      let cursor: string | undefined;
      let syncedCount = 0;
      for (let page = 0; page < 10; page++) {
        const res = await deps.gateway.listGroupChats(ctx.tenantId, connCtx.connection.id, connCtx.creds, {
          cursor,
          limit: 100,
        });
        for (const item of res.items) {
          await this.executeGroupChatSync(ctx, { chatId: item.chatId, round: 1 });
          syncedCount += 1;
        }
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
      }
      return { syncedCount };
    },

    async getGroupsOverview(ctx: TenantContext) {
      assertPermission(ctx, 'lead.view');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const conn = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
        if (!conn) return null;
        const storeId = ctx.role !== 'tenant_owner' ? (ctx.storeId ?? null) : null;
        const { items: groups, total } = await wecomGroupRepository.listGroups(tx, ctx.tenantId, {
          connectionId: conn.id,
          storeId,
          page: 1,
          pageSize: 100,
        });
        const totalExternalMembers = groups.reduce((acc, g) => acc + g.externalMemberCount, 0);
        const nearFullOrUrgentCount = groups.filter(
          (g) => g.healthStatus === 'NEAR_FULL' || g.healthStatus === 'URGENT_ROTATE',
        ).length;
        const dormantCount = groups.filter((g) => g.healthStatus === 'DORMANT').length;

        const since7d = new Date(Date.now() - 7 * 86400_000);
        const sinceDateKey = `${since7d.getUTCFullYear()}-${String(since7d.getUTCMonth() + 1).padStart(2, '0')}-${String(since7d.getUTCDate()).padStart(2, '0')}`;
        const stats = await wecomGroupRepository.listOwnerDailyStatsSince(tx, ctx.tenantId, conn.id, sinceDateKey);
        const totalChatStat = stats.reduce((acc, s) => acc + s.chatTotal, 0);
        const activeChatStat = stats.reduce((acc, s) => acc + s.chatHasMsg, 0);
        const activeRatePercent = totalChatStat > 0 ? Math.round((activeChatStat / totalChatStat) * 100) : null;

        return {
          totalGroups: total,
          totalExternalMembers,
          nearFullOrUrgentCount,
          dormantCount,
          activeRatePercent,
          autoGroupHealthEnabled: conn.autoGroupHealthEnabled,
        };
      });
    },

    async listGroups(
      ctx: TenantContext,
      query: { readonly storeId?: StoreId; readonly healthStatus?: WecomGroupHealthStatus; readonly q?: string; readonly page?: number; readonly pageSize?: number },
    ) {
      assertPermission(ctx, 'lead.view');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const conn = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
        if (!conn) return { items: [], total: 0 };
        const storeId = ctx.role !== 'tenant_owner' ? (ctx.storeId ?? null) : (query.storeId ?? null);
        return wecomGroupRepository.listGroups(tx, ctx.tenantId, {
          connectionId: conn.id,
          storeId,
          healthStatus: query.healthStatus,
          q: query.q,
          page: query.page,
          pageSize: query.pageSize,
        });
      });
    },

    async getGroupHighIntent(ctx: TenantContext, chatId: string) {
      assertPermission(ctx, 'lead.view');
      const { connectionId, extMembers, memberNameMap } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const conn = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
          if (!conn) throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '未绑定企微连接' });
          const g = await wecomGroupRepository.findGroupByChatId(tx, ctx.tenantId, conn.id, chatId);
          if (!g) throw AppError.notFound('未找到该客户群');
          if (ctx.role !== 'tenant_owner' && ctx.storeId && g.storeId && g.storeId !== ctx.storeId) {
            throw AppError.forbidden('无权查看其他门店的客户群高意向名单');
          }
          const [extList, staff] = await Promise.all([
            wecomGroupRepository.listActiveGroupMembers(tx, ctx.tenantId, chatId, 2),
            wecomConnectionRepository.listMembers(tx, ctx.tenantId, conn.id),
          ]);
          return {
            connectionId: conn.id,
            extMembers: extList,
            memberNameMap: new Map(staff.map((s) => [s.wecomUserId, s.name])),
          };
        },
      );
      const leads = await deps.leadSidebarPort.batchFindHighIntentByExternalUserIds(
        ctx.tenantId,
        extMembers.map((m) => m.memberUserId),
      );
      const highIntentExtIds = leads
        .map((l) => l.wecomExternalUserId)
        .filter((x): x is string => Boolean(x));
      const idRows =
        highIntentExtIds.length > 0
          ? await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              wecomIdentityRepository.findByContactExternalUserIds(tx, ctx.tenantId, connectionId, highIntentExtIds),
            )
          : [];
      const identities = new Map(
        idRows.filter((i) => Boolean(i.contactExternalUserId)).map((i) => [i.contactExternalUserId!, i]),
      );
      return leads.map((l) => {
        const extId = l.wecomExternalUserId ?? '';
        const idRow = identities.get(extId);
        return {
          leadId: l.id as LeadId,
          customerName: l.customerName,
          intentLevel: l.intentLevel,
          status: l.status,
          isFriend: Boolean(idRow?.isFriend),
          followMemberName: idRow?.followWecomUserId ? (memberNameMap.get(idRow.followWecomUserId) ?? idRow.followWecomUserId) : null,
          promisedOffer: l.promisedOffer,
        };
      });
    },

    async updateGroupStore(ctx: TenantContext, chatId: string, storeId: StoreId | null) {
      if (ctx.role !== 'tenant_owner') {
        throw AppError.forbidden('仅企业主可调整客户群归属门店');
      }
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const conn = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
        if (!conn) throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '未绑定企微连接' });
        if (storeId) {
          const st = await storeRepository.findById(tx, ctx.tenantId, storeId);
          if (!st || st.deletedAt || st.status !== 'ACTIVE') {
            throw AppError.validation({ storeId: ['目标门店不存在或已冻结'] });
          }
        }
        const updated = await wecomGroupRepository.updateGroupStore(tx, ctx.tenantId, conn.id, chatId, storeId);
        if (!updated) throw AppError.notFound('未找到指定客户群');
        return updated;
      });
    },

    // --- 入群欢迎语素材库 CRUD 与 AI 起草 ---

    async listWelcomeTemplates(ctx: TenantContext) {
      assertPermission(ctx, 'lead.view');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const conn = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
        if (!conn) return [];
        const storeId = ctx.role !== 'tenant_owner' ? (ctx.storeId ?? null) : null;
        return wecomGroupRepository.listWelcomeTemplates(tx, ctx.tenantId, conn.id, storeId);
      });
    },

    async upsertWelcomeTemplate(
      ctx: TenantContext,
      input: {
        readonly id?: WecomGroupWelcomeTemplateId;
        readonly storeId?: StoreId | null;
        readonly name: string;
        readonly contentText: string;
        readonly attachment?: WecomGroupWelcomeAttachment | null;
      },
    ) {
      const targetStoreId = ctx.role !== 'tenant_owner' ? (ctx.storeId ?? null) : (input.storeId ?? null);
      assertGroupWritePermission(ctx, targetStoreId);

      const sub = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        subscriptionRepository.findByTenant(tx, ctx.tenantId),
      );
      const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
      if (ent.groupWelcomeScope === 'NONE') {
        throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '体验版不支持配置真实入群欢迎语，请升级套餐', action: 'UPGRADE_PLAN' });
      }

      // 100% 过 980 合规闸门
      const chk = await deps.complianceGuard.checkFields(ctx, {
        text: input.contentText,
        channel: 'WECHAT_PRIVATE',
        scene: 'private_assist',
        aiDisclosureIncluded: true,
      });
      if (chk.decision === 'BLOCK') {
        throw AppError.complianceBlocked('入群欢迎语触发广告法或平台合规拦截，请修改后再保存');
      }

      const pre = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const connCtx = await deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
        if (!connCtx) throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '请先绑定企业微信连接' });
        const existing = input.id
          ? await wecomGroupRepository.findWelcomeTemplateById(tx, ctx.tenantId, input.id)
          : null;
        if (!existing && ent.groupWelcomeScope === 'TEMPLATE_1') {
          const count = await wecomGroupRepository.countWelcomeTemplates(tx, ctx.tenantId, connCtx.connection.id);
          if (count >= 1) {
            throw AppError.of({
              code: 'WECOM_PLAN_REQUIRED',
              httpStatus: 403,
              message: '轻量获客组最多支持配置 1 套入群欢迎语，升级全能增长小队即可解锁多套模板与 AI 起草',
              action: 'UPGRADE_PLAN',
            });
          }
        }
        return { ...connCtx, existing };
      });

      let imageMediaId: string | undefined;
      let linkPayload: { readonly title: string; readonly desc: string; readonly url: string; readonly picurl?: string } | undefined;
      if (input.attachment?.kind === 'ASSET' && deps.assetSearchPort.resolveAssetsForWecomDispatch) {
        const [asset] = await deps.assetSearchPort.resolveAssetsForWecomDispatch(
          ctx,
          ctx.tenantId,
          targetStoreId,
          [input.attachment.assetId],
        );
        if (asset) {
          const buf = await deps.assetSearchPort.downloadAssetBuffer(asset.storageKey, asset.providerCode, asset.mimeType);
          const up = await deps.gateway.uploadTempMedia(ctx.tenantId, pre.connection.id, pre.creds, {
            type: 'image',
            buffer: buf.buffer,
            filename: buf.filename,
            tokenScope: 'app',
          });
          imageMediaId = up.mediaId;
        }
      } else if (input.attachment?.kind === 'BRAND_CARD' && deps.brandCardPort) {
        const card = await deps.brandCardPort.getPublishedBrandCardForWecom(
          ctx,
          input.attachment.storeId,
          deps.geoPublicBaseUrl,
        );
        if (card?.published) {
          linkPayload = { title: card.title, desc: card.desc, url: card.url, picurl: card.picurl };
        }
      }

      let wecomTemplateId = pre.existing?.wecomTemplateId ?? null;
      if (deps.gateway.upsertGroupWelcomeTemplate) {
        const synced = await deps.gateway.upsertGroupWelcomeTemplate(ctx.tenantId, pre.connection.id, pre.creds, {
          templateId: wecomTemplateId,
          text: input.contentText,
          imageMediaId,
          link: linkPayload,
          notify: 1,
        });
        wecomTemplateId = synced.templateId;
      }

      const now = new Date();
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        pre.existing
          ? wecomGroupRepository.updateWelcomeTemplate(tx, ctx.tenantId, pre.existing.id, {
              name: input.name,
              contentText: input.contentText,
              attachmentJson: input.attachment ?? null,
              wecomTemplateId,
              complianceStatus: chk.decision,
              lastNotifiedAt: now,
            })
          : wecomGroupRepository.createWelcomeTemplate(tx, ctx.tenantId, {
              connectionId: pre.connection.id,
              storeId: targetStoreId,
              name: input.name,
              wecomTemplateId,
              contentText: input.contentText,
              attachmentJson: input.attachment ?? null,
              complianceStatus: chk.decision,
              createdByUserId: ctx.userId,
              lastNotifiedAt: now,
            }),
      );
    },

    async aiDraftWelcomeTemplate(
      ctx: TenantContext,
      input: { readonly storeId?: StoreId | null; readonly sceneHint?: string; readonly idempotencyKey: string },
    ) {
      assertPermission(ctx, 'content.generate');
      const sub = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        subscriptionRepository.findByTenant(tx, ctx.tenantId),
      );
      const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
      if (ent.groupWelcomeScope !== 'AI_UNLIMITED') {
        throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '入群欢迎语 AI 起草需升级至全能增长小队', action: 'UPGRADE_PLAN' });
      }
      await assertWecomNurtureCreditOrThrow(deps.creditQuery, ctx, 2);

      const storeName = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const sid = input.storeId ?? ctx.storeId;
        if (!sid) return '门店';
        const st = await storeRepository.findById(tx, ctx.tenantId, sid);
        return st?.name ?? '门店';
      });

      const hold = await deps.meteringService.estimateAndHold(ctx, {
        meterKey: 'wecom.group_welcome_draft',
        estimatedUsage: { mode: 'FLAT_UNIT', quantity: 2 },
        idempotencyKey: input.idempotencyKey,
        allowOverdraft: false,
      });
      let settled = false;
      try {
        const drafted = deps.modelPort.draftGroupWelcomeAndBroadcast
          ? await deps.modelPort.draftGroupWelcomeAndBroadcast(ctx, {
              kind: 'WELCOME',
              storeName,
              topicHint: input.sceneHint ?? '新客入群自我介绍与门店福利引导',
              billingContext: {
                mode: 'AGGREGATE_TO_PARENT',
                parentBizKey: input.idempotencyKey,
                parentHoldId: hold.holdId,
              },
            })
          : {
              title: '新客入群欢迎语',
              contentText: `欢迎加入${storeName}专属客户群！有任何预约、体验或产品问题随时在群里提问，我们将第一时间为您解答。`,
              usage: { invocationId: 'gw_fallback', modelKey: 'chat.default', capabilityFamily: 'LLM', points: 1, costCnyMicros: 0 },
            };
        const chk = await deps.complianceGuard.checkFields(ctx, {
          text: drafted.contentText,
          channel: 'WECHAT_PRIVATE',
          scene: 'private_assist',
          aiDisclosureIncluded: true,
        });
        if (chk.decision === 'BLOCK') {
          throw AppError.complianceBlocked('生成的欢迎语触发合规限制，请调整场景提示后重试');
        }
        await deps.meteringService.settleAggregatedCommit(ctx, {
          holdId: hold.holdId,
          actualPoints: Math.max(1, drafted.usage.points),
          costCnyMicros: drafted.usage.costCnyMicros,
          breakdown: [drafted.usage],
          capOverdraftAtLimit: true,
        });
        settled = true;
        return { title: drafted.title, contentText: drafted.contentText, complianceStatus: chk.decision };
      } catch (err) {
        if (!settled) {
          await deps.meteringService
            .releaseHold(ctx, { holdId: hold.holdId, failureReason: err instanceof AppError ? err.code : 'GROUP_WELCOME_DRAFT_FAILED' })
            .catch(() => undefined);
        }
        throw err;
      }
    },

    async notifyWelcomeTemplate(ctx: TenantContext, templateId: WecomGroupWelcomeTemplateId) {
      assertPermission(ctx, 'content.publish');
      const pre = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const connCtx = await deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
        const tpl = await wecomGroupRepository.findWelcomeTemplateById(tx, ctx.tenantId, templateId);
        if (!connCtx || !tpl) throw AppError.notFound('未找到指定入群欢迎语模板');
        if (ctx.role !== 'tenant_owner' && tpl.storeId && ctx.storeId && tpl.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权操作其他门店的入群欢迎语模板');
        }
        return { ...connCtx, tpl };
      });
      if (deps.gateway.upsertGroupWelcomeTemplate) {
        // 透传原模板保存的图片或名片附件，避免重通知清空原有附件
        const att = (pre.tpl.attachmentJson ?? null) as {
          readonly kind?: string;
          readonly assetId?: AssetId;
          readonly storeId?: StoreId;
          readonly imageMediaId?: string;
          readonly link?: { readonly title: string; readonly desc: string; readonly url: string; readonly picurl?: string };
        } | null;
        let imageMediaId = att?.imageMediaId;
        let linkPayload = att?.link;
        if (!imageMediaId && att?.kind === 'ASSET' && att.assetId && deps.assetSearchPort.resolveAssetsForWecomDispatch) {
          const [asset] = await deps.assetSearchPort.resolveAssetsForWecomDispatch(
            ctx,
            ctx.tenantId,
            (pre.tpl.storeId ?? null) as StoreId | null,
            [att.assetId],
          );
          if (asset) {
            const buf = await deps.assetSearchPort.downloadAssetBuffer(asset.storageKey, asset.providerCode, asset.mimeType);
            const up = await deps.gateway.uploadTempMedia(ctx.tenantId, pre.connection.id, pre.creds, {
              type: 'image',
              buffer: buf.buffer,
              filename: buf.filename,
              tokenScope: 'app',
            });
            imageMediaId = up.mediaId;
          }
        } else if (!linkPayload && att?.kind === 'BRAND_CARD' && att.storeId && deps.brandCardPort) {
          const card = await deps.brandCardPort.getPublishedBrandCardForWecom(ctx, att.storeId);
          if (card?.published) {
            linkPayload = { title: card.title, desc: card.desc, url: card.url, picurl: card.picurl };
          }
        }
        await deps.gateway.upsertGroupWelcomeTemplate(ctx.tenantId, pre.connection.id, pre.creds, {
          templateId: pre.tpl.wecomTemplateId,
          text: pre.tpl.contentText,
          imageMediaId,
          link: linkPayload,
          notify: 1,
        });
      }
      const now = new Date();
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomGroupRepository.updateWelcomeTemplate(tx, ctx.tenantId, templateId, { lastNotifiedAt: now }),
      );
    },
  };
}

export type WecomGroupService = ReturnType<typeof createWecomGroupService>;
