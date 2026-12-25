import { getGeoIndustryPlaybook } from '../domain/geo-industry-playbook.js';
import { publicCheckFields } from '../domain/geo-anchor-gate.js';
import {
  AppError,
  assertPermission,
  AssetIdSchema,
  type AssetId,
  type GeoAnchorPageId,
  type GeoComplianceState,
  type GeoTemplateCode,
  type StoreId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import { getGeoPlanEntitlements } from '@lingshu/billing';
import {
  geoProbeRepository,
  geoPublicRepository,
  geoRepository,
  lockAssetQuota,
  proactiveRoutineRepository,
  storeRepository,
  wecomChannelEntryRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type GeoAnchorPageRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import {
  checkAnchorFactsComplete,
  evaluateAnchorIndexability,
} from '../domain/geo-anchor-gate.js';
import { selectRetainedStoreOnDowngrade } from '../domain/geo-downgrade.js';
import { validateGeoSlug } from '../domain/geo-slug.js';
import type {
  GeoAssetIntegrationPort,
  GeoAssetReferenceInput,
  GeoComplianceCheckPort,
  GeoPublicCachePort,
  GeoSubscriptionReaderPort,
} from '../ports.js';

export interface GeoAnchorServiceDeps {
  readonly db: LingShuDb;
  readonly subscriptionReader: GeoSubscriptionReaderPort;
  /** 强制必填：禁止在缺失 980 合规端口时静默放行 PASS */
  readonly complianceCheck: GeoComplianceCheckPort;
  readonly profileReader?: import('../ports.js').GeoBusinessProfileReaderPort;
  readonly publicCache?: GeoPublicCachePort;
  /** 932 素材库闭环端口：名片发布/更换封面或企微码时自动登记或释放素材引用保护 */
  readonly assetPort?: GeoAssetIntegrationPort;
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string; cause?: { code?: string } }).code ?? (err as { cause?: { code?: string } }).cause?.code;
  return code === '23505';
}

const DOWNGRADE_GRACE_MS = 7 * 24 * 60 * 60_000;

