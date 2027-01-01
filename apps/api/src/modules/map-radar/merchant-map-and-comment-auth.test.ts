import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import { registerMerchantMapRoutes } from './merchant-map.routes.js';
import { registerMerchantCommentMiningRoutes } from '../comment-mining/merchant-comment-mining.routes.js';

describe('map-radar & comment-mining route auth guards (AC-01)', () => {
  function buildGuardedApp(mode: 'unauthenticated' | 'frozen') {
    const app = Fastify();
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof AppError) {
        return reply.code(err.httpStatus).send({ ok: false, error: { code: err.code, message: err.message } });
      }
      return reply.code(500).send({ ok: false, error: { code: 'INTERNAL_ERROR', message: String(err) } });
    });

    const guards: AuthGuards = {
      requireMerchantAuth(opts = {}) {
        return async () => {
          if (mode === 'unauthenticated') {
            throw AppError.unauthorized('请先登录');
          }
          if (opts.isWriteAction) {
            throw AppError.of({
              code: 'TENANT_FROZEN_READONLY',
              httpStatus: 403,
              message: '当前企业已被冻结',
            });
          }
        };
      },
      requireAdminAuth() {
        return async () => undefined;
      },
    };

    registerMerchantMapRoutes(app, {
      guards,
      prospectService: { getBatchDetail: vi.fn(), batchImportLeads: vi.fn() } as never,
      poiRadarService: { getLatestStoreRadar: vi.fn(), runStorePoiAuditAndRadar: vi.fn() } as never,
    });
    registerMerchantCommentMiningRoutes(app, {
      guards,
      db: {} as never,
      commentMiningService: {
        getPreferencesAndQuota: vi.fn(),
        updateReplyMode: vi.fn(),
        updatePatrolSlots: vi.fn(),
        ingestCommentItems: vi.fn(),
        updateItemStatus: vi.fn(),
        recheckEditedReply: vi.fn(),
        findSoftAttributionCandidates: vi.fn(),
        mergeSoftAttribution: vi.fn(),
      } as never,
      slotSelector: { selectSlot: vi.fn() } as never,
    });
    return app;
  }

  it('returns 401 for anonymous requests across all 13 map-radar and comment-mining routes', async () => {
    const app = buildGuardedApp('unauthenticated');
    const routes: Array<[string, string]> = [
      ['GET', '/map/batches/msb_001'],
      ['POST', '/map/batches/msb_001/import-leads'],
      ['GET', '/map/stores/st_001/radar/latest'],
      ['POST', '/map/stores/st_001/radar/run'],
      ['GET', '/comment-mining/preferences'],
      ['PUT', '/comment-mining/preferences/reply-mode'],
      ['PUT', '/comment-mining/preferences/patrol-slots'],
      ['POST', '/comment-mining/items/ingest'],
      ['POST', '/comment-mining/items/cli_001/status'],
      ['POST', '/comment-mining/items/cli_001/recheck-reply'],
      ['POST', '/comment-mining/items/cli_001/prefill-reply'],
      ['GET', '/comment-mining/soft-attribution/candidates'],
      ['POST', '/comment-mining/items/cli_001/merge-attribution'],
    ];

    for (const [method, url] of routes) {
      const res = await app.inject({ method: method as 'GET' | 'POST' | 'PUT', url });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
    await app.close();
  });

  it('returns 403 TENANT_FROZEN_READONLY for frozen tenant write routes', async () => {
    const app = buildGuardedApp('frozen');
    const writeRoutes: Array<[string, string]> = [
      ['POST', '/map/batches/msb_001/import-leads'],
      ['POST', '/map/stores/st_001/radar/run'],
      ['PUT', '/comment-mining/preferences/reply-mode'],
      ['PUT', '/comment-mining/preferences/patrol-slots'],
      ['POST', '/comment-mining/items/ingest'],
      ['POST', '/comment-mining/items/cli_001/status'],
      ['POST', '/comment-mining/items/cli_001/recheck-reply'],
      ['POST', '/comment-mining/items/cli_001/prefill-reply'],
      ['POST', '/comment-mining/items/cli_001/merge-attribution'],
    ];

    for (const [method, url] of writeRoutes) {
      const res = await app.inject({ method: method as 'POST' | 'PUT', url, payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
    await app.close();
  });
});
