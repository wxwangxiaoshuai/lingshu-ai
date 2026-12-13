import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentSignalRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import { createRedisAgentCoordinator } from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AgentLedgerEntryIdSchema,
  ApiResult,
  AppError,
  SignalKeys,
  type TenantId,
} from '@lingshu/shared';

const HandsWebhookQuerySchema = z.object({
  token: z.string().min(8).max(256),
});

const HandsWebhookBodySchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(128),
  status: z.enum(['COMPLETED', 'FAILED', 'CANCELLED']),
  output: z.unknown().optional(),
  errorCode: z.string().trim().max(80).optional(),
  errorMessage: z.string().trim().max(500).optional(),
  evidenceRefs: z.record(z.unknown()).optional(),
});

function verifyCallbackTokenHash(rawToken: string, expectedHexHash: string): boolean {
  const actualHex = createHash('sha256').update(rawToken).digest('hex');
  const a = Buffer.from(actualHex, 'utf8');
  const b = Buffer.from(expectedHexHash, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * 受控外部 Hands Webhook Signal 底座（挂于 /api/v1/webhooks，免登录走零信任 SHA-256 Token 校验）：
 * POST /api/v1/webhooks/agent-hands/:executionId?token=...
 */
export function registerHandsWebhookRoutes(
  app: FastifyInstance,
  deps: {
    readonly db: LingShuDb;
    readonly redis: RedisHandle['client'];
  },
): void {
  const coordinator = createRedisAgentCoordinator(deps.redis);

  app.post('/agent-hands/:executionId', async (req, reply) => {
    const paramsParsed = z.object({ executionId: AgentLedgerEntryIdSchema }).safeParse(req.params);
    if (!paramsParsed.success) {
      throw AppError.validation({ executionId: ['无效的 executionId'] });
    }
    const queryParsed = HandsWebhookQuerySchema.safeParse(req.query ?? {});
    if (!queryParsed.success) {
      throw AppError.of({ code: 'AUTH_UNAUTHORIZED', httpStatus: 401, message: '缺少或无效的回调校验令牌' });
    }
    const bodyParsed = HandsWebhookBodySchema.safeParse(req.body ?? {});
    if (!bodyParsed.success) {
      throw AppError.validation({ _root: ['回调载荷格式不符合契约'] });
    }

    const { executionId } = paramsParsed.data;
    const { token } = queryParsed.data;
    const body = bodyParsed.data;

    // 1. 平台级轻量定位账本与租户归属（严禁暴露是否存在以防探测）
    const entry = await withPlatformAdminTransaction(deps.db, (tx) =>
      agentLedgerRepository.findByIdPlatform(tx, executionId),
    );
    const expectedHash =
      typeof entry?.evidenceRefsJson?.['callbackTokenHash'] === 'string'
        ? entry.evidenceRefsJson['callbackTokenHash']
        : null;
    if (!entry || !expectedHash || !verifyCallbackTokenHash(token, expectedHash)) {
      throw AppError.of({ code: 'AUTH_UNAUTHORIZED', httpStatus: 401, message: '回调签名校验失败' });
    }

    // 2. 切入租户事务调用统一 signalTurn()
    const tenantId = entry.tenantId as TenantId;
    const signalKey = entry.signalKey ?? SignalKeys.exec(executionId);
    const resultJson: Record<string, unknown> =
      body.status === 'COMPLETED'
        ? {
            ok: true,
            output: typeof body.output === 'string' ? body.output : JSON.stringify(body.output ?? {}),
          }
        : {
            ok: false,
            errorCode: body.errorCode ?? `HANDS_${body.status}`,
            message: body.errorMessage ?? '外部执行端任务未完成',
          };

    const { sigRes, committedSeq } = await withTenantTransaction(deps.db, tenantId, async (tx) => {
      const res = await agentSignalRepository.signalTurn(tx, tenantId, {
        signalKey,
        idempotencyKey: body.idempotencyKey,
        targetStatus: body.status,
        resultJson,
        ...(body.evidenceRefs
          ? { evidenceRefsJson: { ...(entry.evidenceRefsJson ?? {}), ...body.evidenceRefs } }
          : {}),
      });
      let seq: number | null = null;
      if (res.applied && res.sessionId && res.threadId && res.turnId && res.turnStatus) {
        const seqs = await agentEventRepository.appendEventsAtomic(tx, tenantId, {
          sessionId: res.sessionId,
          threadId: res.threadId,
          turnId: res.turnId,
          runId: res.runId ?? null,
          events: [
            {
              eventType: 'turn/state_changed',
              payloadJson: {
                turnId: res.turnId,
                threadId: res.threadId,
                status: res.turnStatus,
              },
              ignorable: true,
            },
          ],
        });
        seq = seqs[seqs.length - 1] ?? null;
      }
      return { sigRes: res, committedSeq: seq };
    });

    if (committedSeq !== null && sigRes.sessionId) {
      await coordinator.publishSessionCommitted(tenantId, sigRes.sessionId, committedSeq).catch(() => {});
    }
    if (sigRes.shouldPublishWake && sigRes.turnId) {
      await coordinator.publishTurnWake(sigRes.turnId).catch(() => {});
    }

    return reply.code(200).send(
      ApiResult.ok(
        {
          executionId,
          applied: sigRes.applied,
          idempotentReplay: sigRes.idempotentReplay,
        },
        req.traceId,
      ),
    );
  });
}
