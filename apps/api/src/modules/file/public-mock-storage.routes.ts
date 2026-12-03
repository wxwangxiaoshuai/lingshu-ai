import type { FastifyInstance } from 'fastify';
import type { MockTencentCosHandle } from '../../infra/storage/tencent-cos.adapter.js';

/**
 * 腾讯云 COS Mock 模拟直传路由（挂入 prefix: /api/v1/public）
 * 硬约束：仅在 TENCENT_COS_MODE === 'mock' 且 NODE_ENV !== 'production' 双重条件下挂载
 */
export function registerPublicMockStorageRoutes(
  app: FastifyInstance,
  deps: { mockCos: MockTencentCosHandle },
): void {
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, payload, done) => {
    done(null, payload);
  });

  app.put('/storage/mock-upload/:token', async (req, reply) => {
    const params = req.params as { token?: string };
    const token = params.token ?? '';
    const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : '';
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : '');

    const res = deps.mockCos.handleMockUpload({ token, contentType, body });
    if (!res.ok) {
      return reply.status(res.status).send({ message: res.message });
    }
    return reply.header('etag', res.etag).status(200).send();
  });
}
