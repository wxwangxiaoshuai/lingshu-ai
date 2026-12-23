import type { FastifyInstance } from 'fastify';
import {
  wecomConnectionRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  IdFactory,
  JOB_QUEUES,
  WECOM_REALTIME_JOB_NAMES,
  WECOM_WELCOME_JOB_NAMES,
  type JobQueuePort,
  type Logger,
  type TenantContext,
  type UserId,
} from '@lingshu/shared';
import { decryptCredentialPayload, type CredentialKeyRing } from '@lingshu/shared/credential-cipher';
import {
  decryptWecomMessage,
  extractXmlTag,
  verifyWecomSignature,
  type createWecomWelcomeService,
} from '@lingshu/core-domains/wecom';

const SYSTEM_WECOM_ACTOR_ID = 'usr_system_wecom' as UserId;

export interface WecomWebhookRoutesDeps {
  readonly db: LingShuDb;
  readonly keyRing: CredentialKeyRing;
  readonly jobQueue: JobQueuePort;
  readonly welcomeService: ReturnType<typeof createWecomWelcomeService>;
  readonly logger: Logger;
}

/**
 * 免登录企业微信官方双通道回调端点（FR-01 / INV-03）：
 * - 先经 PlatformTx 最小列集按唯一激活 corpId 定位租户；
 * - 严格先校验 msg_signature 并解密 XML，再按事件类型快速入队（<= 3s 返回 "success"）。
 */
