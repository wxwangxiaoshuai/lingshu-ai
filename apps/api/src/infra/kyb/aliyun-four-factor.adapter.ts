import type { Logger } from '@lingshu/shared';
import {
  KybProviderUnavailableError,
  type EnterpriseVerifyProviderPort,
} from './kyb-provider.port.js';

const ALIYUN_KYB_PROVIDER_CODE = 'aliyun_four_factor_v2';
const ALIYUN_TIMEOUT_MS = 5_000;

/** 阿里云企业四要素 V2 协议级 Mock 适配器（FAIL 前缀模拟业务驳回，ERR_ 前缀模拟上游故障） */
export function createMockAliyunFourFactorAdapter(): EnterpriseVerifyProviderPort {
  return {
    getProviderCode: () => ALIYUN_KYB_PROVIDER_CODE,

    async verifyEnterpriseFourFactors(input) {
      const code = input.creditCode.trim().toUpperCase();
      if (code.startsWith('ERR_') || code.startsWith('ERR')) {
        throw new KybProviderUnavailableError(ALIYUN_KYB_PROVIDER_CODE, '阿里云企业四要素服务超时或 5xx');
      }
      if (code.startsWith('FAIL')) {
        return {
          passed: false,
          reason: '企业名称、统一社会信用代码与法人信息不一致',
          rawMeta: { mock: true, code: 'MISMATCH' },
        };
      }
      return {
        passed: true,
        rawMeta: { mock: true, code: 'MATCH' },
      };
    },
  };
}

export interface ProdAliyunFourFactorConfig {
  readonly appCode: string;
  readonly endpoint?: string;
  readonly logger: Logger;
}

/** 阿里云企业四要素 V2 生产适配器（单次严格 <= 5s 超时，严禁打印身份证号原文） */
export function createProdAliyunFourFactorAdapter(config: ProdAliyunFourFactorConfig): EnterpriseVerifyProviderPort {
  const endpoint =
    config.endpoint?.trim() || 'https://companyfour.market.alicloudapi.com/company/four/v2';

  return {
    getProviderCode: () => ALIYUN_KYB_PROVIDER_CODE,

    async verifyEnterpriseFourFactors(input) {
      try {
        const body = new URLSearchParams({
          companyName: input.companyName,
          creditCode: input.creditCode,
          legalPersonName: input.legalPersonName,
          idCard: input.legalPersonIdNo,
        });
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `APPCODE ${config.appCode}`,
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          },
          body: body.toString(),
          signal: AbortSignal.timeout(ALIYUN_TIMEOUT_MS),
        });

        if (res.status >= 500 || res.status === 429) {
          throw new KybProviderUnavailableError(
            ALIYUN_KYB_PROVIDER_CODE,
            `阿里云企业四要素返回上游异常状态 ${res.status}`,
          );
        }
        if (!res.ok) {
          throw new KybProviderUnavailableError(
            ALIYUN_KYB_PROVIDER_CODE,
            `阿里云企业四要素调用异常 ${res.status}`,
          );
        }

        const payload = (await res.json()) as {
          code?: string | number;
          data?: { result?: string | number; desc?: string };
          message?: string;
        };
        // 阿里云企业四要素响应：顶层 code 仅表示接口调用成功，必须严格校验 data.result === '1' 才允许通过（禁 || 短路）
        const codeStr = payload.code !== undefined && payload.code !== null ? String(payload.code) : '';
        const resultStr =
          payload.data?.result !== undefined && payload.data?.result !== null
            ? String(payload.data.result)
            : '';
        const apiSuccess = codeStr === '' || codeStr === '0' || codeStr === '200';
        const matched = apiSuccess && resultStr === '1';
        if (matched) {
          return { passed: true, rawMeta: { providerCode: ALIYUN_KYB_PROVIDER_CODE, code: payload.code } };
        }
        return {
          passed: false,
          reason: payload.data?.desc || payload.message || '企业四要素核验未通过',
          rawMeta: { providerCode: ALIYUN_KYB_PROVIDER_CODE, code: payload.code },
        };
      } catch (err) {
        if (err instanceof KybProviderUnavailableError) throw err;
        config.logger.warn({ traceId: input.traceId, err }, '阿里云企业四要素网络调用失败');
        throw new KybProviderUnavailableError(ALIYUN_KYB_PROVIDER_CODE, '企业四要素核验服务暂时不可用', err);
      }
    },
  };
}
