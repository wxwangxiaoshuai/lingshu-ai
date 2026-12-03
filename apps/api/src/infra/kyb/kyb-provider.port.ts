import type { TraceId } from '@lingshu/shared';

/** 上游 5xx / 网络超时 / 限流异常：触发 503，严禁扣减商家免费额度与消费人脸会话 */
export class KybProviderUnavailableError extends Error {
  constructor(
    public readonly providerCode: string,
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'KybProviderUnavailableError';
  }
}

export interface EnterpriseVerifyInput {
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  /** 瞬时透传给供应商，严禁落明文库与日志 */
  readonly legalPersonIdNo: string;
  readonly traceId: TraceId;
}

export interface EnterpriseVerifyResult {
  readonly passed: boolean;
  readonly reason?: string;
  readonly rawMeta?: Record<string, unknown>;
}

/** 企业工商四要素核验独立 Port（与人脸核身物理拆解，支持按需替换） */
export interface EnterpriseVerifyProviderPort {
  getProviderCode(): string;
  verifyEnterpriseFourFactors(input: EnterpriseVerifyInput): Promise<EnterpriseVerifyResult>;
}

export interface InitFaceSessionInput {
  readonly legalPersonName: string;
  readonly legalPersonIdNo: string;
  /** 刷脸完成后腾讯侧前端回跳地址（已通过白名单校验） */
  readonly redirectUrl: string;
  readonly traceId: TraceId;
}

export interface InitFaceSessionOutput {
  readonly faceSessionId: string;
  readonly verifyUrl: string;
  readonly sdkToken: string;
  readonly expiresAt: Date;
}

export type QueryFaceResultOutput =
  | { readonly status: 'PENDING' }
  | { readonly status: 'PASSED'; readonly rawMeta?: Record<string, unknown> }
  | { readonly status: 'FAILED'; readonly reason: string; readonly rawMeta?: Record<string, unknown> };

/** 法人活体人脸核身独立 Port（支持前端跳转/PC 扫码三态轮询） */
export interface FaceVerifyProviderPort {
  getProviderCode(): string;
  initFaceSession(input: InitFaceSessionInput): Promise<InitFaceSessionOutput>;
  queryFaceResult(input: {
    readonly faceSessionId: string;
    readonly legalPersonName: string;
    readonly traceId: TraceId;
  }): Promise<QueryFaceResultOutput>;
}

export interface ProviderRegistry<T extends { getProviderCode(): string }> {
  register(provider: T): void;
  get(code: string): T;
  getDefault(): T;
}

export function createProviderRegistry<T extends { getProviderCode(): string }>(
  defaultCode: string,
  label: string,
): ProviderRegistry<T> {
  const map = new Map<string, T>();
  return {
    register(provider) {
      map.set(provider.getProviderCode(), provider);
    },
    get(code) {
      const found = map.get(code);
      if (!found) throw new Error(`未注册${label}适配器: ${code}`);
      return found;
    },
    getDefault() {
      return this.get(defaultCode);
    },
  };
}
