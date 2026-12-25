import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  subscriptionRepository,
  wecomIdentityRepository,
  wecomMessageRepository,
  wecomSessionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import { withRedisTimeout, type RedisHandle } from '@lingshu/redis';
import {
  RedisKeys,
  type Logger,
  type TenantContext,
  type TenantId,
  type WecomConnectionId,
  type WecomSessionId,
} from '@lingshu/shared';
import { z } from 'zod';
import type { MeteringService } from '../../catalog-pricing/metering.service.js';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import type { WecomComplianceGuardPort } from './wecom-compliance.helper.js';
import type { WecomDecryptedCredentials, WecomGatewayPort, WecomModelPort } from '../ports.js';
import { checkWecomNurtureCreditPrecheck } from './wecom-credit-precheck.helper.js';

const WELCOME_MEMORY_TTL_SEC = 72 * 3600;
const WELCOME_COLD_LOOKUP_TIMEOUT_MS = 800;
const WELCOME_MEMORY_READ_TIMEOUT_MS = 250;
const WELCOME_MIN_REMAINING_WINDOW_MS = 5_000;

export const WelcomeMemoryDraftSchema = z
  .object({
    text: z.string().min(1).max(600),
    compliancePassed: z.boolean(),
    sessionId: z.string(),
    createdAtIso: z.string().datetime(),
  })
  .strict();

export interface WecomWelcomeMemoryServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly creditQuery: CreditQueryPort;
  readonly meteringService: MeteringService;
  readonly modelPort: WecomModelPort;
  readonly complianceGuard: WecomComplianceGuardPort;
  readonly logger: Logger;
}

/** 928 AI 动态记忆欢迎语预生成与 20 秒窗零阻塞降级（INV-04 / BR-08 / NFR-01） */
export function createWecomWelcomeMemoryService(deps: WecomWelcomeMemoryServiceDeps) {
  /** 异步预生成记忆欢迎语并写 Redis（TTL 72h）；余额不足/冻结/非 PRO+ 静默跳过不抛错不中断客服 */
  async function prepareWelcomeMemory(
    ctx: TenantContext,
    input: {
      readonly sessionId: WecomSessionId;
      readonly unionid: string;
      readonly intentSummary: string;
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly prepared: boolean; readonly reason?: string }> {
    const sub = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      subscriptionRepository.findByTenant(tx, ctx.tenantId),
    );
    const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
    if (!ent.allowDynamicMemoryWelcome) {
      return { prepared: false, reason: 'PLAN_NOT_ELIGIBLE' };
    }

    const precheck = await checkWecomNurtureCreditPrecheck(deps.creditQuery, ctx, 2);
    if (!precheck.allowed) {
      deps.logger.info(
        { tenantId: ctx.tenantId, sessionId: input.sessionId, frozen: precheck.frozen },
        'wecom welcome memory skipped due to insufficient credit or frozen account',
      );
      return { prepared: false, reason: precheck.frozen ? 'CREDIT_FROZEN' : 'INSUFFICIENT_CREDITS' };
    }

    const sessionCtx = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const session = await wecomSessionRepository.findById(tx, ctx.tenantId, input.sessionId);
      if (!session) return null;
      const [identity, messages] = await Promise.all([
        wecomIdentityRepository.findById(tx, ctx.tenantId, session.contactIdentityId),
        wecomMessageRepository.listBySession(tx, ctx.tenantId, session.id, 6),
      ]);
      return {
        nickname: identity?.nickname ?? '微信客户',
        recentMessages: messages.map((m) => m.contentText).filter((t) => t.trim().length > 0),
      };
    });
    if (!sessionCtx) return { prepared: false, reason: 'SESSION_NOT_FOUND' };

    const hold = await deps.meteringService.estimateAndHold(ctx, {
      meterKey: 'wecom.welcome_memory_draft',
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: 2 },
      idempotencyKey: input.idempotencyKey,
      allowOverdraft: false,
    });

    try {
      let draftText = `您好 ${sessionCtx.nickname}，刚刚在客服里了解您重点关注「${input.intentSummary.slice(0, 24)}」，这边已为您整理好专属方案，随时发给您看。`;
      let actualPoints = 1;
      let costCnyMicros = 5_000;
      const breakdown: Array<{
        readonly invocationId: string;
        readonly modelKey: string;
        readonly capabilityFamily: string;
        readonly points: number;
        readonly costCnyMicros: number;
      }> = [];

      if (deps.modelPort.draftWelcomeMemory) {
        const res = await deps.modelPort.draftWelcomeMemory(ctx, {
          customerNickname: sessionCtx.nickname,
          intentSummary: input.intentSummary,
          recentMessages: sessionCtx.recentMessages,
          maxOutputTokens: 180,
          billingContext: {
            mode: 'AGGREGATE_TO_PARENT',
            parentBizKey: `wecom_welcome_mem:${input.sessionId}`,
            parentHoldId: hold.holdId,
          },
        });
        draftText = res.text.trim().slice(0, 500);
        actualPoints = Math.max(1, res.usage.points);
        costCnyMicros = res.usage.costCnyMicros;
        breakdown.push(res.usage);
      }

      await deps.meteringService.settleAggregatedCommit(ctx, {
        holdId: hold.holdId,
        actualPoints,
        costCnyMicros,
        capOverdraftAtLimit: true,
        breakdown,
      });

      const comp = await deps.complianceGuard.checkFields(ctx, {
        text: draftText,
        channel: 'WECHAT_PRIVATE',
        scene: 'private_assist',
        aiDisclosureIncluded: true,
      });
      if (comp.decision === 'BLOCK') {
        return { prepared: false, reason: 'COMPLIANCE_BLOCKED' };
      }

      const key = RedisKeys.wecomWelcomeMemory(ctx.tenantId, input.unionid);
      const payload = JSON.stringify({
        text: draftText,
        compliancePassed: true,
        sessionId: input.sessionId,
        createdAtIso: new Date().toISOString(),
      });
      await deps.redis.set(key, payload, 'EX', WELCOME_MEMORY_TTL_SEC);
      return { prepared: true };
    } catch (err) {
      await deps.meteringService.releaseHold(ctx, { holdId: hold.holdId, failureReason: 'welcome_memory_prepare_failed' }).catch(() => undefined);
      deps.logger.warn({ tenantId: ctx.tenantId, sessionId: input.sessionId, err }, 'wecom welcome memory prepare failed');
      return { prepared: false, reason: 'PREPARE_ERROR' };
    }
  }

  return { prepareWelcomeMemory };
}

