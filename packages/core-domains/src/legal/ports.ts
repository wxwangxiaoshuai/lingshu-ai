import type {
  FileId,
  LegalContractDiffId,
  LegalContractReviewId,
  TenantContext,
  TenantId,
  TraceId,
  UserId,
} from '@lingshu/shared';

/** 平台内置付费连接器调用入参（与 capability-hub PlatformConnectorInvoker 结构等价，零反向依赖） */
export interface PlatformInvokeInput {
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly traceId: TraceId;
  readonly connectorSlug: 'pkulaw_mcp' | 'qcc_mcp' | string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly cacheTtlSeconds?: number;
  readonly timeoutMs?: number;
  readonly billingMode: 'SKIP_BY_PARENT' | 'INDEPENDENT';
}

export type PlatformInvokeResult<T = unknown> =
  | {
      readonly ok: true;
      readonly data: T;
      readonly cacheHit: boolean;
      readonly durationMs: number;
      readonly estimatedCostMicros: number;
    }
  | {
      readonly ok: false;
      readonly degraded: true;
      readonly reason: 'NOT_CONFIGURED' | 'CIRCUIT_OPEN' | 'TIMEOUT' | 'UPSTREAM_ERROR';
      readonly message: string;
    };

export interface PlatformConnectorInvokerPort {
  invoke<T = unknown>(input: PlatformInvokeInput): Promise<PlatformInvokeResult<T>>;
}

/** 北大法宝不可用时降级检索 906 官方合规知识库的出站端口 */
export interface LegalOfficialKbFallbackPort {
  searchComplianceRedlines(input: {
    readonly tenantId: TenantId;
    readonly query: string;
    readonly limit?: number;
  }): Promise<Array<{ readonly title: string; readonly content: string }>>;
}

/** 合同原件读取、导出产物上传签名与物理销毁出站端口 */
export interface LegalFileStoragePort {
  downloadFileBuffer(tenantId: TenantId, fileId: FileId): Promise<{
    readonly buffer: Buffer;
    readonly fileName: string;
    readonly mimeType: string;
  }>;
  uploadTempExportAndSign(input: {
    readonly tenantId: TenantId;
    readonly fileName: string;
    readonly buffer: Buffer;
    readonly mimeType: string;
  }): Promise<{ readonly downloadUrl: string; readonly expiresInSeconds: number }>;
  purgeFiles(tenantId: TenantId, fileIds: readonly FileId[]): Promise<void>;
}

/** 法务异步任务入队端口（复用 async_workload 队列） */
export interface LegalAsyncJobPort {
  enqueueContractReview(input: {
    readonly tenantId: TenantId;
    readonly userId: UserId;
    readonly role: TenantContext['role'];
    readonly traceId: TraceId;
    readonly reviewId: LegalContractReviewId;
    readonly enableCompanyCheck: boolean;
  }): Promise<string>;
  enqueueContractDiff(input: {
    readonly tenantId: TenantId;
    readonly userId: UserId;
    readonly role: TenantContext['role'];
    readonly traceId: TraceId;
    readonly diffId: LegalContractDiffId;
  }): Promise<string>;
  enqueueFilePurge(input: {
    readonly tenantId: TenantId;
    readonly traceId: TraceId;
    readonly reviewId: LegalContractReviewId;
    readonly fileIds: readonly FileId[];
  }): Promise<string>;
  enqueueAwaitingConfirmTimeout(input: {
    readonly tenantId: TenantId;
    readonly traceId: TraceId;
    readonly reviewId: LegalContractReviewId;
    readonly delayMs: number;
  }): Promise<string>;
}

/** 可插拔法务 LLM 推理端口（未装配模型网关时可安全降级至确定性规则引擎） */
export interface LegalLlmPort {
  generateJson<T>(input: {
    readonly ctx: TenantContext;
    readonly systemPrompt: string;
    readonly userPrompt: string;
    readonly temperature?: number;
  }): Promise<T | null>;
}
