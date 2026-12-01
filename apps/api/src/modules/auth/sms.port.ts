import { createHmac, randomUUID } from 'node:crypto';
import { AppError, type Logger, type SmsScene, type TraceId } from '@lingshu/shared';

export interface SmsSendPayload {
  readonly mobile: string;
  readonly scene: SmsScene;
  readonly code: string;
  readonly traceId: TraceId;
}

export interface SmsProviderPort {
  sendCode(input: SmsSendPayload): Promise<void>;
}

/** 手机号中间 4 位脱敏：138****8001（严禁明文写入日志） */
export function maskMobile(mobile: string): string {
  if (mobile.length !== 11) return '***';
  return `${mobile.slice(0, 3)}****${mobile.slice(7)}`;
}

/** 开发/测试环境固定码适配器：绝不发起外部网络请求，严禁打印明文验证码 */
export function createDevFixedSmsAdapter(logger: Logger): SmsProviderPort {
  return {
    async sendCode(input: SmsSendPayload): Promise<void> {
      logger.info(
        { traceId: input.traceId, scene: input.scene, mobile: maskMobile(input.mobile) },
        'dev 短信适配器已受理验证码发送（未调用外部通道）',
      );
    },
  };
}

export interface AliyunSmsConfig {
  readonly accessKeyId: string;
  readonly accessKeySecret: string;
  readonly signName: string;
  readonly templateCode: string;
  readonly endpoint?: string;
}

function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** 生产环境阿里云短信适配器：基于原生 fetch + HMAC-SHA1（阿里云 RPC 签名），零重型云 SDK 依赖 */
export function createAliyunSmsAdapter(config: AliyunSmsConfig, logger: Logger): SmsProviderPort {
  const endpoint = config.endpoint ?? 'https://dysmsapi.aliyuncs.com/';

  return {
    async sendCode(input: SmsSendPayload): Promise<void> {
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
        TemplateCode: config.templateCode,
        TemplateParam: JSON.stringify({ code: input.code }),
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
          { traceId: input.traceId, status: res.status, mobile: maskMobile(input.mobile) },
          '阿里云短信网关 HTTP 调用失败',
        );
        throw AppError.internal({ provider: 'aliyun_sms', status: res.status });
      }

      const json = (await res.json()) as { Code?: string; Message?: string };
      if (json.Code !== 'OK') {
        logger.error(
          { traceId: input.traceId, code: json.Code, mobile: maskMobile(input.mobile) },
          '阿里云短信发送被拒绝',
        );
        throw AppError.internal({ provider: 'aliyun_sms', code: json.Code });
      }

      logger.info(
        { traceId: input.traceId, scene: input.scene, mobile: maskMobile(input.mobile) },
        '阿里云短信验证码已发送',
      );
    },
  };
}
