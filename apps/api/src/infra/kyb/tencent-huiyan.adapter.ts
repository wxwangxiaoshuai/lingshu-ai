import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Logger } from '@lingshu/shared';
import {
  KybProviderUnavailableError,
  type FaceVerifyProviderPort,
  type QueryFaceResultOutput,
} from './kyb-provider.port.js';

const TENCENT_HUIYAN_PROVIDER_CODE = 'tencent_huiyan';
const HUIYAN_TIMEOUT_MS = 5_000;
const DEFAULT_FACE_SESSION_TTL_SECONDS = 900;

export interface MockHuiyanState {
  /** 测试可手动覆写某个 faceSessionId 的模拟结果（用于联调 PC 扫码从 PENDING -> PASSED/FAILED） */
  readonly overrides: Map<string, QueryFaceResultOutput | 'THROW_UNAVAILABLE'>;
  queryCallCount: number;
}

/** 腾讯慧眼人脸核身协议级 Mock 适配器（支持可编程规则与状态覆写） */
export function createMockTencentHuiyanAdapter(opts: {
  state?: MockHuiyanState;
  now?: () => Date;
} = {}): { adapter: FaceVerifyProviderPort; state: MockHuiyanState } {
  const state: MockHuiyanState = opts.state ?? { overrides: new Map(), queryCallCount: 0 };
  const nowFn = opts.now ?? (() => new Date());

  const adapter: FaceVerifyProviderPort = {
    getProviderCode: () => TENCENT_HUIYAN_PROVIDER_CODE,

    async initFaceSession(input) {
      const faceSessionId = `face_${randomBytes(10).toString('hex')}`;
      const expiresAt = new Date(nowFn().getTime() + DEFAULT_FACE_SESSION_TTL_SECONDS * 1000);
      const verifyUrl = `https://mock-huiyan.local/verify?bizToken=${faceSessionId}&redirect=${encodeURIComponent(input.redirectUrl)}`;
      return {
        faceSessionId,
        verifyUrl,
        sdkToken: `sdk_${faceSessionId}`,
        expiresAt,
      };
    },

    async queryFaceResult(input): Promise<QueryFaceResultOutput> {
      state.queryCallCount += 1;

      const override = state.overrides.get(input.faceSessionId);
      if (override === 'THROW_UNAVAILABLE') {
        throw new KybProviderUnavailableError(TENCENT_HUIYAN_PROVIDER_CODE, '腾讯慧眼服务超时或 5xx');
      }
      if (override) return override;

      if (input.faceSessionId === 'ERR_FACE' || input.faceSessionId.startsWith('ERR_')) {
        throw new KybProviderUnavailableError(TENCENT_HUIYAN_PROVIDER_CODE, '腾讯慧眼服务超时或 5xx');
      }
      if (input.faceSessionId === 'PENDING_FACE' || input.faceSessionId.startsWith('PENDING_')) {
        return { status: 'PENDING' };
      }
      if (input.faceSessionId === 'FAIL_FACE' || input.faceSessionId.startsWith('FAIL_')) {
        return {
          status: 'FAILED',
          reason: '法人活体人脸核身未通过，请重新核验',
          rawMeta: { mock: true },
        };
      }
      return { status: 'PASSED', rawMeta: { mock: true, sim: 99.1 } };
    },
  };

  return { adapter, state };
}

