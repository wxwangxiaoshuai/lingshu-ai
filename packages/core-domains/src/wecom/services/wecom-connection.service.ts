import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  proactiveRoutineRepository,
  storeRepository,
  wecomConnectionRepository,
  wecomNurtureSyncRepository,
  withSavepoint,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
  type WecomConnectionRow,
} from '@lingshu/db';
import {
  AppError,
  assertWecomTenantConfigPermission,
  DEFAULT_WECOM_TAG_POLICY,
  type Logger,
  type PlanCode,
  type SaveWecomConnectionBody,
  type StoreId,
  type TenantContext,
  type UserId,
  type WecomConnectionId,
  type WecomKfAccountId,
  type WecomMemberId,
  type WecomProbeResult,
} from '@lingshu/shared';
import {
  decryptCredentialPayload,
  encryptCredentialPayload,
  type CredentialKeyRing,
} from '@lingshu/shared/credential-cipher';
import type { WecomDecryptedCredentials, WecomGatewayPort } from '../ports.js';

export interface WecomConnectionServiceDeps {
  readonly db: LingShuDb;
  readonly gateway: WecomGatewayPort;
  readonly keyRing: CredentialKeyRing;
  readonly logger: Logger;
  readonly getTenantPlanCode: (ctx: TenantContext) => Promise<PlanCode>;
}

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

