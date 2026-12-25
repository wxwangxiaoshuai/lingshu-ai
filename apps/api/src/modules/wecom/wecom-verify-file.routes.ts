import type { FastifyInstance } from 'fastify';
import { wecomSidebarRepository, withPlatformAdminTransaction, type LingShuDb } from '@lingshu/db';

const VERIFY_FILE_RE = /^WW_verify_[A-Za-z0-9_-]{8,64}\.txt$/;

/**
 * 企微自建应用可信域名根路径动态校验文件托管路由（GET /WW_verify_:rest）：
 * - 免登录，严格联查 wecom_connections(status='ACTIVE' AND deleted_at IS NULL)；
 * - 解绑或换主体时校验文件已同步删除且联查兜底，立即返回 404。
 */
export function registerWecomVerifyFileRoutes(app: FastifyInstance, db: LingShuDb): void {
  app.get('/WW_verify_:rest', async (req, reply) => {
    const { rest } = req.params as { rest: string };
    const fileName = `WW_verify_${rest}`;
    if (!VERIFY_FILE_RE.test(fileName)) {
      return reply.code(404).type('text/plain; charset=utf-8').send('not found');
    }
    const found = await withPlatformAdminTransaction(db, (tx) =>
      wecomSidebarRepository.findActiveVerifyFileByNamePlatform(tx, fileName),
    );
    if (!found) {
      return reply.code(404).type('text/plain; charset=utf-8').send('not found');
    }
    return reply
      .code(200)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'public, max-age=300')
      .type('text/plain; charset=utf-8')
      .send(found.fileContent);
  });
}
