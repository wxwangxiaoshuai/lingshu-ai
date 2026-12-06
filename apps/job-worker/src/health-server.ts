import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Logger } from '@lingshu/shared';

export interface ReadyCheckResult {
  readonly ready: boolean;
  readonly checks: Record<string, boolean>;
}

export interface HealthServerHandle {
  readonly server: Server;
  readonly port: number;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

/**
 * 原生 node:http 轻量健康探针服务（零框架依赖）：
 * - GET /healthz：进程存活探针（200）
 * - GET /readyz：真实探活 PG + RedisGeneral + QueueRedis + Worker 状态（全部正常 200，任一异常 503）
 */
export async function startHealthServer(opts: {
  readonly host: string;
  readonly port: number;
  readonly isReady: () => Promise<ReadyCheckResult>;
  readonly logger: Logger;
}): Promise<HealthServerHandle> {
  const startedAt = Date.now();

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const urlPath = (req.url ?? '/').split('?')[0];

    if (req.method === 'GET' && urlPath === '/healthz') {
      sendJson(res, 200, {
        status: 'ok',
        service: 'job-worker',
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1_000),
      });
      return;
    }

    if (req.method === 'GET' && urlPath === '/readyz') {
      try {
        const result = await opts.isReady();
        sendJson(res, result.ready ? 200 : 503, {
          status: result.ready ? 'ready' : 'not_ready',
          service: 'job-worker',
          checks: result.checks,
        });
      } catch (err) {
        opts.logger.warn({ err }, '/readyz 探活执行异常');
        sendJson(res, 503, {
          status: 'not_ready',
          service: 'job-worker',
          checks: { error: false },
        });
      }
      return;
    }

    sendJson(res, 404, { status: 'not_found' });
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo | null;
  const boundPort = addr?.port ?? opts.port;

  return {
    server,
    port: boundPort,
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
