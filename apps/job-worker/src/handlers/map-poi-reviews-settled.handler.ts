import {
  IdFactory,
  MapPoiReviewsSettledPayloadSchema,
  type Logger,
  type MapPoiRadarSnapshotId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { createMapPoiRadarService } from '@lingshu/core-domains/map-radar';

export interface MapPoiReviewsSettledHandlerDeps {
  readonly mapPoiRadarService: ReturnType<typeof createMapPoiRadarService>;
  readonly logger: Logger;
}

/**
 * Feature 923（R2-P1-1）：桌面端 poi.reviews.scan 异步回执结算消费者
 * 在 job-worker 中事务外执行 AI 增量提炼与 980 合规复检，再短事务落盘快照并推送 card/state_updated
 */
export function createMapPoiReviewsSettledHandler(deps: MapPoiReviewsSettledHandlerDeps) {
  return async function handleMapPoiReviewsSettled(input: {
    readonly tenantId: TenantId;
    readonly traceId?: TraceId;
    readonly payload: unknown;
  }): Promise<void> {
    const parsed = MapPoiReviewsSettledPayloadSchema.safeParse(input.payload);
    if (!parsed.success) {
      deps.logger.warn(
        { tenantId: input.tenantId, issues: parsed.error.issues },
        'map.poi_reviews_settled.invalid_payload',
      );
      return;
    }

    const ctx: TenantContext = {
      traceId: input.traceId ?? IdFactory.trace(),
      tenantId: input.tenantId,
      userId: 'usr_system_map_radar' as UserId,
      role: 'platform_admin',
    };

    const res = await deps.mapPoiRadarService.settleDesktopPoiReviews(ctx, {
      snapshotId: parsed.data.snapshotId as MapPoiRadarSnapshotId,
      status: parsed.data.status,
      platform: parsed.data.platform,
      result: parsed.data.result,
    });

    deps.logger.info(
      {
        tenantId: input.tenantId,
        snapshotId: parsed.data.snapshotId,
        executionId: parsed.data.executionId,
        enhancementStatus: res.enhancementStatus,
      },
      'map.poi_reviews_settled.done',
    );
  };
}
