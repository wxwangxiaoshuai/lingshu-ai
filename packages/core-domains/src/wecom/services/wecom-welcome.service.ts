import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  storeRepository,
  subscriptionRepository,
  wecomActionJobRepository,
  wecomChannelEntryRepository,
  wecomConnectionRepository,
  wecomMessageRepository,
  wecomNurtureWriteRepository,
  wecomSessionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { RedisHandle } from '@lingshu/redis';
import {
  IdFactory,
  renderWelcomeTemplate,
  type Logger,
  type StoreId,
  type TenantContext,
  type WecomActionJobId,
  type WecomChannelEntryId,
  type WecomConnectionId,
} from '@lingshu/shared';
import {
  decryptCredentialPayload,
  encryptCredentialPayload,
  type CredentialKeyRing,
} from '@lingshu/shared/credential-cipher';
import type { WecomGatewayPort } from '../ports.js';
import type { createWecomConnectionService } from './wecom-connection.service.js';
import type { createWecomIdentityService } from './wecom-identity.service.js';
import { resolveWelcomeTextWithinWindow } from './wecom-welcome-memory.service.js';

export interface WelcomeJobSnapshot {
  readonly welcomeCode?: string;
  readonly renderedText: string;
  readonly sentWelcomeText?: string;
  readonly welcomeSource?: 'DYNAMIC_MEMORY' | 'TEMPLATE_FALLBACK';
  readonly baseKey?: string;
  readonly templateVersion: number;
  readonly entryId: WecomChannelEntryId | null;
  readonly entryVersion: number | null;
  readonly storeId: StoreId;
  readonly sourceChannel: string;
  readonly stateCode: string | null;
  readonly intentTag: string | null;
  readonly promisedOffer: string | null;
  readonly contactExternalUserId: string;
  readonly followWecomUserId: string;
}

export interface WecomWelcomeServiceDeps {
  readonly db: LingShuDb;
  readonly redis?: RedisHandle['client'];
  readonly gateway: WecomGatewayPort;
  readonly connectionService: ReturnType<typeof createWecomConnectionService>;
  readonly identityService: ReturnType<typeof createWecomIdentityService>;
  readonly keyRing: CredentialKeyRing;
  readonly logger: Logger;
}

/**
 * 新好友 20 秒硬窗 0 积分变量模板欢迎语服务（FR-05 / §2.3.7 / R3-02 / R3-05）：
 * - Webhook 受理时一次性冻结模板版本、入口版本、福利与待发正文，短期密文存 welcome_code；
 * - 独立 wecom_welcome 队列优先消费发 send_welcome_msg，发出后立即清空密文 welcome_code；
 * - 无论欢迎语是否成功或超窗，独立推进身份收敛与 944 入池（使用同一福利快照）。
 */
