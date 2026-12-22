import { assetMediaLimits } from '@lingshu/shared';
import type { FastifyInstance } from 'fastify';
import type { MockTencentCosHandle } from '@lingshu/core-domains/infra/storage';

const MOCK_UPLOAD_BODY_LIMIT = assetMediaLimits('VIDEO', false).bytes;

function buildSampleLicenseSvg(objectKey: string): string {
  const safeName = objectKey.split('/').pop() ?? 'business-license.png';
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420">',
    '<rect width="640" height="420" rx="12" fill="#f7f9fc" stroke="#d9e2ec" stroke-width="2"/>',
    '<rect x="28" y="28" width="584" height="364" rx="8" fill="#ffffff" stroke="#cbd5e1" stroke-dasharray="6 4"/>',
    '<text x="320" y="96" text-anchor="middle" font-family="sans-serif" font-size="24" font-weight="700" fill="#1e293b">营业执照（本地模拟原件）</text>',
    '<text x="320" y="136" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#64748b">仅用于本地开发环境预览，生产环境直连腾讯云 COS 私有签发</text>',
    '<rect x="72" y="176" width="496" height="1" fill="#e2e8f0"/>',
    `<text x="84" y="220" font-family="monospace" font-size="13" fill="#475569">文件标识：${safeName.replace(/[<>&"]/g, '')}</text>`,
    '<text x="84" y="256" font-family="sans-serif" font-size="13" fill="#475569">签发模式：短时效私有预览链接（5 分钟有效）</text>',
    '<circle cx="516" cy="300" r="42" fill="none" stroke="#ef4444" stroke-width="3" opacity="0.55"/>',
    '<text x="516" y="305" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="600" fill="#ef4444" opacity="0.7">模拟印章</text>',
    '</svg>',
  ].join('');
}

/**
 * 腾讯云 COS Mock 模拟直传与私有预览下载路由（挂入 prefix: /api/v1/public）
 * 硬约束：仅在 TENCENT_COS_MODE === 'mock' 且 NODE_ENV !== 'production' 双重条件下挂载
 */
export function registerPublicMockStorageRoutes(
  app: FastifyInstance,
  deps: { mockCos: MockTencentCosHandle },
): void {
  // 覆盖短视频的最大文件限制，单次长度仍由预签名凭证核验
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MOCK_UPLOAD_BODY_LIMIT }, (_req, payload, done) => {
    done(null, payload);
  });

  app.put('/storage/mock-upload/:token', {bodyLimit:MOCK_UPLOAD_BODY_LIMIT}, async (req, reply) => {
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

  app.get('/storage/mock-download/:bucket/*', async (req, reply) => {
    const params = req.params as { '*': string };
    const objectKey = decodeURIComponent(params['*'] ?? '');
    const obj = deps.mockCos.objects.get(objectKey);
    if (obj) {
      return reply
        .header('content-type', obj.contentType)
        .header('cache-control', 'private, max-age=60')
        .send(obj.body);
    }
    // 对本地预置样板文件（未经过进程内存上传）返回可读 SVG 示意执照
    return reply
      .header('content-type', 'image/svg+xml; charset=utf-8')
      .header('cache-control', 'private, max-age=60')
      .send(buildSampleLicenseSvg(objectKey));
  });
}