export function createWecomConnectionService(deps: WecomConnectionServiceDeps) {
  async function assertCanManageTenantConfig(ctx: TenantContext): Promise<{ planCode: PlanCode; activeStoreCount: number }> {
    const planCode = await deps.getTenantPlanCode(ctx);
    const entitlements = getWecomPlanEntitlements(planCode);
    if (!entitlements.allowRealBinding) {
      throw AppError.of({
        code: 'WECOM_PLAN_REQUIRED',
        httpStatus: 403,
        message: '体验版仅支持私域模拟演练，请升级套餐后接入真实企业微信',
      });
    }
    const activeStores = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      storeRepository.listByTenant(tx, ctx.tenantId),
    );
    const activeStoreCount = activeStores.filter((s) => s.status === 'ACTIVE').length || 1;
    assertWecomTenantConfigPermission({ role: ctx.role, activeStoreCount });
    return { planCode, activeStoreCount };
  }

  function decryptCreds(conn: WecomConnectionRow): WecomDecryptedCredentials {
    const raw = decryptCredentialPayload<{
      corpSecret: string;
      kfSecret?: string;
      callbackToken: string;
      encodingAesKey: string;
    }>(conn.encryptedCredentials, deps.keyRing);
    return {
      corpId: conn.corpId,
      agentId: conn.agentId,
      corpSecret: raw.corpSecret,
      kfSecret: raw.kfSecret,
      callbackToken: raw.callbackToken,
      encodingAesKey: raw.encodingAesKey,
    };
  }

  async function syncResourcesForConnection(
    ctx: TenantContext,
    conn: WecomConnectionRow,
    defaultStoreId: StoreId | null,
  ): Promise<{ kfCount: number; memberCount: number; tagCount: number }> {
    const creds = decryptCreds(conn);
    const [kfAccounts, members, tagGroups] = await Promise.all([
      deps.gateway.listKfAccounts(ctx.tenantId, conn.id, creds),
      deps.gateway.listMembers(ctx.tenantId, conn.id, creds),
      deps.gateway.listCorpTags(ctx.tenantId, conn.id, creds),
    ]);

    const flatTags = tagGroups.flatMap((grp) =>
      grp.tags.map((tag) => ({
        connectionId: conn.id,
        wecomTagId: tag.id,
        wecomGroupId: grp.groupId,
        groupName: grp.groupName,
        tagName: tag.name,
        isDeleted: Boolean(tag.deleted),
      })),
    );
    const tagCount = flatTags.length;

    await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      await wecomConnectionRepository.upsertKfAccountsBatch(
        tx,
        ctx.tenantId,
        kfAccounts.map((kf) => ({
          connectionId: conn.id,
          openKfId: kf.openKfId,
          name: kf.name,
          avatarUrl: kf.avatar ?? null,
          defaultStoreId,
        })),
      );
      await wecomConnectionRepository.upsertMembersBatch(
        tx,
        ctx.tenantId,
        members.map((mem) => ({
          connectionId: conn.id,
          wecomUserId: mem.wecomUserId,
          name: mem.name,
          departmentIdsJson: mem.departmentIds,
          isActive: true,
        })),
      );
      await wecomConnectionRepository.upsertCorpTagsBatch(tx, ctx.tenantId, flatTags);
      await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, conn.id, {
        lastSyncedAt: new Date(),
        tagSyncWarning: null,
        bumpVersion: true,
      });
    });

    return { kfCount: kfAccounts.length, memberCount: members.length, tagCount };
  }

  return {
    decryptCreds,

    async getActiveConnectionWithCreds(
      tx: TenantTx,
      tenantId: TenantContext['tenantId'],
    ): Promise<{ connection: WecomConnectionRow; creds: WecomDecryptedCredentials } | null> {
      const connection = await wecomConnectionRepository.findActiveByTenant(tx, tenantId);
      if (!connection) return null;
      return { connection, creds: decryptCreds(connection) };
    },

    async probeConnection(ctx: TenantContext, input: SaveWecomConnectionBody): Promise<WecomProbeResult> {
      await assertCanManageTenantConfig(ctx);
      return deps.gateway.probePermissions({
        corpId: input.corpId,
        agentId: input.agentId,
        corpSecret: input.corpSecret,
        kfSecret: input.kfSecret,
        callbackToken: input.callbackToken,
        encodingAesKey: input.encodingAesKey,
      });
    },

    async saveConnection(ctx: TenantContext, input: SaveWecomConnectionBody) {
      await assertCanManageTenantConfig(ctx);
      const probeResult = await deps.gateway.probePermissions({
        corpId: input.corpId,
        agentId: input.agentId,
        corpSecret: input.corpSecret,
        kfSecret: input.kfSecret,
        callbackToken: input.callbackToken,
        encodingAesKey: input.encodingAesKey,
      });
      if (!probeResult.ok) {
        const mutexFailed = probeResult.items.some((i) => i.key === 'kf_mutex' && i.status === 'FAIL');
        throw AppError.of({
          code: mutexFailed ? 'WECOM_KF_API_MUTEX_CONFLICT' : 'WECOM_PROBE_FAILED',
          httpStatus: 400,
          message: mutexFailed
            ? '检测到其他 SCRM 应用正占用「API 管理微信客服」，请先关闭旧应用后重试'
            : '企微分项权限探测未通过，请按提示完成授权配置',
          detail: { probeResult },
        });
      }

      const { encryptedPayload, keyVersion } = encryptCredentialPayload(
        {
          corpSecret: input.corpSecret,
          kfSecret: input.kfSecret,
          callbackToken: input.callbackToken,
          encodingAesKey: input.encodingAesKey,
        },
        deps.keyRing,
      );

      let oldConnId: WecomConnectionId | null = null;
      const saved = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
        if (existing) {
          oldConnId = existing.id;
          if (existing.corpId === input.corpId) {
            const updated = await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, existing.id, {
              corpName: input.corpName,
              agentId: input.agentId,
              encryptedCredentials: encryptedPayload,
              keyVersion,
              status: 'ACTIVE',
              probeResultJson: probeResult as unknown as Record<string, unknown>,
              bumpVersion: true,
            });
            return updated!;
          }
          await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, existing.id, {
            status: 'DISCONNECTED',
            encryptedCredentials: '',
            tagPolicyJson: DEFAULT_WECOM_TAG_POLICY,
            bumpVersion: true,
          });
        }

        try {
          return await withSavepoint(tx, 'wecom_conn_create', (sp) =>
            wecomConnectionRepository.createConnection(sp, ctx.tenantId, {
              connectMode: input.connectMode,
              corpId: input.corpId,
              corpName: input.corpName,
              agentId: input.agentId,
              encryptedCredentials: encryptedPayload,
              keyVersion,
              probeResultJson: probeResult as unknown as Record<string, unknown>,
            }),
          );
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            throw AppError.of({
              code: 'WECOM_CONNECTION_CONFLICT',
              httpStatus: 409,
              message: '该企业微信 CorpID 已被其他租户绑定，请先解除原绑定或联系客服',
            });
          }
          throw err;
        }
      });

      if (oldConnId) {
        await deps.gateway.invalidateAccessToken(ctx.tenantId, oldConnId);
      }
      await deps.gateway.invalidateAccessToken(ctx.tenantId, saved.id);

      const syncSummary = await syncResourcesForConnection(ctx, saved, ctx.storeId ?? null);
      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, connectionId: saved.id, syncSummary },
        '企微连接保存并完成首次资源同步',
      );
      return { connection: saved, probeResult, syncSummary };
    },

    async disconnectConnection(ctx: TenantContext): Promise<void> {
      await assertCanManageTenantConfig(ctx);
      const disconnectedId = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const active = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
        if (!active) {
          throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '当前未绑定企微连接' });
        }
        await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, active.id, {
          status: 'DISCONNECTED',
          encryptedCredentials: '',
          tagPolicyJson: DEFAULT_WECOM_TAG_POLICY,
          autoWakeupEnabled: false,
          autoMomentsEnabled: false,
          bumpVersion: true,
        });
        // P0-03 / P1-03：解绑最高优先短事务直接取消活跃存量同步并暂停 946 三类企微巡检
        await wecomNurtureSyncRepository.cancelActiveSyncRunsByConnection(tx, ctx.tenantId, active.id);
        await proactiveRoutineRepository.pauseActiveByTypesInTx(
          tx,
          ctx.tenantId,
          ['WECOM_WAKEUP_SCAN', 'WECOM_MOMENTS_SCHEDULE', 'WECOM_FEEDBACK_CLUSTER'],
          '企业微信连接已解绑，自动暂停企微巡检',
        );
        return active.id;
      });
      await deps.gateway.invalidateAccessToken(ctx.tenantId, disconnectedId);
    },

    async syncResources(ctx: TenantContext) {
      await assertCanManageTenantConfig(ctx);
      const active = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId),
      );
      if (!active) {
        throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '请先绑定企业微信连接' });
      }
      return syncResourcesForConnection(ctx, active, ctx.storeId ?? null);
    },

    async getConnectionSummary(ctx: TenantContext) {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const active = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
        if (!active) return null;
        const [kfAccounts, members] = await Promise.all([
          wecomConnectionRepository.listKfAccounts(tx, ctx.tenantId, active.id),
          wecomConnectionRepository.listMembers(tx, ctx.tenantId, active.id),
        ]);
        return {
          id: active.id,
          connectMode: active.connectMode,
          corpId: active.corpId,
          corpName: active.corpName,
          agentId: active.agentId,
          status: active.status,
          probeResult: active.probeResultJson,
          configVersion: active.configVersion,
          tagPolicy: active.tagPolicyJson,
          welcomeTemplateText: active.welcomeTemplateText,
          customHandoffKeywords: active.customHandoffKeywordsJson,
          tagSyncWarning: active.tagSyncWarning,
          lastSyncedAt: active.lastSyncedAt,
          kfAccounts,
          members,
        };
      });
    },

    async updateKfAccount(
      ctx: TenantContext,
      kfAccountId: WecomKfAccountId,
      patch: { readonly defaultStoreId?: StoreId | null; readonly defaultServicerWecomUserId?: string | null; readonly isEnabled?: boolean },
    ) {
      await assertCanManageTenantConfig(ctx);
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const updated = await wecomConnectionRepository.updateKfAccount(tx, ctx.tenantId, kfAccountId, patch);
        if (!updated) throw AppError.notFound('未找到指定微信客服账号');
        return updated;
      });
    },

    async bindMember(
      ctx: TenantContext,
      memberId: WecomMemberId,
      patch: { readonly boundUserId?: UserId | null; readonly storeId?: StoreId | null },
    ) {
      await assertCanManageTenantConfig(ctx);
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const updated = await wecomConnectionRepository.bindMember(tx, ctx.tenantId, memberId, patch);
        if (!updated) throw AppError.notFound('未找到指定企微成员');
        return updated;
      });
    },
  };
}