export function registerWecomWebhookRoutes(app: FastifyInstance, deps: WecomWebhookRoutesDeps): void {
  // 支持企微 application/xml / text/xml 原始报文解析
  app.addContentTypeParser(['application/xml', 'text/xml'], { parseAs: 'string' }, (_req, body, done) => {
    done(null, typeof body === 'string' ? body : String(body ?? ''));
  });

  app.get('/api/v1/webhooks/wecom/callback/:corpId', async (req, reply) => {
    const { corpId } = req.params as { corpId: string };
    const { msg_signature, timestamp, nonce, echostr } = req.query as Record<string, string | undefined>;
    if (!msg_signature || !timestamp || !nonce || !echostr) {
      return reply.code(403).type('text/plain').send('forbidden');
    }

    const route = await withPlatformAdminTransaction(deps.db, (tx) =>
      wecomConnectionRepository.lookupActiveConnectionRouteByCorpIdPlatform(tx, corpId),
    );
    if (!route) {
      deps.logger.warn({ corpId }, '企微回调 URL 校验命中未激活 corpId');
      return reply.code(403).type('text/plain').send('forbidden');
    }

    const creds = decryptCredentialPayload<{ callbackToken: string; encodingAesKey: string }>(
      route.encryptedCredentials,
      deps.keyRing,
    );
    const valid = verifyWecomSignature({
      token: creds.callbackToken,
      timestamp,
      nonce,
      encrypted: echostr,
      msgSignature: msg_signature,
    });
    if (!valid) {
      deps.logger.warn({ tenantId: route.tenantId, corpId }, '企微回调 URL 验签失败');
      return reply.code(403).type('text/plain').send('forbidden');
    }

    let plainEcho: string;
    try {
      plainEcho = decryptWecomMessage({
        encodingAesKey: creds.encodingAesKey,
        expectedCorpId: corpId,
        encrypted: echostr,
      });
    } catch {
      return reply.code(403).type('text/plain').send('forbidden');
    }
    return reply.code(200).type('text/plain').send(plainEcho);
  });

  app.post('/api/v1/webhooks/wecom/callback/:corpId', { bodyLimit: 65_536 }, async (req, reply) => {
    const { corpId } = req.params as { corpId: string };
    const { msg_signature, timestamp, nonce } = req.query as Record<string, string | undefined>;
    const rawXml = typeof req.body === 'string' ? req.body : '';
    const encrypted = extractXmlTag(rawXml, 'Encrypt');
    if (!msg_signature || !timestamp || !nonce || !encrypted) {
      return reply.code(403).type('text/plain').send('forbidden');
    }
    // P1-6：±300s 时间窗防重放
    const tsSec = Number(timestamp);
    if (!Number.isFinite(tsSec) || Math.abs(Math.floor(Date.now() / 1000) - tsSec) > 300) {
      return reply.code(403).type('text/plain').send('forbidden');
    }

    const route = await withPlatformAdminTransaction(deps.db, (tx) =>
      wecomConnectionRepository.lookupActiveConnectionRouteByCorpIdPlatform(tx, corpId),
    );
    if (!route) {
      deps.logger.warn({ corpId }, '企微事件推送命中未激活 corpId');
      return reply.code(403).type('text/plain').send('forbidden');
    }

    const creds = decryptCredentialPayload<{ callbackToken: string; encodingAesKey: string }>(
      route.encryptedCredentials,
      deps.keyRing,
    );
    const valid = verifyWecomSignature({
      token: creds.callbackToken,
      timestamp,
      nonce,
      encrypted,
      msgSignature: msg_signature,
    });
    if (!valid) {
      deps.logger.warn({ tenantId: route.tenantId, corpId }, '企微事件回调验签失败');
      return reply.code(403).type('text/plain').send('forbidden');
    }

    let plainXml: string;
    try {
      plainXml = decryptWecomMessage({
        encodingAesKey: creds.encodingAesKey,
        expectedCorpId: corpId,
        encrypted,
      });
    } catch {
      return reply.code(403).type('text/plain').send('forbidden');
    }

    const traceId = IdFactory.trace();
    const event = extractXmlTag(plainXml, 'Event');
    const changeType = extractXmlTag(plainXml, 'ChangeType');

    if (event === 'kf_msg_or_event') {
      const openKfId = extractXmlTag(plainXml, 'OpenKfId') ?? '';
      const token = extractXmlTag(plainXml, 'Token') ?? '';
      if (openKfId && token) {
        await deps.jobQueue.enqueue(
          JOB_QUEUES.WECOM_REALTIME,
          WECOM_REALTIME_JOB_NAMES.KF_SYNC_MSG,
          {
            traceId,
            tenantId: route.tenantId,
            idempotencyKey: `wecom:kf-sync:${openKfId}:${token}`,
            deliveryId: IdFactory.trace(),
            triggerSource: 'event',
            payload: { openKfId, token },
          },
          { attempts: 2 },
        );
      }
      return reply.code(200).type('text/plain').send('success');
    }

    if (event === 'change_external_contact' && changeType === 'add_external_contact') {
      const externalUserId = extractXmlTag(plainXml, 'ExternalUserID') ?? '';
      const followUserId = extractXmlTag(plainXml, 'UserID') ?? '';
      const stateCode = extractXmlTag(plainXml, 'State');
      const welcomeCode = extractXmlTag(plainXml, 'WelcomeCode');
      const rawCreateTime = Number(extractXmlTag(plainXml, 'CreateTime'));
      const createTimeSec =
        Number.isFinite(rawCreateTime) && rawCreateTime > 0
          ? rawCreateTime
          : Math.floor(Date.now() / 1000);

      if (externalUserId && followUserId) {
        const sysCtx: TenantContext = {
          tenantId: route.tenantId,
          userId: SYSTEM_WECOM_ACTOR_ID,
          role: 'tenant_owner',
          traceId,
        };
        const { welcomeJobId, ingestJobId } = await deps.welcomeService.acceptAddExternalContactCallback(sysCtx, {
          connectionId: route.id,
          contactExternalUserId: externalUserId,
          followWecomUserId: followUserId,
          stateCode,
          welcomeCode,
          eventCreateTimeSec: createTimeSec,
        });

        // 独立欢迎语专属队列优先投递（R3-02：绝不排在慢回复之后）
        if (welcomeJobId) {
          await deps.jobQueue.enqueue(
            JOB_QUEUES.WECOM_WELCOME,
            WECOM_WELCOME_JOB_NAMES.CONTACT_WELCOME,
            {
              traceId,
              tenantId: route.tenantId,
              idempotencyKey: `wecom:welcome:${welcomeJobId}`,
              deliveryId: IdFactory.trace(),
              triggerSource: 'event',
              payload: { actionJobId: welcomeJobId },
            },
            { attempts: 1 },
          );
        }
        await deps.jobQueue.enqueue(
          JOB_QUEUES.ASYNC_WORKLOAD,
          ASYNC_WORKLOAD_JOB_NAMES.WECOM_INGEST,
          {
            traceId,
            tenantId: route.tenantId,
            idempotencyKey: `wecom:ingest:${ingestJobId}`,
            deliveryId: IdFactory.trace(),
            triggerSource: 'event',
            payload: { actionJobId: ingestJobId },
          },
          { attempts: 3, backoffDelayMs: 3_000 },
        );
      }
      return reply.code(200).type('text/plain').send('success');
    }

    return reply.code(200).type('text/plain').send('success');
  });
}
