import {ApiResult} from '@lingshu/shared';
import type { FastifyInstance } from 'fastify';
import {
  normalizeLegacyGeoIndustryCode, isValidSubIndustry,
  AdminForceOfflineAnchorBodySchema,
  AppError,
  GeoAnchorPageIdSchema,
  IdFactory,
  type Logger,
  type TenantId,
} from '@lingshu/shared';
import {
  auditRepository,
  geoPublicRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { GeoPublicCachePort } from '@lingshu/core-domains/geo';
import type { AuthGuards } from '../../plugins/auth-guard.js';

export interface AdminGeoRoutesDeps {
  readonly db: LingShuDb;
  readonly guards: AuthGuards;
  readonly publicCache: GeoPublicCachePort;
  readonly logger?: Logger;
  readonly notifyTenantForceOffline?: (
    tenantId: TenantId,
    input: { readonly anchorPageId: string; readonly offline: boolean; readonly reason?: string },
  ) => Promise<void>;
}

/**
 * 管理端 GEO 托管域风控与脱敏信源图谱 API 路由（/api/v1/admin/geo/*，强制 PlatformTx）
 */
export function registerAdminGeoRoutes(app: FastifyInstance, deps: AdminGeoRoutesDeps): void {
  const { guards } = deps;

  app.get(
    '/geo/anchor-pages',
    { preHandler: [guards.requireAdminAuth({ permission: 'admin.overview.read' })] },
    async (req) => {
      const q = (req.query ?? {}) as { indexState?: string; limit?: string; offset?: string };
      const rows = await withPlatformAdminTransaction(deps.db, (ptx) =>
        geoPublicRepository.listAnchorPagesForAdminPlatform(ptx, {
          indexState: q.indexState,
          limit: q.limit ? Number(q.limit) : 50,
          offset: q.offset ? Number(q.offset) : 0,
        }),
      );
      return ApiResult.ok({ data: rows },req.traceId);
    },
  );

  app.post(
    '/geo/anchor-pages/:id/force-offline',
    { preHandler: [guards.requireAdminAuth({ permission: 'admin.compliance.manage' })] },
    async (req) => {
      const anchorPageId = GeoAnchorPageIdSchema.parse((req.params as { id: string }).id);
      const body = AdminForceOfflineAnchorBodySchema.parse(req.body);
      const actorUserId = req.tenantContext!.userId;

      // 同事务执行强制下线并写入平台风控审计日志（AC-10）
      const updated = await withPlatformAdminTransaction(deps.db, async (ptx) => {
        const row = await geoPublicRepository.setAdminForceOfflinePlatform(
          ptx,
          anchorPageId,
          body.offline,
          body.reason,
        );
        if (!row) return null;
        await auditRepository.append(ptx, {
          tenantId: row.tenantId,
          actorUserId,
          action: body.offline ? 'geo.anchor.force_offline' : 'geo.anchor.restore_online',
          targetType: 'geo_anchor_page',
          targetId: row.id,
          traceId: req.traceId ?? IdFactory.trace(),
          clientIp: req.ip,
          afterSnapshot: {
            offline: body.offline,
            reason: body.reason ?? null,
            tenantSlug: row.tenantSlug,
            storeSlug: row.storeSlug,
          },
        });
        return row;
      });
      if (!updated) {
        throw new AppError({ code: 'GEO_ANCHOR_NOT_FOUND', httpStatus: 404, message: '未找到该托管名片页' });
      }

      // 同步双清 HTML + llms.txt 缓存并递增 index_ver（≤ 3s 生效）
      await deps.publicCache.invalidateAnchorSlug(updated.tenantSlug, updated.storeSlug);
      await deps.publicCache.bumpIndexVersion();

      if (deps.notifyTenantForceOffline) {
        await deps
          .notifyTenantForceOffline(updated.tenantId, {
            anchorPageId: updated.id,
            offline: body.offline,
            reason: body.reason,
          })
          .catch((err) => {
            deps.logger?.warn({ err, tenantId: updated.tenantId, anchorPageId: updated.id }, '强制下线后通知租户失败');
          });
      }
      return ApiResult.ok({ data: updated },req.traceId);
    },
  );

  app.get(
    '/geo/source-graph',
    { preHandler: [guards.requireAdminAuth({ permission: 'admin.overview.read' })] },
    async (req) => {
      const q = (req.query ?? {}) as {
        industryCode?: string;
        subIndustryCode?: string;
        engine?: string;
        windowDays?: string;
      };
      const normalized = q.industryCode ? normalizeLegacyGeoIndustryCode(q.industryCode) : null;
      const subIndustry = q.subIndustryCode ?? normalized?.subIndustry ?? '';
      if (subIndustry && (!normalized || !isValidSubIndustry(normalized.industry, subIndustry))) {
        throw AppError.validation({}, '细分赛道不属于当前主行业');
      }
      const rows = await withPlatformAdminTransaction(deps.db, (ptx) =>
        geoPublicRepository.listSourceAuthorityGraphPlatform(ptx, {
          industryCode: normalized?.industry,
          // 933：大类聚合显式传 ''（避免与细分赛道行混叠翻倍），未传时默认 ''
          subIndustryCode: subIndustry,
          engine: q.engine || undefined,
          windowDays: q.windowDays ? Number(q.windowDays) : 30,
        }),
      );
      const sampleCount = rows.reduce((sum, r) => sum + r.citationCount, 0);
      const effectiveTier =
        subIndustry && sampleCount >= 20
          ? 'SUB_REALTIME'
          : sampleCount >= 20
            ? 'INDUSTRY_REALTIME'
            : 'PRIOR_FALLBACK';
      // 仅输出脱敏平台字段，物理无 tenantId/品牌名/完整文章 URL
      return ApiResult.ok(
        {
          effectiveTier,
          sampleCount,
          data: rows.map((r) => ({
            id: r.id,
            industryCode: r.industryCode,
            subIndustryCode: r.subIndustryCode,
            engine: r.engine,
            citedDomain: r.citedDomain,
            contentFormTag: r.contentFormTag,
            windowDays: r.windowDays,
            citationCount: r.citationCount,
            weightedRankScore: r.weightedRankScore,
            lastAggregatedAt: r.lastAggregatedAt.toISOString(),
          })),
        },
        req.traceId,
      );
    },
  );
}