/**
 * 20s 欢迎语队列消费端（executeWelcomeJob）内嵌零阻塞探查（P0-02 / P1-R9/N1）：
 * 1) 查本地 wecomIdentityRepository；
 * 2) 未命中且剩余窗口 > 5s 时 800ms 硬超时冷查一次 getExternalContactDetail 取 unionid；
 * 3) 250ms 硬超时原子 GETDEL 消费缓存；任意失败零等待降级回冻结的 0 积分模板。
 */
export async function resolveWelcomeTextWithinWindow(
  deps: {
    readonly redis: RedisHandle['client'];
    readonly db: LingShuDb;
    readonly gateway: WecomGatewayPort;
    readonly logger: Logger;
  },
  input: {
    readonly tenantId: TenantId;
    readonly connectionId: WecomConnectionId;
    readonly creds: WecomDecryptedCredentials;
    readonly allowDynamicMemoryWelcome: boolean;
    readonly contactExternalUserId: string;
    readonly frozenTemplateText: string;
    readonly expiresAt: Date;
  },
): Promise<{ readonly text: string; readonly source: 'DYNAMIC_MEMORY' | 'TEMPLATE_FALLBACK' }> {
  if (!input.allowDynamicMemoryWelcome) {
    return { text: input.frozenTemplateText, source: 'TEMPLATE_FALLBACK' };
  }
  try {
    const identity = await withTenantTransaction(deps.db, input.tenantId, (tx) =>
      wecomIdentityRepository.findByContactExternalUserId(
        tx,
        input.tenantId,
        input.connectionId,
        input.contactExternalUserId,
      ),
    );
    let unionid = identity?.unionid ?? null;

    if (!unionid && input.expiresAt.getTime() - Date.now() > WELCOME_MIN_REMAINING_WINDOW_MS) {
      const detail = await deps.gateway.getExternalContactDetail(
        input.tenantId,
        input.connectionId,
        input.creds,
        input.contactExternalUserId,
        { signal: AbortSignal.timeout(WELCOME_COLD_LOOKUP_TIMEOUT_MS) },
      );
      unionid = detail?.unionid ?? null;
    }
    if (!unionid) {
      return { text: input.frozenTemplateText, source: 'TEMPLATE_FALLBACK' };
    }

    const key = RedisKeys.wecomWelcomeMemory(input.tenantId, unionid);
    const raw = await withRedisTimeout(
      deps.redis.getdel(key),
      WELCOME_MEMORY_READ_TIMEOUT_MS,
      'wecom.welcome_memory_getdel',
    );
    if (!raw) return { text: input.frozenTemplateText, source: 'TEMPLATE_FALLBACK' };

    const parsed = WelcomeMemoryDraftSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || !parsed.data.compliancePassed) {
      return { text: input.frozenTemplateText, source: 'TEMPLATE_FALLBACK' };
    }
    return { text: parsed.data.text, source: 'DYNAMIC_MEMORY' };
  } catch (err) {
    deps.logger.warn({ tenantId: input.tenantId, err }, 'wecom welcome memory lookup failed, falling back to template');
    return { text: input.frozenTemplateText, source: 'TEMPLATE_FALLBACK' };
  }
}