export function createGeoAnchorService(deps: GeoAnchorServiceDeps) {
  async function invalidateSlugsAndIndex(
    pairs: ReadonlyArray<{ readonly tenantSlug: string; readonly storeSlug?: string | null }>,
  ): Promise<void> {
    if (!deps.publicCache) return;
    await Promise.all(pairs.map((p) => deps.publicCache!.invalidateAnchorSlug(p.tenantSlug, p.storeSlug)));
    await deps.publicCache.bumpIndexVersion();
  }

  return {
    async listAnchorPages(ctx: TenantContext): Promise<GeoAnchorPageRow[]> {
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.listAnchorPages(tx, ctx.tenantId),
      );
    },

    /** 创建或编辑名片页草稿（含全局 Slug 冲突与防他租户抢占检测、乐观锁、301 压平、980 强制预检） */
    async upsertAnchorPage(
      ctx: TenantContext,
      input: {
        readonly storeId?: StoreId | null;
        readonly tenantSlug: string;
        readonly storeSlug?: string | null;
        readonly city?: string | null;
        readonly industryCode?: string | null;
        readonly templateCode: GeoTemplateCode;
        readonly draftSnapshot: Record<string, unknown>;
        readonly conversionConfig?: Record<string, unknown>;
        readonly expectedSnapshotVersion?: number;
      },
    ): Promise<GeoAnchorPageRow> {
      const tenantSlug = validateGeoSlug(input.tenantSlug, '企业路径');
      const storeSlug = input.storeSlug ? validateGeoSlug(input.storeSlug, '门店路径') : null;

      // BR-01 多店隔离：非老板角色严禁跨店或编辑租户级（null）名片草稿
      let effectiveStoreId: StoreId | null;
      if (ctx.role !== 'tenant_owner') {
        if (!ctx.storeId) {
          throw AppError.forbidden('当前角色仅允许在已分配门店下编辑品牌名片草稿');
        }
        if (input.storeId !== undefined && input.storeId !== ctx.storeId) {
          throw AppError.forbidden('当前角色仅允许编辑所属门店的品牌名片草稿');
        }
        effectiveStoreId = ctx.storeId;
      } else {
        effectiveStoreId = input.storeId === undefined ? (ctx.storeId ?? null) : input.storeId;
      }

      const existingPre = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        if (effectiveStoreId !== null) {
          const store = await storeRepository.findById(tx, ctx.tenantId, effectiveStoreId);
          if (!store) {
            throw AppError.of({
              code: 'RESOURCE_NOT_FOUND',
              httpStatus: 404,
              message: '目标门店不存在或无权访问',
            });
          }
          if (store.status === 'FROZEN') {
            throw AppError.of({
              code: 'STORE_FROZEN',
              httpStatus: 422,
              message: '目标门店已冻结，无法编辑品牌名片草稿',
            });
          }
        }
        return geoRepository.findAnchorPageByStore(tx, ctx.tenantId, effectiveStoreId);
      });

      // 全局唯一与防跨租户抢占检测（PlatformTx 只读，后续落库时仍兜底捕获 23505 转 409）
      const conflict = await withPlatformAdminTransaction(deps.db, (ptx) =>
        geoPublicRepository.checkSlugConflictPlatform(ptx, {
          tenantId: ctx.tenantId,
          excludeAnchorPageId: existingPre?.id as GeoAnchorPageId | undefined,
          tenantSlug,
          storeSlug,
        }),
      );
      if (conflict.conflict) {
        throw new AppError({
          code: 'GEO_SLUG_CONFLICT',
          httpStatus: 409,
          message:
            conflict.reason === 'REDIRECT_RESERVED_BY_OTHER'
              ? '该路径为其他商家的历史重定向路径，不可占用，请更换'
              : '该路径已被占用，请更换',
        });
      }

      // 联系方式随草稿版本审批，不能让未通过审核的活码提前覆盖线上版本。
      const profile = await deps.profileReader?.readStoreProfile(ctx.tenantId, effectiveStoreId);
      const classification = getGeoIndustryPlaybook(
        profile?.industryCode ?? input.industryCode ?? existingPre?.industryCode,
        profile ? profile.subIndustryCode : existingPre?.subIndustryCode,
      );
      const config = input.conversionConfig ?? existingPre?.conversionConfigJson ?? {};
      // CHG-02 / P1-3：校验 930 微信客服链接白名单，并在选用 930 入口时自动填充二维码/客服链接
      let resolvedWecomQrUrl = (input.draftSnapshot.wecomQrUrl ?? config.wecomQrUrl ?? config.wechatQrUrl ?? '') as string;
      let resolvedWecomKfUrl = (input.draftSnapshot.wecomKfUrl ?? config.wecomKfUrl ?? '') as string;
      const wecomEntryId = (config.wecomChannelEntryId ?? input.draftSnapshot.wecomChannelEntryId) as
        | import('@lingshu/shared').WecomChannelEntryId
        | undefined;
      if (wecomEntryId) {
        const entry = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomChannelEntryRepository.findById(tx, ctx.tenantId, wecomEntryId),
        );
        if (!entry || !entry.isEnabled) {
          throw AppError.validation({ wecomChannelEntryId: ['所选企微活码或客服入口不存在或已停用'] });
        }
        if (
          (effectiveStoreId && entry.storeId !== effectiveStoreId) ||
          (ctx.role !== 'tenant_owner' && ctx.storeId && entry.storeId !== ctx.storeId)
        ) {
          throw AppError.forbidden('所选企微入口不属于当前门店');
        }
        if (entry.qrCodeUrl && !resolvedWecomQrUrl) resolvedWecomQrUrl = entry.qrCodeUrl;
        if (entry.kfUrl && !resolvedWecomKfUrl) resolvedWecomKfUrl = entry.kfUrl;
      }
      if (resolvedWecomKfUrl && !resolvedWecomKfUrl.startsWith('https://work.weixin.qq.com/')) {
        throw AppError.validation({ wecomKfUrl: ['微信客服链接必须以 https://work.weixin.qq.com/ 开头'] });
      }
      const snapshot: Record<string, unknown> = {
        ...input.draftSnapshot,
        _route:{tenantSlug,storeSlug,city:input.city??existingPre?.city??null,industryCode:classification.industry,templateCode:input.templateCode},
        contactPhone: input.draftSnapshot.contactPhone ?? config.phone ?? '',
        wecomQrUrl: resolvedWecomQrUrl,
        ...(resolvedWecomKfUrl ? { wecomKfUrl: resolvedWecomKfUrl } : {}),
        ...(wecomEntryId ? { wecomChannelEntryId: wecomEntryId } : {}),
        leadFormEnabled: input.draftSnapshot.leadFormEnabled ?? config.leadFormEnabled ?? true,
      };
      // 强制 980 合规预检（严禁静默 PASS）
      const textFields=publicCheckFields(snapshot);
      const checkRes = await deps.complianceCheck.checkFields(ctx, textFields);
      const complianceState: GeoComplianceState = checkRes.passed ? 'PASS' : 'REJECTED';

      const factsComplete = checkAnchorFactsComplete(snapshot);
      let oldSlugPair: { tenantSlug: string; storeSlug: string | null } | null = null;

      let saved: GeoAnchorPageRow;
      try {
        saved = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const found = await geoRepository.findAnchorPageByStore(tx, ctx.tenantId, effectiveStoreId);
          const locked = found
            ? await geoRepository.lockAnchorPageById(tx, ctx.tenantId, found.id as GeoAnchorPageId)
            : null;
          if (!locked) {
            return geoRepository.createAnchorPage(tx, ctx.tenantId, {
              storeId: effectiveStoreId,
              tenantSlug,
              storeSlug,
              city: input.city ?? null,
              industryCode: classification.industry,
              subIndustryCode: classification.subIndustry,
              templateCode: input.templateCode,
              indexState: 'PREVIEW_NOINDEX',
              complianceState,
              factsComplete,
              approvedForPublish: false,
              draftSnapshotJson: snapshot,
              publishedSnapshotJson: null,
              conversionConfigJson: {},
            });
          }

          if (
            input.expectedSnapshotVersion !== undefined &&
            locked.snapshotVersion !== input.expectedSnapshotVersion
          ) {
            throw new AppError({
              code: 'RESOURCE_CONFLICT',
              httpStatus: 409,
              message: '名片页已被他人或保鲜任务更新，请刷新最新版本后再保存',
            });
          }

          oldSlugPair = { tenantSlug: locked.tenantSlug, storeSlug: locked.storeSlug };
          // 公开路由与模板必须和审批的快照一起切换。
          return (await geoRepository.updateAnchorPage(tx,ctx.tenantId,locked.id as GeoAnchorPageId,{
            pendingDiffJson:null,
            complianceState,
            factsComplete,
            snapshotVersion: locked.snapshotVersion + 1,
            draftSnapshotJson: snapshot,
          }))!;
        });
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError({
            code: 'GEO_SLUG_CONFLICT',
            httpStatus: 409,
            message: '该路径已被并发抢占，请更换其他路径',
          });
        }
        throw err;
      }

      const pairsToClear = [{ tenantSlug, storeSlug }, ...(oldSlugPair ? [oldSlugPair] : [])];
      await invalidateSlugsAndIndex(pairsToClear);
      return saved;
    },

    /** L2 确认上线或确认活页同步（严格执行 7 态白名单防连坐门禁） */
    async publishAnchorPage(ctx: TenantContext, anchorPageId: GeoAnchorPageId, expectedVersion?: number): Promise<GeoAnchorPageRow> {
      const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
      const entitlements = getGeoPlanEntitlements(sub.planCode);
      const now = new Date();
      const previous:{tenantSlug:string;storeSlug:string|null}[]=[];
      let pendingFallbackRefs: GeoAssetReferenceInput[] = [];

      const updated = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        // 与 manage.edit / settlement.publish 统一顶级锁序：在锁 geo_tenant_states / geo_anchor_pages 之前先持可重入租户资产咨询锁，杜绝跨表 AB-BA 死锁。
        if (deps.assetPort) {
          await lockAssetQuota(tx, ctx.tenantId);
        }
        // 先锁 geo_tenant_states 串行化同租户上线配额核验，杜绝 READ COMMITTED 并发突破 maxIndexedStores
        await geoProbeRepository.lockOrCreateTenantState(tx, ctx.tenantId);
        const page = await geoRepository.lockAnchorPageById(tx, ctx.tenantId, anchorPageId);
        if (!page) throw new AppError({ code: 'GEO_ANCHOR_NOT_FOUND', httpStatus: 404, message: '未找到该托管名片页' });
        const prevPublished = (page.publishedSnapshotJson ?? null) as Record<string, unknown> | null;
        if (expectedVersion !== undefined && expectedVersion !== page.snapshotVersion) {
          throw new AppError({ code: 'RESOURCE_CONFLICT', httpStatus: 409, message: '资料已变化，请重新核对后再发布' });
        }
        if (page.adminForceOffline) {
          throw new AppError({ code: 'GEO_ANCHOR_FORCE_OFFLINE', httpStatus: 403, message: '该名片页已被平台风控强制下线，无法自行上线' });
        }
        if (page.complianceState !== 'PASS') {
          throw new AppError({ code: 'GEO_ANCHOR_COMPLIANCE_REQUIRED', httpStatus: 400, message: '请先通过内容合规检查后再上线' });
        }
        if (!page.factsComplete) {
          throw new AppError({ code: 'GEO_ANCHOR_FACTS_INCOMPLETE', httpStatus: 400, message: '请补全门店名称、主营业务、城市与联系方式后再上线' });
        }

        const allPages = await geoRepository.listAnchorPages(tx, ctx.tenantId);
        const alreadyIndexedCount = allPages.filter(
          (p) => p.id !== page.id && p.indexState === 'INDEXABLE',
        ).length;
        const isWithinStoreIndexQuota = alreadyIndexedCount + 1 <= entitlements.maxIndexedStores;

        const gate = evaluateAnchorIndexability({
          planCode: sub.planCode,
          subscriptionStatus: sub.status,
          expiryGraceExpired: Boolean(sub.gracePeriodEnd && sub.gracePeriodEnd.getTime() < now.getTime()),
          isWithinStoreIndexQuota,
          complianceState: page.complianceState as GeoComplianceState,
          factsComplete: page.factsComplete,
          approvedForPublish: true,
          adminForceOffline: page.adminForceOffline,
        });

        const route=page.draftSnapshotJson?._route as Pick<GeoAnchorPageRow,'tenantSlug'|'storeSlug'|'templateCode'|'industryCode'|'city'>|undefined;
        const promote=gate.indexState==='INDEXABLE';
        if(promote && route && (route.tenantSlug!==page.tenantSlug||route.storeSlug!==page.storeSlug)){
          previous.push({tenantSlug:page.tenantSlug,storeSlug:page.storeSlug});
          await geoRepository.recordSlugRedirectAndFlatten(tx,ctx.tenantId,{anchorPageId,
            oldTenantSlug:page.tenantSlug,oldStoreSlug:page.storeSlug,newTenantSlug:route.tenantSlug,newStoreSlug:route.storeSlug});
        }
        const saved = (await geoRepository.updateAnchorPage(tx, ctx.tenantId, anchorPageId, {
          ...(promote&&route?{tenantSlug:route.tenantSlug,storeSlug:route.storeSlug,industryCode:page.industryCode ?? getGeoIndustryPlaybook(route.industryCode).industry,city:route.city,templateCode:route.templateCode}:{}),
          approvedForPublish: promote,
          indexState: gate.indexState,
          conversionConfigJson: !promote?page.conversionConfigJson:{
            phone: page.draftSnapshotJson?.contactPhone ?? page.conversionConfigJson.phone,
            wecomQrUrl: page.draftSnapshotJson?.wecomQrUrl ?? page.conversionConfigJson.wecomQrUrl ?? page.conversionConfigJson.wechatQrUrl,
            ...(page.draftSnapshotJson?.wecomKfUrl ?? page.conversionConfigJson.wecomKfUrl
              ? { wecomKfUrl: (page.draftSnapshotJson?.wecomKfUrl ?? page.conversionConfigJson.wecomKfUrl) as string }
              : {}),
            ...(page.draftSnapshotJson?.wecomChannelEntryId ?? page.conversionConfigJson.wecomChannelEntryId
              ? {
                  wecomChannelEntryId: (page.draftSnapshotJson?.wecomChannelEntryId ??
                    page.conversionConfigJson.wecomChannelEntryId) as string,
                }
              : {}),
            leadFormEnabled: page.draftSnapshotJson?.leadFormEnabled !== false,
          },
          snapshotVersion: page.snapshotVersion + 1,
          publishedSnapshotJson: gate.indexState === 'INDEXABLE' ? page.draftSnapshotJson ?? page.publishedSnapshotJson : page.publishedSnapshotJson,
          pendingDiffJson: null,
          publishedAt: promote?now:page.publishedAt,
        }))!;

        // 932 素材库双向闭环：在同一事务内原子校验素材存在性、门店归属兼容性与非 BLOCKED 合规态，并批量登记/释放引用，杜绝半状态。
        if (promote && deps.assetPort) {
          const nextSnap: Record<string, unknown> = (saved.publishedSnapshotJson ?? {}) as Record<string, unknown>;
          const prevSnap: Record<string, unknown> = prevPublished ?? {};
          const displayName = `GEO 品牌名片 · ${String(nextSnap.storeName || saved.tenantSlug)}`;
          const slots = [
            { field: 'coverAssetId', refType: 'GEO_ANCHOR_COVER' as const },
            { field: 'wecomQrAssetId', refType: 'GEO_ANCHOR_QR' as const },
          ];
          const refItems: GeoAssetReferenceInput[] = [];
          for (const { field, refType } of slots) {
            const prevId = AssetIdSchema.safeParse(prevSnap[field]).data;
            const nextId = AssetIdSchema.safeParse(nextSnap[field]).data;
            if (prevId && prevId !== nextId) {
              refItems.push({
                idempotencyKey: `geo_anchor_rel:${anchorPageId}:${refType}:${saved.snapshotVersion}:${prevId}`,
                assetId: prevId,
                refType,
                refId: anchorPageId,
                displayName,
                active: false,
                sequence: saved.snapshotVersion,
              });
            }
            if (nextId) {
              refItems.push({
                idempotencyKey: `geo_anchor_ref:${anchorPageId}:${refType}:${saved.snapshotVersion}:${nextId}`,
                assetId: nextId,
                refType,
                refId: anchorPageId,
                displayName,
                active: true,
                sequence: saved.snapshotVersion,
              });
            }
          }
          if (refItems.length > 0) {
            if (deps.assetPort.syncReferencesInTx) {
              await deps.assetPort.syncReferencesInTx(tx, ctx, refItems, {
                targetStoreId: (page.storeId as StoreId | null) ?? null,
              });
            } else {
              pendingFallbackRefs = refItems;
            }
          }
        }
        return saved;
      });

      if (pendingFallbackRefs.length > 0 && deps.assetPort) {
        await Promise.all(pendingFallbackRefs.map((item) => deps.assetPort!.registerOrReleaseReference(ctx, item)));
      }
      await invalidateSlugsAndIndex([...previous,{ tenantSlug: updated.tenantSlug, storeSlug: updated.storeSlug }]);
      return updated;
    },

    /** 932 双向闭环：当被线上名片引用的素材复检变为 BLOCKED 时，同事务下线受影响名片并标 REJECTED，由调用方在事务提交后清理公开缓存 */
    async handleBlockedAssetInTx(
      tx: TenantTx,
      ctx: TenantContext,
      anchorPageIds: readonly GeoAnchorPageId[],
    ): Promise<Array<{ readonly tenantSlug: string; readonly storeSlug: string | null }>> {
      return geoRepository.batchRejectAnchorsForBlockedAsset(tx, ctx.tenantId, anchorPageIds);
    },

    /** 事务提交后失效受影响名片的公开 SSR 缓存与索引版本号 */
    async invalidatePublicAnchors(
      pairs: ReadonlyArray<{ readonly tenantSlug: string; readonly storeSlug?: string | null }>,
    ): Promise<void> {
      if (pairs.length === 0) return;
      await invalidateSlugsAndIndex(pairs);
    },

    async updateAnchorSettings(
      ctx: TenantContext,
      anchorPageId: GeoAnchorPageId,
      autoRefreshOnCompliancePass: boolean,
    ): Promise<GeoAnchorPageRow> {
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.updateAnchorPage(tx, ctx.tenantId, anchorPageId, {
          autoRefreshOnCompliancePass,
        }),
      );
      if (!updated) throw new AppError({ code: 'GEO_ANCHOR_NOT_FOUND', httpStatus: 404, message: '未找到该托管名片页' });
      return updated;
    },

    /** PRO → LITE 7 天宽限期内由老板指定保留 1 家主力门店，其余切回 DOWNGRADED_NOINDEX */
    async retainStoreOnDowngrade(ctx: TenantContext, retainStoreId: StoreId): Promise<{ readonly demotedCount: number }> {
      const demotedSlugs: Array<{ tenantSlug: string; storeSlug: string | null }> = [];
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const pages = await geoRepository.listAnchorPages(tx, ctx.tenantId);
        const target = pages.find((p) => p.storeId === retainStoreId);
        if (!target) throw new AppError({ code: 'GEO_STORE_ANCHOR_NOT_FOUND', httpStatus: 404, message: '未找到该门店对应的名片页' });

        await geoProbeRepository.updateTenantState(tx, ctx.tenantId, {
          downgradeRetainedStoreId: retainStoreId,
          downgradeGraceDeadlineAt: null,
        });
        const toDemote = pages.filter((p) => p.id !== target.id && p.indexState === 'INDEXABLE');
        // 降级切至 DOWNGRADED_NOINDEX 时保留 publishedSnapshotJson 供续费/升级自动恢复，故故意保留素材引用保护以防误删。
        if (toDemote.length > 0) {
          await geoRepository.batchUpdateAnchorIndexState(
            tx,
            ctx.tenantId,
            toDemote.map((p) => p.id as GeoAnchorPageId),
            'DOWNGRADED_NOINDEX',
          );
          for (const p of toDemote) {
            demotedSlugs.push({ tenantSlug: p.tenantSlug, storeSlug: p.storeSlug });
          }
        }
      });
      if (demotedSlugs.length > 0) await invalidateSlugsAndIndex(demotedSlugs);
      return { demotedCount: demotedSlugs.length };
    },

    /** 订阅降级/到期/续费自愈对账（由 geo.lifecycle-reconcile 与 geo.lifecycle-sweep 共同调用） */
    async reconcileTenantLifecycle(
      tenantId: TenantId,
      leadsByStore30d: ReadonlyMap<string, number> = new Map(),
      now: Date = new Date(),
    ): Promise<{ readonly demotedCount: number; readonly graceStarted: boolean; readonly healed: boolean }> {
      const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(tenantId);
      const entitlements = getGeoPlanEntitlements(sub.planCode);
      const expiryGraceExpired = Boolean(sub.gracePeriodEnd && sub.gracePeriodEnd.getTime() < now.getTime());
      const subEligible =
        sub.planCode !== 'TRIAL' &&
        (sub.status === 'ACTIVE' ||
          sub.status === 'PENDING_DOWNGRADE' ||
          (sub.status === 'GRACE_PERIOD' && !expiryGraceExpired));

      const affectedSlugs: Array<{ tenantSlug: string; storeSlug: string | null }> = [];
      let graceStarted = false;
      let healed = false;

      await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const state = await geoProbeRepository.lockOrCreateTenantState(tx, tenantId);
        const pages = await geoRepository.listAnchorPages(tx, tenantId);
        const indexedPages = pages.filter((p) => p.indexState === 'INDEXABLE');

        // 若套餐不再支持周期桌面端真探针（如 PRO → LITE 或订阅到期），自动暂停 GEO_PERIODIC_PROBE 定时任务
        if (!subEligible || !entitlements.allowAutoRoutine) {
          await proactiveRoutineRepository.pauseActiveGeoPeriodicRoutines(tx, tenantId, 'PLAN_DOWNGRADED');
        }

        // 1. 订阅已到期/冻结/未激活：全部切回 DOWNGRADED_NOINDEX
        if (!subEligible) {
          if (indexedPages.length > 0) {
            await geoRepository.batchUpdateAnchorIndexState(
              tx,
              tenantId,
              indexedPages.map((p) => p.id as GeoAnchorPageId),
              'DOWNGRADED_NOINDEX',
            );
            for (const p of indexedPages) {
              affectedSlugs.push({ tenantSlug: p.tenantSlug, storeSlug: p.storeSlug });
            }
          }
          return;
        }

        // 2. 续费/升级自愈：若当前额度已覆盖全部已索引门店，自动清除降级宽限态
        if (indexedPages.length <= entitlements.maxIndexedStores) {
          if (state.downgradeGraceDeadlineAt || state.downgradeRetainedStoreId) {
            await geoProbeRepository.updateTenantState(tx, tenantId, {
              downgradeGraceDeadlineAt: null,
              downgradeSourcePlan: null,
              downgradeRetainedStoreId: null,
            });
            healed = true;
          }
          return;
        }

        // 3. PRO -> LITE 超门店收录上限：先给 7 天宽限期，超时自动按近 30 天线索 > 爬虫抓取选 1 家
        if (!state.downgradeGraceDeadlineAt) {
          await geoProbeRepository.updateTenantState(tx, tenantId, {
            downgradeGraceDeadlineAt: new Date(now.getTime() + DOWNGRADE_GRACE_MS),
            downgradeSourcePlan: sub.planCode,
          });
          graceStarted = true;
          return;
        }
        if (state.downgradeGraceDeadlineAt.getTime() > now.getTime()) return;

        const retained = selectRetainedStoreOnDowngrade(
          indexedPages.map((p) => ({
            anchorPageId: p.id as GeoAnchorPageId,
            storeId: (p.storeId as StoreId | null) ?? null,
            leads30d: p.storeId ? (leadsByStore30d.get(p.storeId) ?? 0) : 0,
            crawlerHits30d: p.crawlerHits30d,
            createdAtMs: p.createdAt.getTime(),
          })),
        );
        const demotePages = indexedPages.filter((p) => !retained || p.id !== retained.anchorPageId);
        if (demotePages.length > 0) {
          await geoRepository.batchUpdateAnchorIndexState(
            tx,
            tenantId,
            demotePages.map((p) => p.id as GeoAnchorPageId),
            'DOWNGRADED_NOINDEX',
          );
          for (const p of demotePages) {
            affectedSlugs.push({ tenantSlug: p.tenantSlug, storeSlug: p.storeSlug });
          }
        }
        await geoProbeRepository.updateTenantState(tx, tenantId, {
          downgradeGraceDeadlineAt: null,
          downgradeRetainedStoreId: retained?.storeId ?? null,
        });
      });

      if (affectedSlugs.length > 0) await invalidateSlugsAndIndex(affectedSlugs);
      return { demotedCount: affectedSlugs.length, graceStarted, healed };
    },

    /** 928 私域盲区一键反哺：仅写入目标门店 GEO 名片页草稿 FAQ（不修改已发布线上页，P1-07 / BR-09） */
    async appendFaqDraft(
      ctx: TenantContext,
      input: {
        readonly storeId: StoreId;
        readonly question: string;
        readonly answer: string;
        readonly idempotencyKey: string;
      },
    ): Promise<GeoAnchorPageRow> {
      assertPermission(ctx, 'content.generate');
      if (ctx.role !== 'tenant_owner' && ctx.storeId !== input.storeId) {
        throw AppError.forbidden('无权操作其他门店的 GEO 品牌名片页');
      }
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const store = await storeRepository.findById(tx, ctx.tenantId, input.storeId);
        if (!store || store.deletedAt) {
          throw AppError.notFound('目标门店不存在');
        }
        if (store.status === 'FROZEN') {
          throw AppError.of({ code: 'STORE_FROZEN', httpStatus: 403, message: '目标门店已冻结，暂不可写入 FAQ 草稿' });
        }
        const found = await geoRepository.findAnchorPageByStore(tx, ctx.tenantId, input.storeId);
        if (!found) {
          throw AppError.of({
            code: 'GEO_ANCHOR_NOT_FOUND',
            httpStatus: 404,
            message: '该门店尚未初始化 GEO 品牌名片页，请先创建名片页后再补进 FAQ 草稿',
          });
        }
        const locked = await geoRepository.lockAnchorPageById(tx, ctx.tenantId, found.id as GeoAnchorPageId);
        if (!locked) {
          throw AppError.of({ code: 'GEO_ANCHOR_NOT_FOUND', httpStatus: 404, message: '未找到目标品牌名片页' });
        }
        const draft = ((locked.draftSnapshotJson ?? {}) as Record<string, unknown>);
        const prevFaqs = Array.isArray(draft.faqs)
          ? (draft.faqs as Array<{ question: string; answer: string; sourceKey?: string }>)
          : [];
        if (prevFaqs.some((f) => f.sourceKey === input.idempotencyKey)) {
          return locked;
        }
        const nextFaqs = [
          ...prevFaqs,
          { question: input.question.trim(), answer: input.answer.trim(), sourceKey: input.idempotencyKey },
        ];
        const nextDraft = { ...draft, faqs: nextFaqs };
        const updated = await geoRepository.updateAnchorPage(tx, ctx.tenantId, locked.id as GeoAnchorPageId, {
          draftSnapshotJson: nextDraft,
          snapshotVersion: locked.snapshotVersion + 1,
        });
        return updated ?? locked;
      });
    },

    /** 927 企微侧边栏与入群欢迎语只读查询指定门店已发布的品牌名片页（934-CH-01） */
    async getPublishedBrandCardForWecom(
      ctx: TenantContext,
      storeId: StoreId,
      publicBaseUrl?: string,
    ): Promise<{
      readonly published: boolean;
      readonly anchorPageId: GeoAnchorPageId;
      readonly storeId: StoreId;
      readonly storeName: string;
      readonly title: string;
      readonly desc: string;
      readonly url: string;
      readonly picurl: string;
    } | null> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [page, store] = await Promise.all([
          geoRepository.findAnchorPageByStore(tx, ctx.tenantId, storeId),
          storeRepository.findById(tx, ctx.tenantId, storeId),
        ]);
        if (!page || !store || store.deletedAt || store.status !== 'ACTIVE') return null;
        const published = page.indexState === 'INDEXABLE' && Boolean(page.publishedSnapshotJson);
        const snap = (page.publishedSnapshotJson ?? page.draftSnapshotJson ?? {}) as Record<string, unknown>;
        const base = (publicBaseUrl || 'https://lingshu.ai').replace(/\/+$/, '');
        const slugPath = page.storeSlug
          ? `/p/${encodeURIComponent(page.tenantSlug)}/${encodeURIComponent(page.storeSlug)}`
          : `/p/${encodeURIComponent(page.tenantSlug)}`;
        const title = String(snap.brandTitle || snap.storeName || store.name || '门店品牌名片').slice(0, 64);
        const desc = String(snap.tagline || snap.summary || `${store.name} · 官方认证品牌名片`).slice(0, 120);
        const picurl = typeof snap.coverUrl === 'string' && snap.coverUrl.startsWith('http')
          ? snap.coverUrl
          : `${base}/og-default.png`;
        return {
          published,
          anchorPageId: page.id as GeoAnchorPageId,
          storeId,
          storeName: store.name,
          title,
          desc,
          url: `${base}${slugPath}`,
          picurl,
        };
      });
    },
  };
}
