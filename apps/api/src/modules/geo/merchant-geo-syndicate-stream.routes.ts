import { AppError, BatchGenerateGeoSyndicateBodySchema, type GeoKeywordId } from '@lingshu/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { activeStore, assertGeoResource } from './geo-scope.js';
import type { MerchantGeoRoutesDeps } from './merchant-geo.routes.js';

function writeSse(reply: FastifyReply, event: string, data: unknown) {
  if (reply.raw.writableEnded) return;
  reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const flush = (reply.raw as { flush?: () => void }).flush;
  flush?.();
}

/** 稿件批量生成改为 SSE：弹窗可边写边渲染，JSON 批接口仍留给非交互调用 */
export function registerMerchantGeoSyndicateStreamRoute(app: FastifyInstance, deps: MerchantGeoRoutesDeps): void {
  app.post(
    '/geo/syndicate/batch-generate/stream',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req, reply) => {
      const body = BatchGenerateGeoSyndicateBodySchema.parse(req.body ?? {});
      const keywordIds = (body.keywordIds ?? (body.keywordId ? [body.keywordId] : [])) as GeoKeywordId[];
      for (const kwId of keywordIds) {
        await assertGeoResource(deps, req.tenantContext!, 'term', kwId);
      }

      reply.hijack();
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      try {
        const data = await deps.syndicateService.batchGenerateVariants(req.tenantContext!, {
          keywordIds,
          channels: body.channels,
          storeId: activeStore(req.tenantContext!, body.storeId ?? undefined),
          mediaFileIds: body.mediaFileIds,
          softAttributionCode: body.softAttributionCode,
          competitorCitationContext: body.competitorCitationContext,
          idempotencyKey: body.idempotencyKey,
          onProgress: (event) => writeSse(reply, event.type, event),
        });
        writeSse(reply, 'done', data);
      } catch (err) {
        const message = err instanceof AppError ? err.message : err instanceof Error ? err.message : '稿件生成失败';
        const code = err instanceof AppError ? err.code : 'SYS_INTERNAL_ERROR';
        writeSse(reply, 'error', { code, message, traceId: req.traceId });
      } finally {
        if (!reply.raw.writableEnded) reply.raw.end();
      }
      return reply;
    },
  );
}