function sha256Hex(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

/** 腾讯云 TC3-HMAC-SHA256 请求签名构造器 */
function buildTencentTc3Headers(input: {
  secretId: string;
  secretKey: string;
  host: string;
  service: string;
  action: string;
  version: string;
  region: string;
  payload: string;
  timestampSec: number;
}): Record<string, string> {
  const date = new Date(input.timestampSec * 1000).toISOString().slice(0, 10);
  const canonicalHeaders = `content-type:application/json; charset=utf-8\nhost:${input.host}\n`;
  const signedHeaders = 'content-type;host';
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    sha256Hex(input.payload),
  ].join('\n');

  const credentialScope = `${date}/${input.service}/tc3_request`;
  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(input.timestampSec),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const secretDate = hmacSha256(`TC3${input.secretKey}`, date);
  const secretService = hmacSha256(secretDate, input.service);
  const secretSigning = hmacSha256(secretService, 'tc3_request');
  const signature = createHmac('sha256', secretSigning).update(stringToSign, 'utf8').digest('hex');

  return {
    Authorization: `TC3-HMAC-SHA256 Credential=${input.secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    'Content-Type': 'application/json; charset=utf-8',
    Host: input.host,
    'X-TC-Action': input.action,
    'X-TC-Version': input.version,
    'X-TC-Region': input.region,
    'X-TC-Timestamp': String(input.timestampSec),
  };
}

export interface ProdTencentHuiyanConfig {
  readonly secretId: string;
  readonly secretKey: string;
  readonly ruleId: string;
  readonly region: string;
  readonly logger: Logger;
}

/** 腾讯慧眼人脸核身生产适配器（TC3-HMAC-SHA256 + DetectAuth / GetDetectInfoEnhanced，单次 <= 5s） */
export function createProdTencentHuiyanAdapter(config: ProdTencentHuiyanConfig): FaceVerifyProviderPort {
  const host = 'faceid.tencentcloudapi.com';

  async function callFaceIdApi<T>(action: string, body: Record<string, unknown>, traceId: string): Promise<T> {
    const payload = JSON.stringify(body);
    const headers = buildTencentTc3Headers({
      secretId: config.secretId,
      secretKey: config.secretKey,
      host,
      service: 'faceid',
      action,
      version: '2018-03-01',
      region: config.region,
      payload,
      timestampSec: Math.floor(Date.now() / 1000),
    });

    try {
      const res = await fetch(`https://${host}/`, {
        method: 'POST',
        headers,
        body: payload,
        signal: AbortSignal.timeout(HUIYAN_TIMEOUT_MS),
      });
      if (res.status >= 500 || res.status === 429 || !res.ok) {
        throw new KybProviderUnavailableError(TENCENT_HUIYAN_PROVIDER_CODE, `腾讯慧眼 ${action} 返回 ${res.status}`);
      }
      const json = (await res.json()) as { Response?: T & { Error?: { Code?: string; Message?: string } } };
      if (!json.Response || json.Response.Error) {
        throw new KybProviderUnavailableError(
          TENCENT_HUIYAN_PROVIDER_CODE,
          json.Response?.Error?.Message || `腾讯慧眼 ${action} 响应异常`,
        );
      }
      return json.Response;
    } catch (err) {
      if (err instanceof KybProviderUnavailableError) throw err;
      config.logger.warn({ traceId, action, err }, '腾讯慧眼网络调用失败');
      throw new KybProviderUnavailableError(TENCENT_HUIYAN_PROVIDER_CODE, '人脸核身服务暂时不可用', err);
    }
  }

  return {
    getProviderCode: () => TENCENT_HUIYAN_PROVIDER_CODE,

    async initFaceSession(input) {
      const res = await callFaceIdApi<{ BizToken: string; Url: string }>(
        'DetectAuth',
        {
          RuleId: config.ruleId,
          Name: input.legalPersonName,
          IdCard: input.legalPersonIdNo,
          RedirectUrl: input.redirectUrl,
        },
        input.traceId,
      );
      return {
        faceSessionId: res.BizToken,
        verifyUrl: res.Url,
        sdkToken: res.BizToken,
        expiresAt: new Date(Date.now() + DEFAULT_FACE_SESSION_TTL_SECONDS * 1000),
      };
    },

    async queryFaceResult(input): Promise<QueryFaceResultOutput> {
      const res = await callFaceIdApi<{
        Text?: { ErrCode?: number; ErrMsg?: string; LiveStatus?: number; Comparestatus?: number };
      }>(
        'GetDetectInfoEnhanced',
        {
          BizToken: input.faceSessionId,
          RuleId: config.ruleId,
          InfoType: '1',
        },
        input.traceId,
      );
      const text = res.Text;
      // 腾讯云 FaceID：ErrCode === -1 或尚未完成核身时返回 PENDING
      if (!text || text.ErrCode === undefined || text.ErrCode === -1) {
        return { status: 'PENDING' };
      }
      if (text.ErrCode === 0) {
        return { status: 'PASSED', rawMeta: { errCode: 0 } };
      }
      return {
        status: 'FAILED',
        reason: text.ErrMsg || '法人活体人脸核身未通过，请重新核验',
        rawMeta: { errCode: text.ErrCode },
      };
    },
  };
}
