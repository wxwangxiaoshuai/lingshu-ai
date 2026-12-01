import Fastify from 'fastify';
import { readFile } from 'node:fs/promises';
import { buildApp } from '../dist/app.js';

const mode = process.argv[2] ?? 'admin';
if (!['admin', 'denied', 'empty', 'retry'].includes(mode)) {
  throw new Error('可用场景：admin、denied、empty、retry');
}

const env = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  API_HOST: '127.0.0.1',
  API_PORT: 0,
  COOKIE_SECRET: 'local-test-only-cookie-secret',
  KYB_PROVIDER: 'mock',
};
const api = await buildApp({ env });
const site = Fastify();
const adminRoot = new URL('../../web-admin/dist/', import.meta.url);
const previewRoot = new URL('../../web-admin/dist-ui-preview/', import.meta.url);

async function serve(reply, root, file, contentType) {
  const content = await readFile(new URL(file, root)).catch(() => undefined);
  if (!content) return reply.code(404).send('请先构建页面');
  return reply.type(contentType).send(content);
}

site.get('/', (_request, reply) => serve(reply, adminRoot, 'index.html', 'text/html; charset=utf-8'));
site.get('/assets/:file', (request, reply) => serveAsset(reply, adminRoot, request.params.file));

function serveAsset(reply, root, file) {
  if (!/^[\w-]+\.(?:js|css)$/.test(file)) return reply.code(404).send();
  return serve(reply, root, `assets/${file}`, file.endsWith('.js') ? 'text/javascript' : 'text/css');
}

const identity = {
  'x-tenant-id': 'tn_platform',
  'x-user-id': 'usr_admin',
  'x-user-role': mode === 'denied' ? 'tenant_owner' : 'platform_admin',
};
let tenantRequests = 0;

async function adminRoute(request, reply) {
  const response = await api.inject({
    method: request.method,
    url: request.url,
    headers: { ...identity, ...(request.method === 'PATCH' && { 'content-type': 'application/json' }) },
    payload: request.body,
  });
  if (request.routeOptions.url === '/api/v1/admin/tenants' && response.statusCode === 200) {
    tenantRequests += 1;
    if (mode === 'retry' && tenantRequests <= 4) return reply.code(503).send({ ok: false, error: { message: '临时不可用' } });
    if (mode === 'empty') {
      const result = response.json();
      return reply.send({ ...result, data: { items: [], pagination: { ...result.data.pagination, total: 0, totalPages: 0, hasMore: false } } });
    }
  }
  return reply.code(response.statusCode).type('application/json').send(response.payload);
}

for (const route of ['/overview', '/tenants', '/pricing/rate-cards']) {
  site.get(`/api/v1/admin${route}`, adminRoute);
}
site.patch('/api/v1/admin/pricing/rate-cards/:meterKey', adminRoute);

const preview = Fastify();
preview.get('/', (_request, reply) => serve(reply, previewRoot, 'index.html', 'text/html; charset=utf-8'));
preview.get('/assets/:file', (request, reply) => serveAsset(reply, previewRoot, request.params.file));

try {
  const adminUrl = await site.listen({ host: '127.0.0.1', port: Number(process.env.LINGSHU_ADMIN_TEST_PORT ?? 0) });
  const previewUrl = await preview.listen({ host: '127.0.0.1', port: Number(process.env.LINGSHU_PREVIEW_TEST_PORT ?? 0) });
  process.stdout.write(`管理端 ${adminUrl}\n消费预览 ${previewUrl}\n`);
} catch (error) {
  await Promise.all([api.close(), site.close(), preview.close()]);
  throw error;
}

async function close() {
  await Promise.all([api.close(), site.close(), preview.close()]);
}
process.once('SIGINT', () => void close());
process.once('SIGTERM', () => void close());
