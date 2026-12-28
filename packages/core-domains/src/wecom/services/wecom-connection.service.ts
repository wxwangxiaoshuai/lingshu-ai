import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  proactiveRoutineRepository,
  storeRepository,
  userRepository,
  wecomConnectionRepository,
  wecomNurtureSyncRepository,
  wecomSidebarRepository,
  withSavepoint,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
  type WecomConnectionRow,
} from '@lingshu/db';
import {
  AppError,
  assertPermission,
  assertWecomTenantConfigPermission,
  DEFAULT_WECOM_TAG_POLICY,
  type Logger,
  type PlanCode,
  type SaveWecomConnectionBody,
  type StoreId,
  type TenantContext,
  type TenantId,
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
  /** 成员分店/绑定变更后于事务外驱逐其侧边栏会话（R3-P2-3） */
  readonly onMemberSessionsEvict?: (tenantId: TenantId, memberId: WecomMemberId) => Promise<void>;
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

  /** 解析生效凭据：同 corpId 更新时允许留空沿用当前连接已存密钥；首次接入或跨主体切绑强制要求全部必填 */
  function mergeCredsWithExisting(
    input: SaveWecomConnectionBody,
    existing: WecomConnectionRow | null,
  ): { readonly creds: WecomDecryptedCredentials; readonly usedFallback: boolean } {
    const canReuse = Boolean(existing && existing.corpId === input.corpId && existing.encryptedCredentials);
    const prev = canReuse && existing ? decryptCreds(existing) : null;
    const corpSecret = input.corpSecret?.trim() || prev?.corpSecret || '';
    const callbackToken = input.callbackToken?.trim() || prev?.callbackToken || '';
    const encodingAesKey = input.encodingAesKey?.trim() || prev?.encodingAesKey || '';
    const kfSecret = input.kfSecret?.trim() || prev?.kfSecret;
    const usedFallback = Boolean(
      (!input.corpSecret?.trim() && prev?.corpSecret) ||
        (!input.callbackToken?.trim() && prev?.callbackToken) ||
        (!input.encodingAesKey?.trim() && prev?.encodingAesKey) ||
        (!input.kfSecret?.trim() && prev?.kfSecret),
    );
    if (!corpSecret || !callbackToken || !encodingAesKey) {
      throw AppError.validation({
        ...(corpSecret ? {} : { corpSecret: ['首次接入或更换企业主体时请填写应用密钥'] }),
        ...(callbackToken ? {} : { callbackToken: ['首次接入或更换企业主体时请填写回调令牌'] }),
        ...(encodingAesKey ? {} : { encodingAesKey: ['首次接入或更换企业主体时请填写 43 位回调密钥'] }),
      });
    }
    return {
      creds: {
        corpId: input.corpId,
        agentId: input.agentId,
        corpSecret,
        kfSecret,
        callbackToken,
        encodingAesKey,
      },
      usedFallback,
    };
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
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomConnectionRepository.findBoundByTenant(tx, ctx.tenantId),
      );
      const { creds } = mergeCredsWithExisting(input, existing);
      return deps.gateway.probePermissions(creds);
    },

    /** 在线重新探测当前已绑定连接的分项权限，并同步更新状态与检测结果（无需重填密钥） */
    async reprobeCurrentConnection(ctx: TenantContext): Promise<WecomProbeResult> {
      await assertCanManageTenantConfig(ctx);
      const bound = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomConnectionRepository.findBoundByTenant(tx, ctx.tenantId),
      );
      if (!bound || !bound.encryptedCredentials) {
        throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '当前尚未绑定企业微信连接' });
      }
      const creds = decryptCreds(bound);
      const probeResult = await deps.gateway.probePermissions(creds);
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const locked = await wecomConnectionRepository.lockBoundByTenant(tx, ctx.tenantId);
        if (!locked || locked.id !== bound.id) return;
        await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, locked.id, {
          status: probeResult.ok ? 'ACTIVE' : 'ERROR',
          probeResultJson: probeResult as unknown as Record<string, unknown>,
          bumpVersion: true,
        });
      });
      return probeResult;
    },

    async saveConnection(ctx: TenantContext, input: SaveWecomConnectionBody) {
      await assertCanManageTenantConfig(ctx);
      const snapshotBound = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomConnectionRepository.findBoundByTenant(tx, ctx.tenantId),
      );
      const { creds, usedFallback } = mergeCredsWithExisting(input, snapshotBound);
      const probeResult = await deps.gateway.probePermissions(creds);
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
          corpSecret: creds.corpSecret,
          kfSecret: creds.kfSecret,
          callbackToken: creds.callbackToken,
          encodingAesKey: creds.encodingAesKey,
        },
        deps.keyRing,
      );

      let oldConnId: WecomConnectionId | null = null;
      const saved = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await wecomConnectionRepository.lockBoundByTenant(tx, ctx.tenantId);
        // 持锁二次复核：若并发期间连接变化或主体切换且本次存在任意留空凭据（含 kfSecret），拒绝沿用旧主体密钥
        if (usedFallback && (!existing || existing.id !== snapshotBound?.id || existing.corpId !== input.corpId)) {
          throw AppError.validation({ corpSecret: ['企业主体已变更，请重新填写完整应用与回调密钥'] });
        }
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
            autoWakeupEnabled: false,
            autoMomentsEnabled: false,
            autoGroupHealthEnabled: false,
            bumpVersion: true,
            bumpSidebarRevocationEpoch: true,
          });
          // R2-P1-6 / R4-P2-1：换主体断开旧连接时同事务清理旧校验文件、取消同步并暂停全部 4 类企微巡检
          await wecomSidebarRepository.deleteVerifyFileByConnection(tx, ctx.tenantId, existing.id);
          await wecomNurtureSyncRepository.cancelActiveSyncRunsByConnection(tx, ctx.tenantId, existing.id);
          await proactiveRoutineRepository.pauseActiveByTypesInTx(
            tx,
            ctx.tenantId,
            ['WECOM_WAKEUP_SCAN', 'WECOM_MOMENTS_SCHEDULE', 'WECOM_FEEDBACK_CLUSTER', 'WECOM_GROUP_HEALTH_PATROL'],
            '企业微信主体已切换，自动暂停企微巡检',
          );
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
        const active = await wecomConnectionRepository.lockBoundByTenant(tx, ctx.tenantId);
        if (!active) {
          throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '当前未绑定企微连接' });
        }
        await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, active.id, {
          status: 'DISCONNECTED',
          encryptedCredentials: '',
          tagPolicyJson: DEFAULT_WECOM_TAG_POLICY,
          autoWakeupEnabled: false,
          autoMomentsEnabled: false,
          autoGroupHealthEnabled: false,
          bumpVersion: true,
          bumpSidebarRevocationEpoch: true,
        });
        // P0-03 / P1-03 / R2-P1-6：解绑短事务直接清理校验文件、取消活跃存量同步并暂停 4 类企微巡检
        await wecomSidebarRepository.deleteVerifyFileByConnection(tx, ctx.tenantId, active.id);
        await wecomNurtureSyncRepository.cancelActiveSyncRunsByConnection(tx, ctx.tenantId, active.id);
        await proactiveRoutineRepository.pauseActiveByTypesInTx(
          tx,
          ctx.tenantId,
          ['WECOM_WAKEUP_SCAN', 'WECOM_MOMENTS_SCHEDULE', 'WECOM_FEEDBACK_CLUSTER', 'WECOM_GROUP_HEALTH_PATROL'],
          '企业微信连接已解绑，自动暂停企微巡检',
        );
        return active.id;
      });
      await deps.gateway.invalidateAccessToken(ctx.tenantId, disconnectedId);
    },

    async syncResources(ctx: TenantContext) {
      await assertCanManageTenantConfig(ctx);
      const active = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomConnectionRepository.findBoundByTenant(tx, ctx.tenantId),
      );
      if (!active) {
        throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '请先绑定企业微信连接' });
      }
      return syncResourcesForConnection(ctx, active, ctx.storeId ?? null);
    },

    async getConnectionSummary(ctx: TenantContext) {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const active = await wecomConnectionRepository.findBoundByTenant(tx, ctx.tenantId);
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
          sidebarDomain: active.sidebarDomain,
          sidebarDomainVerifiedAt: active.sidebarDomainVerifiedAt,
          sidebarAllowAllActiveMembers: active.sidebarAllowAllActiveMembers,
          autoGroupHealthEnabled: active.autoGroupHealthEnabled,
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
      // R3-P2-3：保留 allowRealBinding 403 + connector.manage，严防店长提权绑老板或劫持他店成员，老板亦校验目标引用有效性
      const planCode = await deps.getTenantPlanCode(ctx);
      const ent = getWecomPlanEntitlements(planCode);
      if (!ent.allowRealBinding) {
        throw AppError.of({
          code: 'WECOM_PLAN_REQUIRED',
          httpStatus: 403,
          message: '体验版仅支持沙箱预览，请升级套餐后管理企微成员绑定',
          action: 'UPGRADE_PLAN',
        });
      }
      assertPermission(ctx, 'connector.manage');
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const member = await wecomConnectionRepository.findMemberById(tx, ctx.tenantId, memberId);
        if (!member) throw AppError.notFound('未找到指定企微成员');

        if (patch.storeId) {
          const targetStore = await storeRepository.findById(tx, ctx.tenantId, patch.storeId);
          if (!targetStore || targetStore.deletedAt || targetStore.status !== 'ACTIVE') {
            throw AppError.validation({ storeId: ['目标门店不存在或已冻结'] });
          }
        }
        let targetUserRole: string | null = null;
        let targetUserStoreId: StoreId | null = null;
        if (patch.boundUserId) {
          const targetUser = await userRepository.findById(tx, ctx.tenantId, patch.boundUserId);
          if (!targetUser || targetUser.status !== 'ACTIVE' || targetUser.role === 'platform_admin') {
            throw AppError.validation({ boundUserId: ['目标畅营家账号不存在、已停用或不可绑定'] });
          }
          targetUserRole = targetUser.role;
          targetUserStoreId = (targetUser.storeId as StoreId | null) ?? null;
        }

        if (ctx.role !== 'tenant_owner') {
          if (!ctx.storeId) {
            throw AppError.forbidden('当前账号未分配门店，无法管理企微成员');
          }
          if (member.storeId && member.storeId !== ctx.storeId) {
            throw AppError.forbidden('仅允许管理本门店或未分店的企微成员');
          }
          if (member.boundUserId) {
            const origUser = await userRepository.findById(tx, ctx.tenantId, member.boundUserId);
            if (origUser && (origUser.role === 'tenant_owner' || (origUser.storeId && origUser.storeId !== ctx.storeId))) {
              throw AppError.forbidden('无权修改企业主或其他门店成员的绑定关系');
            }
          }
          if (patch.storeId && patch.storeId !== ctx.storeId) {
            throw AppError.forbidden('店长仅可将成员分配至本门店');
          }
          if (patch.boundUserId) {
            if (targetUserRole === 'tenant_owner' || targetUserStoreId !== ctx.storeId) {
              throw AppError.forbidden('店长仅可绑定本门店的普通畅营家账号，禁止绑定企业主或他店账号');
            }
          }
        }

        const saved = await wecomConnectionRepository.bindMember(tx, ctx.tenantId, memberId, patch);
        if (!saved) throw AppError.notFound('未找到指定企微成员');
        return saved;
      });
      if (deps.onMemberSessionsEvict) {
        await deps.onMemberSessionsEvict(ctx.tenantId, memberId);
      }
      return updated;
    },
  };
}
