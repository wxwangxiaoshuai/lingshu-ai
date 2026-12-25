import {
  wecomActionJobRepository,
  wecomChannelEntryRepository,
  wecomIdentityRepository,
  withTenantTransaction,
  type LingShuDb,
  type WecomContactIdentityRow,
} from '@lingshu/db';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  IdFactory,
  JOB_QUEUES,
  type JobQueuePort,
  type LeadId,
  type StoreId,
  type TenantContext,
  type WecomChannelEntryId,
  type WecomConnectionId,
} from '@lingshu/shared';
import type { LeadIngestPort } from '../../lead/ports.js';

export interface WecomIdentityServiceDeps {
  readonly db: LingShuDb;
  readonly leadIngestPort: LeadIngestPort;
  readonly jobQueue?: JobQueuePort;
}

export interface ResolveAndIngestWecomContactInput {
  readonly connectionId: WecomConnectionId;
  readonly storeId: StoreId;
  readonly channelEntryId?: WecomChannelEntryId | null;
  readonly unionid?: string | null;
  readonly kfExternalUserId?: string | null;
  readonly contactExternalUserId?: string | null;
  readonly nickname?: string | null;
  readonly avatarUrl?: string | null;
  readonly followWecomUserId?: string | null;
  readonly isFriend?: boolean;
  readonly sourceChannel?: string | null;
  readonly stateOrSceneCode?: string | null;
  readonly intentTag?: string | null;
  readonly promisedOffer?: string | null;
  readonly idempotencyKey: string;
}

/**
 * 企微跨通道身份收敛与 944 零积分强归因入池服务（FR-03 / INV-01 / INV-06）：
 * - 优先按 (tenantId, connectionId, unionid) 合并微信客服与企微好友身份；
 * - 强制传入 autoHandoff: false 避免 944 重复派发后台交接任务；
 * - 好友身份补齐时自动唤醒同一身份挂起的 WAIT_FRIEND 标签补打任务。
 */
export function createWecomIdentityService(deps: WecomIdentityServiceDeps) {
  return {
    async resolveAndIngestContact(
      ctx: TenantContext,
      input: ResolveAndIngestWecomContactInput,
    ): Promise<{ readonly identity: WecomContactIdentityRow; readonly leadId: LeadId }> {
      // 1. 先在租户事务内收敛身份
      const identity = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomIdentityRepository.upsertByUnionidOrExternalId(tx, ctx.tenantId, {
          connectionId: input.connectionId,
          unionid: input.unionid,
          kfExternalUserId: input.kfExternalUserId,
          contactExternalUserId: input.contactExternalUserId,
          nickname: input.nickname,
          avatarUrl: input.avatarUrl,
          followWecomUserId: input.followWecomUserId,
          isFriend: input.isFriend,
        }),
      );

      // 2. 经 944 LeadIngestPort 0 积分强归因入池（强制 autoHandoff: false，严禁跨域直写 leads 表）
      const ingestRes = await deps.leadIngestPort.ingestLead(ctx, {
        idempotencyKey: input.idempotencyKey,
        storeId: input.storeId,
        customerName: identity.nickname,
        wecomExternalUserId:
          identity.contactExternalUserId ?? identity.kfExternalUserId ?? undefined,
        externalPlatform: 'WECOM_PRIVATE',
        externalAccountId: identity.unionid ?? identity.kfExternalUserId ?? identity.contactExternalUserId ?? undefined,
        sourceChannel: input.sourceChannel ?? 'WECOM_PRIVATE',
        qrcodeValue: input.stateOrSceneCode ?? undefined,
        sourceObjectType: input.channelEntryId ? 'WECOM_CHANNEL_ENTRY' : undefined,
        sourceObjectId: input.channelEntryId ?? undefined,
        intentTag: input.intentTag ?? undefined,
        promisedOffer: input.promisedOffer ?? undefined,
        autoHandoff: false,
        triggerSource: 'AUTO_CAPTURE',
      });

      // 3. 回写 leadId、累计入口线索数，并在已建立好友身份时唤醒 WAIT_FRIEND 标签任务并主动入队（P0-8）
      const wokenTags = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        if (identity.leadId !== ingestRes.leadId) {
          await wecomIdentityRepository.attachLeadId(tx, ctx.tenantId, identity.id, ingestRes.leadId);
        }
        if (input.channelEntryId && !ingestRes.isIdempotentReplay && !ingestRes.isMerged) {
          await wecomChannelEntryRepository.incrementLeadCount(tx, ctx.tenantId, input.channelEntryId);
        }
        if (identity.isFriend && identity.contactExternalUserId) {
          return wecomActionJobRepository.wakeBySubject(tx, ctx.tenantId, {
            connectionId: input.connectionId,
            subjectId: identity.id,
            kind: 'TAG',
            fromStatus: 'WAIT_FRIEND',
          });
        }
        return [];
      });

      if (deps.jobQueue && wokenTags.length > 0) {
        for (const tagJob of wokenTags) {
          await deps.jobQueue.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.WECOM_TAG,
            {
              traceId: ctx.traceId,
              tenantId: ctx.tenantId,
              idempotencyKey: `wecom:tag:${tagJob.id}`,
              deliveryId: IdFactory.trace(),
              triggerSource: 'event',
              payload: { actionJobId: tagJob.id },
            },
            { attempts: 3, backoffDelayMs: 3_000 },
          );
        }
      }

      return {
        identity: { ...identity, leadId: ingestRes.leadId },
        leadId: ingestRes.leadId,
      };
    },
  };
}
