import {
  AppError,
  hasAllPermissions,
  type DesktopSlotId,
  type PermissionCode,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
  type ViralPlanEntitlements,
} from '@lingshu/shared';
import { getViralPlanEntitlements } from '@lingshu/billing';
import {
  listAssets,
  desktopRepository,
  subscriptionRepository,
  tenantRepository,
  userRepository,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import {
  createViralDraftService,
  createViralPublishService,
  createViralRadarService,
  createViralRoiService,
  type ViralContentAiPort,
  type ViralCoreDeps,
} from '@lingshu/core-domains/viral';
import { createAssetDistribution } from '@lingshu/core-domains/assets';
import {
  createLeadAttributionQueryService,
  createLeadAttributionRuleSyncService,
} from '@lingshu/core-domains/lead';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { ComplianceGuardService } from '@lingshu/compliance';

export interface CreateViralModuleDeps {
  readonly db: LingShuDb;
  readonly creditQueryPort: CreditQueryPort;
  readonly complianceGuard: ComplianceGuardService;
  readonly assetVersion: (tenantId: TenantId) => Promise<string>;
  readonly cancelDesktopExecution?: (tenantId: TenantId, desktopExecutionId: string, reason: string) => Promise<void>;
  readonly dispatchDesktopPublish?: NonNullable<ViralCoreDeps['hands']['dispatchPublishExecution']>;
  readonly creditSettlement?: ViralCoreDeps['creditSettlement'];
  readonly contentAi?: ViralContentAiPort;
}

/** 显式工厂装配 Feature 931 全套业务服务（严禁跨域直查表，全部通过 Port 注入） */
export function createViralModule(deps: CreateViralModuleDeps) {
  const assetDist = createAssetDistribution({ db: deps.db, version: deps.assetVersion });
  const leadRuleSync = createLeadAttributionRuleSyncService();
  const leadQuery = createLeadAttributionQueryService({ db: deps.db });

  const coreDeps: ViralCoreDeps = {
    db: deps.db,
    creditGate: {
      async getSpendablePoints(ctx: TenantContext): Promise<number> {
        const summary = await deps.creditQueryPort.getAccountSummary(ctx);
        return summary.signedNetAvailablePoints;
      },
    },
    compliance: {
      async checkFields(ctx, fields) {
        const res = await deps.complianceGuard.checkFields(ctx, {
          channel: 'GENERAL',
          fields,
          scene: 'public_publish',
        });
        const status = res.decision === 'BLOCK' ? 'BLOCKED' : res.decision === 'WARN' ? 'WARNING' : 'PASS';
        return {
          status,
          hits: res.fields.flatMap((f) =>
            f.hits.map((h) => ({
              field: f.fieldPath,
              matchedText: h.matchedText,
              severity: h.severity,
            })),
          ),
        };
      },
    },
    assets: {
      async syncAssetReferencesInTx(tx, tenantId, ctx, items, options) {
        await assetDist.syncAssetReferencesInTx(tx, tenantId, ctx, items, options);
        return { count: items.length };
      },
      syncAssetReferencesSystemInTx: (tx, tenantId, items) =>
        assetDist.syncAssetReferencesSystemInTx(tx, tenantId, items),
      recordAssetUsageSystemInTx: (tx, tenantId, item) =>
        assetDist.recordAssetUsageSystemInTx(tx, tenantId, item),
      syncWorkAttributionContributionInTx: (tx, tenantId, input) =>
        assetDist.syncWorkAttributionContributionInTx(tx, tenantId, input),
      async pickCandidateAssets(tx, tenantId, input) {
        const res = await listAssets(tx, tenantId, input.storeId, {
          sort: 'latest',
          status: 'ACTIVE',
          limit: input.limit,
        });
        return res.items.map((item) => ({
          id: item.id as import('@lingshu/shared').AssetId,
          title: item.title,
        }));
      },
    },
    hands: {
      async assertSlotAuthorizedForPublish(tx, tenantId, input) {
        const slot = await desktopRepository.findSlotById(tx, tenantId, input.slotId);
        if (!slot) throw AppError.notFound('目标桌面端账号槽位不存在');
        if (slot.storeId && slot.storeId !== input.storeId) {
          throw AppError.forbidden('目标账号槽位不属于当前门店，禁止跨店发布');
        }
        if (slot.platform !== input.platform) {
          throw AppError.validation({ accountSlotId: ['目标账号槽位与发布平台不匹配'] });
        }
        // P0-6：校验所属桌面设备仍处于 ACTIVE 状态，防停用/解绑设备放行
        const device = await desktopRepository.findDeviceById(tx, tenantId, slot.deviceId as never);
        if (!device || device.status !== 'ACTIVE') {
          throw AppError.forbidden('目标桌面设备已离线或停用，禁止外发');
        }
        return { accountDisplayName: slot.accountLabel || `${slot.platform}账号` };
      },
      dispatchPublishExecution: deps.dispatchDesktopPublish,
      async cancelExecutionBestEffort(tenantId, desktopExecutionId, reason) {
        if (deps.cancelDesktopExecution) {
          await deps.cancelDesktopExecution(tenantId, desktopExecutionId, reason).catch(() => {});
        }
      },
    },
    entitlements: {
      async resolve(tx: TenantTx, tenantId: TenantId) {
        const [tenant, sub] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          subscriptionRepository.findByTenant(tx, tenantId),
        ]);
        const planCode = ((sub?.planCode ?? 'TRIAL') as PlanCode);
        const baseViral = getViralPlanEntitlements(planCode);
        const snap = (tenant?.entitlementsSnapshot ?? {}) as { viral?: Partial<ViralPlanEntitlements> };
        const viral: ViralPlanEntitlements = {
          ...baseViral,
          ...(snap.viral ?? {}),
        };
        const now = new Date();
        return {
          planCode,
          viral,
          currentPeriodStart: sub?.currentPeriodStart ?? new Date(now.getTime() - 86_400_000),
          currentPeriodEnd: sub?.currentPeriodEnd ?? new Date(now.getTime() + 30 * 86_400_000),
        };
      },
    },
    actorVerifier: {
      /** R2-P1-4：事务开头 DB 级实时核验操作者 ACTIVE / 双权限 / 门店归属与租户非冻结 */
      async assertActorAndTenantActiveInTx(
        tx: TenantTx,
        ctx: TenantContext,
        storeId: StoreId,
        requiredPermissions: readonly PermissionCode[],
      ) {
        const [tenant, user] = await Promise.all([
          tenantRepository.findById(tx, ctx.tenantId),
          userRepository.findById(tx, ctx.tenantId, ctx.userId),
        ]);
        if (!tenant || tenant.status === 'FROZEN_READONLY' || tenant.status === 'ARCHIVED' || tenant.status === 'INACTIVE') {
          throw AppError.of({
            code: 'TENANT_FROZEN_READONLY',
            httpStatus: 403,
            message: '当前企业处于只读冻结状态，仅允许查看与复盘，禁止写操作',
          });
        }
        if (!user || user.status !== 'ACTIVE') {
          throw AppError.of({
            code: 'AUTH_ACCOUNT_DISABLED',
            httpStatus: 403,
            message: '当前操作账号已被停用或移除，请重新登录',
          });
        }
        if (!hasAllPermissions(user.role, requiredPermissions)) {
          throw AppError.forbidden('当前账号权限已变更，无权执行此操作');
        }
        if (user.role !== 'tenant_owner' && user.storeId !== storeId) {
          throw AppError.forbidden('当前账号无权跨门店操作该资源');
        }
      },
      /** P0-6：pre-submit-check 无 Session 场景按 authorizerUserId 查 DB 复核租户/账号/双权限仍有效 */
      async assertAuthorizerActiveInTx(
        tx: TenantTx,
        tenantId: TenantId,
        authorizerUserId: UserId,
        storeId: StoreId,
        requiredPermissions: readonly PermissionCode[],
      ) {
        const [tenant, user] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          userRepository.findById(tx, tenantId, authorizerUserId),
        ]);
        if (!tenant || tenant.status === 'FROZEN_READONLY' || tenant.status === 'ARCHIVED' || tenant.status === 'INACTIVE') {
          throw AppError.of({
            code: 'TENANT_FROZEN_READONLY',
            httpStatus: 403,
            message: '当前企业已冻结或停用，中止提交',
          });
        }
        if (!user || user.status !== 'ACTIVE') {
          throw AppError.of({
            code: 'AUTH_ACCOUNT_DISABLED',
            httpStatus: 403,
            message: '授权人账号已停用或撤权，中止提交',
          });
        }
        if (!hasAllPermissions(user.role, requiredPermissions)) {
          throw AppError.forbidden('授权人权限已撤销，中止提交');
        }
        if (user.role !== 'tenant_owner' && user.storeId !== storeId) {
          throw AppError.forbidden('授权人门店归属已变更，中止提交');
        }
      },
    },
    creditSettlement: deps.creditSettlement,
    contentAi: deps.contentAi,
    leadRuleSync,
    leadQuery,
  };

  return {
    radarService: createViralRadarService(coreDeps),
    draftService: createViralDraftService(coreDeps),
    publishService: createViralPublishService(coreDeps),
    roiService: createViralRoiService(coreDeps),
  };
}

export type ViralModule = ReturnType<typeof createViralModule>;
export type { DesktopSlotId, UserId };
export { getViralPlanEntitlements };