export function createWecomWelcomeService(deps: WecomWelcomeServiceDeps) {
  return {
    /** Webhook 回调受理（<= 3s）：持久化不可变欢迎语快照 + 独立 INGEST 任务 */
    async acceptAddExternalContactCallback(
      ctx: TenantContext,
      input: {
        readonly connectionId: WecomConnectionId;
        readonly contactExternalUserId: string;
        readonly followWecomUserId: string;
        readonly stateCode?: string | null;
        readonly welcomeCode?: string | null;
        readonly eventCreateTimeSec: number;
      },
    ): Promise<{ readonly welcomeJobId: WecomActionJobId | null; readonly ingestJobId: WecomActionJobId }> {
      const now = new Date();
      const expiresAt = new Date(input.eventCreateTimeSec * 1000 + 20_000);
      const baseKey = `${input.contactExternalUserId}:${input.followWecomUserId}:${input.eventCreateTimeSec}`;

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const conn = await wecomConnectionRepository.findById(tx, ctx.tenantId, input.connectionId);
        if (!conn || conn.status !== 'ACTIVE') {
          throw new Error('企微连接已失效');
        }

        const entry = input.stateCode
          ? await wecomChannelEntryRepository.findByStateCode(
              tx,
              ctx.tenantId,
              conn.id,
              input.stateCode,
              true,
            )
          : null;

        const stores = await storeRepository.listByTenant(tx, ctx.tenantId);
        const fallbackStore = stores.find((s) => s.status === 'ACTIVE') ?? stores[0];
        const storeId = entry?.storeId ?? (fallbackStore?.id as StoreId);
        const storeName = stores.find((s) => s.id === storeId)?.name ?? '';

        const renderedText = renderWelcomeTemplate(
          conn.welcomeTemplateText,
          {
            customerName: '朋友',
            sourceIntent: entry?.intentTag ?? '',
            promisedOffer: entry?.promisedOffer ?? '',
            storeName,
          },
          Boolean(entry || !input.stateCode),
        );

        const snapshot: WelcomeJobSnapshot = {
          welcomeCode: input.welcomeCode ?? undefined,
          renderedText,
          baseKey,
          templateVersion: conn.configVersion,
          entryId: entry?.id ?? null,
          entryVersion: entry?.entryVersion ?? null,
          storeId,
          sourceChannel: entry?.sourceChannel ?? 'WECOM_PRIVATE',
          stateCode: input.stateCode ?? null,
          intentTag: entry?.intentTag ?? null,
          promisedOffer: entry?.promisedOffer ?? null,
          contactExternalUserId: input.contactExternalUserId,
          followWecomUserId: input.followWecomUserId,
        };

        const encrypted = encryptCredentialPayload(snapshot as unknown as Record<string, unknown>, deps.keyRing);

        let welcomeJobId: WecomActionJobId | null = null;
        if (input.welcomeCode) {
          const wRes = await wecomActionJobRepository.createOrGet(tx, ctx.tenantId, {
            connectionId: conn.id,
            storeId,
            subjectId: input.contactExternalUserId,
            kind: 'WELCOME',
            idempotencyKey: `welcome:${baseKey}`,
            status: 'PENDING',
            snapshotCipher: encrypted.encryptedPayload,
            expiresAt,
            nextRunAt: now,
          });
          welcomeJobId = wRes.row.id;
        }

        const ingestSnapshot = { ...snapshot, welcomeCode: undefined };
        const ingestEnc = encryptCredentialPayload(
          ingestSnapshot as unknown as Record<string, unknown>,
          deps.keyRing,
        );
        const iRes = await wecomActionJobRepository.createOrGet(tx, ctx.tenantId, {
          connectionId: conn.id,
          storeId,
          subjectId: input.contactExternalUserId,
          kind: 'INGEST',
          idempotencyKey: `ingest:${baseKey}`,
          status: 'PENDING',
          snapshotCipher: ingestEnc.encryptedPayload,
          nextRunAt: now,
        });

        return { welcomeJobId, ingestJobId: iRes.row.id };
      });
    },

    /** 消费 wecom_welcome 专属任务：严守 20 秒窗，进入 SENDING 后不盲目重发 */
    async executeWelcomeJob(ctx: TenantContext, jobId: WecomActionJobId): Promise<void> {
      const now = new Date();
      const leaseToken = IdFactory.trace();

      const claimed = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomActionJobRepository.claimLeaseAtomically(tx, ctx.tenantId, {
          jobId,
          allowedStatuses: ['PENDING', 'READY'],
          nextStatus: 'SENDING',
          leaseToken,
          leaseMs: 15_000,
          now,
        }),
      );
      if (!claimed || !claimed.snapshotCipher) return;

      const snap = decryptCredentialPayload<WelcomeJobSnapshot>(claimed.snapshotCipher, deps.keyRing);
      const cleanSnapshotCipher = encryptCredentialPayload(
        { ...snap, welcomeCode: undefined } as unknown as Record<string, unknown>,
        deps.keyRing,
      ).encryptedPayload;

      if (claimed.expiresAt && claimed.expiresAt <= now) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
            status: 'EXPIRED',
            expectedLeaseToken: leaseToken,
            snapshotCipher: cleanSnapshotCipher,
            lastErrorCode: 'WELCOME_WINDOW_EXPIRED',
            clearLease: true,
          }),
        );
        return;
      }

      const connCtx = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId),
      );
      if (!connCtx || connCtx.connection.id !== claimed.connectionId || !snap.welcomeCode) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
            status: 'SKIPPED',
            expectedLeaseToken: leaseToken,
            snapshotCipher: cleanSnapshotCipher,
            clearLease: true,
          }),
        );
        return;
      }

      try {
        let finalWelcomeText = snap.renderedText;
        let welcomeSource: 'DYNAMIC_MEMORY' | 'TEMPLATE_FALLBACK' = 'TEMPLATE_FALLBACK';
        if (deps.redis) {
          const sub = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            subscriptionRepository.findByTenant(tx, ctx.tenantId),
          );
          const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
          const resolved = await resolveWelcomeTextWithinWindow(
            { redis: deps.redis, db: deps.db, gateway: deps.gateway, logger: deps.logger },
            {
              tenantId: ctx.tenantId,
              connectionId: connCtx.connection.id,
              creds: connCtx.creds,
              allowDynamicMemoryWelcome: ent.allowDynamicMemoryWelcome,
              contactExternalUserId: snap.contactExternalUserId,
              frozenTemplateText: snap.renderedText,
              expiresAt: claimed.expiresAt ?? new Date(Date.now() + 15_000),
            },
          );
          finalWelcomeText = resolved.text;
          welcomeSource = resolved.source;
        }

        await deps.gateway.sendWelcomeMsg(ctx.tenantId, connCtx.connection.id, connCtx.creds, {
          welcomeCode: snap.welcomeCode,
          text: finalWelcomeText,
        });

        const baseKey = snap.baseKey ?? claimed.idempotencyKey.replace(/^welcome:/, '');
        const sentSnapshotCipher = encryptCredentialPayload(
          {
            ...snap,
            welcomeCode: undefined,
            sentWelcomeText: finalWelcomeText,
            welcomeSource,
          } as unknown as Record<string, unknown>,
          deps.keyRing,
        ).encryptedPayload;

        // P1-4B / P2-5B：四列行锁串行化 WELCOME 与 INGEST 落库一致性
        await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          await wecomActionJobRepository.lockByIdempotencyKeyForUpdate(
            tx,
            ctx.tenantId,
            claimed.connectionId,
            'WELCOME',
            `welcome:${baseKey}`,
          );
          await wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
            status: 'DONE',
            expectedLeaseToken: leaseToken,
            snapshotCipher: sentSnapshotCipher,
            clearLease: true,
          });
          if (welcomeSource === 'DYNAMIC_MEMORY') {
            await wecomNurtureWriteRepository.updateWelcomeMessageContentByWecomMsgId(
              tx,
              ctx.tenantId,
              `welcome_receipt:${baseKey}`,
              finalWelcomeText,
              ['AI 记忆欢迎语', '已归因入池'],
            );
          }
        });
      } catch (err) {
        deps.logger.warn(
          { traceId: ctx.traceId, tenantId: ctx.tenantId, jobId, err },
          '新好友欢迎语发送异常，标记 UNKNOWN 禁止盲重发',
        );
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
            status: 'UNKNOWN',
            expectedLeaseToken: leaseToken,
            snapshotCipher: cleanSnapshotCipher,
            lastErrorCode: 'SEND_WELCOME_UNKNOWN',
            clearLease: true,
          }),
        );
      }
    },

    /** 消费独立 INGEST 任务：拉好友详情 -> 身份收敛入池 944 -> 记录只读好友欢迎语会话回执 */
    async executeIngestJob(ctx: TenantContext, jobId: WecomActionJobId): Promise<void> {
      const now = new Date();
      const leaseToken = IdFactory.trace();
      const claimed = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomActionJobRepository.claimLeaseAtomically(tx, ctx.tenantId, {
          jobId,
          allowedStatuses: ['PENDING', 'READY'],
          nextStatus: 'INVOKING',
          leaseToken,
          leaseMs: 30_000,
          now,
        }),
      );
      if (!claimed || !claimed.snapshotCipher) return;

      const snap = decryptCredentialPayload<WelcomeJobSnapshot>(claimed.snapshotCipher, deps.keyRing);
      const connCtx = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId),
      );
      if (!connCtx || connCtx.connection.id !== claimed.connectionId) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
            status: 'SKIPPED',
            expectedLeaseToken: leaseToken,
            clearLease: true,
          }),
        );
        return;
      }

      const detail = await deps.gateway.getExternalContactDetail(
        ctx.tenantId,
        connCtx.connection.id,
        connCtx.creds,
        snap.contactExternalUserId,
      );

      const { identity, leadId } = await deps.identityService.resolveAndIngestContact(ctx, {
        connectionId: connCtx.connection.id,
        storeId: snap.storeId,
        channelEntryId: snap.entryId,
        unionid: detail.unionid,
        contactExternalUserId: snap.contactExternalUserId,
        nickname: detail.nickname,
        avatarUrl: detail.avatar,
        followWecomUserId: snap.followWecomUserId,
        isFriend: true,
        sourceChannel: snap.sourceChannel,
        stateOrSceneCode: snap.stateCode,
        intentTag: snap.intentTag,
        promisedOffer: snap.promisedOffer,
        idempotencyKey: `wecom:contact-add:${claimed.idempotencyKey}`,
      });

      const baseKey = snap.baseKey ?? claimed.idempotencyKey.replace(/^ingest:/, '');
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        // 重加好友自动重置 is_deleted_by_customer = false（P1-04）
        await wecomNurtureWriteRepository.markIdentitiesDeletedByCustomer(
          tx,
          ctx.tenantId,
          connCtx.connection.id,
          [snap.contactExternalUserId],
          false,
          now,
        );

        // P1-4B / P2-5B：持同一 WELCOME job 行锁读取实发正文，确保 WELCOME/INGEST 乱序并发下 100% 一致
        const lockedWelcome = await wecomActionJobRepository.lockByIdempotencyKeyForUpdate(
          tx,
          ctx.tenantId,
          claimed.connectionId,
          'WELCOME',
          `welcome:${baseKey}`,
        );
        let effectiveText = snap.renderedText;
        let isDynamic = false;
        if (lockedWelcome?.snapshotCipher) {
          const wSnap = decryptCredentialPayload<WelcomeJobSnapshot>(lockedWelcome.snapshotCipher, deps.keyRing);
          if (wSnap.sentWelcomeText) {
            effectiveText = wSnap.sentWelcomeText;
            isDynamic = wSnap.welcomeSource === 'DYNAMIC_MEMORY';
          }
        }

        const sess = await wecomSessionRepository.create(tx, ctx.tenantId, {
          connectionId: connCtx.connection.id,
          sessionKind: 'CONTACT_WELCOME',
          channelEntryId: snap.entryId,
          contactIdentityId: identity.id,
          leadId,
          storeId: snap.storeId,
          hostState: 'CLOSED',
          lastMessagePreview: effectiveText.slice(0, 120),
        });
        await wecomMessageRepository.insertIdempotent(tx, ctx.tenantId, {
          sessionId: sess.id,
          wecomMsgId: `welcome_receipt:${baseKey}`,
          origin: 99,
          direction: 'OUTBOUND',
          msgType: 'text',
          contentText: effectiveText,
          syncBadgesJson: isDynamic ? ['AI 记忆欢迎语', '已归因入池'] : ['0 积分欢迎语', '已归因入池'],
          sentAt: now,
        });
        await wecomActionJobRepository.updateStatus(tx, ctx.tenantId, jobId, {
          status: 'DONE',
          expectedLeaseToken: leaseToken,
          clearLease: true,
        });
      });
    },
  };
}
