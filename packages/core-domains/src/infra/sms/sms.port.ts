import { createHmac, randomUUID } from 'node:crypto';
import { AppError, type Logger, type SmsScene, type TraceId } from '@lingshu/shared';

export interface SmsSendPayload {
  readonly mobile: string;
  readonly scene: SmsScene;
  readonly code: string;
  readonly traceId: TraceId;
}

export type SmsNotificationTemplateType = 'member_created' | 'password_reset' | 'join_request_approved';

export interface SmsNotificationPayload {
  readonly mobile: string;
  readonly templateType: SmsNotificationTemplateType;
  readonly params: Record<string, string>;
  readonly traceId: TraceId;
}

export interface SmsProviderPort {
  sendCode(input: SmsSendPayload): Promise<void>;
  sendNotification(input: SmsNotificationPayload): Promise<void>;
}

/** 验证码校验消费端口（供 inviteService 等领域服务复用，不耦合具体路由配置） */
export interface SmsVerificationServicePort {
  verifyAndConsumeCode(input: { mobile: string; scene: SmsScene; code: string }): Promise<void>;
}

/** 手机号中间 4 位脱敏：138****8001（严禁明文写入日志） */
export function maskMobile(mobile: string): string {
  if (mobile.length !== 11) return '***';
  return `${mobile.slice(0, 3)}****${mobile.slice(7)}`;
}

/** 开发/测试环境固定码适配器：绝不发起外部网络请求，严禁打印明文验证码与密码 */
export function createDevFixedSmsAdapter(logger: Logger): SmsProviderPort {
  return {
    async sendCode(input: SmsSendPayload): Promise<void> {
      logger.info(
        { traceId: input.traceId, scene: input.scene, mobile: maskMobile(input.mobile) },
        'dev 短信适配器已受理验证码发送（未调用外部通道）',
      );
    },
    async sendNotification(input: SmsNotificationPayload): Promise<void> {
      logger.info(
        { traceId: input.traceId, templateType: input.templateType, mobile: maskMobile(input.mobile) },
        'dev 短信适配器已受理通知短信发送（已隐藏敏感参数，未调用外部通道）',
      );
    },
  };
}

export interface AliyunSmsConfig {
  readonly accessKeyId: string;
  readonly accessKeySecret: string;
  readonly signName: string;
  readonly templateCode: string;
  readonly notifyTemplateCodes?: Partial<Record<SmsNotificationTemplateType, string>>;
  readonly endpoint?: string;
}

function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

async function sendAliyunSmsRequest(
  config: AliyunSmsConfig,
  input: {
    mobile: string;
    templateCode: string;
    templateParam: Record<string, string>;
    traceId: TraceId;
    tag: string;
  },
  logger: Logger,
): Promise<void> {
  const endpoint = config.endpoint ?? 'https://dysmsapi.aliyuncs.com/';
  const params: Record<string, string> = {
    AccessKeyId: config.accessKeyId,
    Action: 'SendSms',
    Format: 'JSON',
    PhoneNumbers: input.mobile,
    RegionId: 'cn-hangzhou',
    SignName: config.signName,
    SignatureMethod: 'HMAC-SHA1',
    SignatureNonce: randomUUID(),
    SignatureVersion: '1.0',
    TemplateCode: input.templateCode,
    TemplateParam: JSON.stringify(input.templateParam),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    Version: '2017-05-25',
  };

  const canonicalQuery = Object.keys(params)
    .sort()
    .map((k) => `${percentEncode(k)}=${percentEncode(params[k]!)}`)
    .join('&');
  const stringToSign = `POST&${percentEncode('/')}&${percentEncode(canonicalQuery)}`;
  const signature = createHmac('sha1', `${config.accessKeySecret}&`).update(stringToSign).digest('base64');

  const body = `${canonicalQuery}&Signature=${percentEncode(signature)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(5_000),
  });

  if (!res.ok) {
    logger.error(
      { traceId: input.traceId, tag: input.tag, status: res.status, mobile: maskMobile(input.mobile) },
      '阿里云短信网关 HTTP 调用失败',
    );
    throw AppError.internal({ provider: 'aliyun_sms', status: res.status });
  }

  const json = (await res.json()) as { Code?: string; Message?: string };
  if (json.Code !== 'OK') {
    logger.error(
      { traceId: input.traceId, tag: input.tag, code: json.Code, mobile: maskMobile(input.mobile) },
      '阿里云短信发送被拒绝',
    );
    throw AppError.internal({ provider: 'aliyun_sms', code: json.Code });
  }

  logger.info(
    { traceId: input.traceId, tag: input.tag, mobile: maskMobile(input.mobile) },
    '阿里云短信已发送',
  );
}

/** 生产环境阿里云短信适配器：基于原生 fetch + HMAC-SHA1（阿里云 RPC 签名），零重型云 SDK 依赖 */
export function createAliyunSmsAdapter(config: AliyunSmsConfig, logger: Logger): SmsProviderPort {
  if (!config.notifyTemplateCodes?.member_created) {
    logger.warn('未配置 ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_MEMBER_CREATED，直接建号通知短信将降级返回 smsSent=false');
  }
  if (!config.notifyTemplateCodes?.password_reset) {
    logger.warn('未配置 ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_PASSWORD_RESET，重置密码通知短信将降级返回 smsSent=false');
  }
  if (!config.notifyTemplateCodes?.join_request_approved) {
    logger.warn('未配置 ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_JOIN_APPROVED，审批通过通知短信将降级返回 smsSent=false');
  }

  return {
    async sendCode(input: SmsSendPayload): Promise<void> {
      await sendAliyunSmsRequest(
        config,
        {
          mobile: input.mobile,
          templateCode: config.templateCode,
          templateParam: { code: input.code },
          traceId: input.traceId,
          tag: `code:${input.scene}`,
        },
        logger,
      );
    },

    async sendNotification(input: SmsNotificationPayload): Promise<void> {
      const tpl = config.notifyTemplateCodes?.[input.templateType];
      if (!tpl) {
        logger.warn(
          { traceId: input.traceId, templateType: input.templateType, mobile: maskMobile(input.mobile) },
          '未配置对应阿里云通知短信模板，触发降级失败',
        );
        throw AppError.internal({ provider: 'aliyun_sms', reason: 'missing_notify_template' });
      }
      await sendAliyunSmsRequest(
        config,
        {
          mobile: input.mobile,
          templateCode: tpl,
          templateParam: input.params,
          traceId: input.traceId,
          tag: `notify:${input.templateType}`,
        },
        logger,
      );
    },
  };
}
