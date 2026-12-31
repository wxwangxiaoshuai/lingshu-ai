import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import {
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  type ConnectorAuditStatus,
  type ConnectorId,
  type HoldId,
  type Logger,
  type PlanCode,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  capabilityAuditRepository,
  capabilityConnectorRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type ConnectorRow,
  type LingShuDb,
} from '@lingshu/db';
import type { MeteringService, PricingService } from '@lingshu/core-domains/catalog-pricing';
import { executeHttpBridgeTool } from '../adapters/http-bridge.adapter.js';
import { callMcpTool } from '../adapters/mcp-client.adapter.js';
import type { ResilienceExecutor } from '../adapters/resilience-executor.js';
import {
  buildAuditedResponsePreview,
  redactAuditRequestPayload,
} from '../domain/audit-redactor.js';
import type { CredentialVaultService } from './credential-vault.service.js';

/** 与 core-domains/src/legal/ports.ts 保持结构等价的平台内部连接器调用契约（903 已废弃 billingMode） */
export interface PlatformConnectorInvokeInput {
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly traceId: TraceId;
  readonly connectorSlug: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  /** 平台级脱敏缓存秒数（默认 86400s=24h；传 0 跳过缓存，如强制刷新工商） */
  readonly cacheTtlSeconds?: number;
  /** 单次调用超时毫秒数（默认 10_000ms） */
  readonly timeoutMs?: number;
  /** 可选调用方套餐编码，用于按套餐享受计价折扣 */
  readonly planCode?: PlanCode;
}

export type PlatformConnectorInvokeResult<T = unknown> =
  | {
      readonly ok: true;
      readonly data: T;
      readonly cacheHit: boolean;
      readonly durationMs: number;
      readonly estimatedCostMicros: number;
      readonly chargedPoints: number;
    }
  | {
      readonly ok: false;
      readonly degraded: true;
      readonly reason: 'NOT_CONFIGURED' | 'CIRCUIT_OPEN' | 'TIMEOUT' | 'UPSTREAM_ERROR';
      readonly message: string;
    };

export interface PlatformConnectorInvoker {
  invoke<T = unknown>(input: PlatformConnectorInvokeInput): Promise<PlatformConnectorInvokeResult<T>>;
}

export interface PlatformConnectorInvokerDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly credentialVault: CredentialVaultService;
  readonly resilienceExecutor: ResilienceExecutor;
  /** 生产 4 处装配点（api/job-worker*2/agent-worker）必传；仅单测离线沙箱允许省略 */
  readonly meteringService?: MeteringService;
  /** 可选计价规则查询服务：用于前置识别 PLATFORM_ABSORBED 与读取权威单次采购成本 */
  readonly pricingService?: PricingService;
  readonly fetchImpl: typeof fetch;
  readonly logger: Logger;
  /** 可选：自动化测试或本地离线沙箱注入器（生产不传，走真实 MCP/HTTP 通道） */
  readonly transportOverride?: (
    connector: ConnectorRow,
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<{ readonly text: string; readonly bytes: number }>;
}

/** 递归键名排序 + 字符串去首尾空白，确保等价参数命中同一 24h 平台缓存 */
function canonicalizeValue(value: unknown): unknown {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonicalizeValue(v);
    }
    return out;
  }
  return value;
}

export function buildCanonicalConnectorCacheKey(
  connectorSlug: string,
  toolName: string,
  args: Record<string, unknown>,
): string {
  const canonical = JSON.stringify(canonicalizeValue(args));
  const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 32);
  return RedisKeys.platformConnectorCache(connectorSlug, toolName, hash);
}

/** 默认单次上游采购预估成本（微元整数，供管理端 7 天成本大盘观测） */
function resolveToolCostMicros(connectorSlug: string, toolName: string): number {
  if (connectorSlug === 'weather_intel') {
    return 0;
  }
  if (connectorSlug === 'qcc_mcp') {
    return toolName === 'qcc-ipr' ? 80_000 : 120_000;
  }
  if (connectorSlug === 'pkulaw_mcp') {
    return 30_000;
  }
  return 20_000;
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    /timeout|aborted/i.test(err.message)
  );
}

function parseJsonOrText<T>(rawText: string): T {
  try {
    return JSON.parse(rawText) as T;
  } catch {
    return { text: rawText } as T;
  }
}

/**
 * 905/903 平台内置付费连接器（SYSTEM_INTERNAL）统一服务端调用与按工具 meterKey 计费通道：
 * 1. 按 connector.toolsSnapshot 中工具绑定的 meterKey 走 Hold -> Execute/Cache -> Commit/Release；
 * 2. 命中 24h 平台脱敏缓存仍正常扣分（缓存仅省平台采购成本并提速，审计记 cacheHit=true, estimatedCostMicros=0）；
 * 3. 未命中缓存时前置校验凭证就绪（未配凭证直接降级返回 0 Hold），经 try/finally 保证异常/超时/熔断 100% 释放 Hold（0 扣分、零泄漏）。
 */
export function createPlatformConnectorInvoker(
  deps: PlatformConnectorInvokerDeps,
): PlatformConnectorInvoker {
  async function writeAuditSafe(
    connector: ConnectorRow,
    input: PlatformConnectorInvokeInput,
    result: {
      readonly status: ConnectorAuditStatus;
      readonly cacheHit: boolean;
      readonly meterKey: string | null;
      readonly chargedPoints: number;
      readonly estimatedCostMicros: number;
      readonly durationMs: number;
      readonly responseBytes?: number;
      readonly responsePreview?: string | null;
      readonly responseTruncated?: boolean;
      readonly errorCode?: string | null;
    },
  ): Promise<void> {
    await withTenantTransaction(deps.db, input.tenantId, (tx) =>
      capabilityAuditRepository.create(tx, input.tenantId, {
        id: IdFactory.connectorAudit(),
        userId: input.userId,
        connectorId: connector.id as ConnectorId,
        traceId: input.traceId,
        rawToolName: input.toolName,
        namespacedToolName: `${connector.slug}__${input.toolName}`,
        transportType: connector.transportType,
        isSandbox: false,
        dryRun: false,
        status: result.status,
        durationMs: result.durationMs,
        responseBytes: result.responseBytes ?? 0,
        requestPayload: redactAuditRequestPayload(input.args),
        responsePreview: result.responsePreview ?? null,
        responseTruncated: result.responseTruncated ?? false,
        meterKey: result.meterKey,
        chargedPoints: result.chargedPoints,
        cacheHit: result.cacheHit,
        estimatedCostMicros: result.estimatedCostMicros,
        errorCode: result.errorCode ?? null,
      }),
    ).catch((err) => {
      deps.logger.warn(
        { err, traceId: input.traceId, tenantId: input.tenantId, connectorSlug: input.connectorSlug },
        '写入平台内置连接器调用审计失败（已忽略，不阻塞业务）',
      );
    });
  }

  return {
    async invoke<T = unknown>(
      input: PlatformConnectorInvokeInput,
    ): Promise<PlatformConnectorInvokeResult<T>> {
      const startedAt = Date.now();
      const ttl = input.cacheTtlSeconds ?? 86_400;
      const cacheKey = buildCanonicalConnectorCacheKey(input.connectorSlug, input.toolName, input.args);

      const connector = await withPlatformAdminTransaction(deps.db, (tx) =>
        capabilityConnectorRepository.findSystemInternalBySlugPlatform(tx, input.connectorSlug),
      );
      if (!connector || connector.status !== 'ACTIVE') {
        return {
          ok: false,
          degraded: true,
          reason: 'NOT_CONFIGURED',
          message: `平台内置连接器 ${input.connectorSlug} 未启用或尚未配置凭证`,
        };
      }

      const toolSnap = connector.toolsSnapshot.find((t) => t.rawToolName === input.toolName);
      const meterKey = toolSnap?.meterKey ?? null;
      const meteringCtx: TenantContext = {
        tenantId: input.tenantId,
        userId: input.userId,
        role: 'tenant_owner',
        traceId: input.traceId,
        ...(input.planCode ? { entitlements: { planCode: input.planCode, permissions: [], quotaOverrides: {} } as never } : {}),
      };
      const argsHash = createHash('sha256').update(cacheKey).digest('hex').slice(0, 12);

      // 前置读取权威计价规则：识别 PLATFORM_ABSORBED 并读取采购成本（消除硬编码双源）
      const activeRule =
        meterKey && deps.pricingService
          ? await deps.pricingService.getActiveMeterByKey(meterKey).catch(() => null)
          : null;
      const isPlatformAbsorbed =
        input.tenantId === PLATFORM_TENANT_ID ||
        activeRule?.chargeConfig?.strategy === 'PLATFORM_ABSORBED';
      const ruleUnitCostMicros =
        activeRule && 'unitCostMicros' in activeRule.costConfig && typeof activeRule.costConfig.unitCostMicros === 'number'
          ? activeRule.costConfig.unitCostMicros
          : null;

      let holdId: HoldId | null = null;
      const acquireHoldIfMetered = async (): Promise<void> => {
        if (!meterKey || !deps.meteringService || isPlatformAbsorbed) return;
        const hold = await deps.meteringService.estimateAndHold(meteringCtx, {
          meterKey,
          estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
          // 确定性幂等键：同 traceId + 同工具 + 同参数重试绝不重复扣费
          idempotencyKey: `mcp_tool:${input.tenantId}:${input.traceId}:${input.connectorSlug}:${input.toolName}:${argsHash}`,
        });
        holdId = hold.holdId;
      };

      const commitIfHeld = async (): Promise<{ readonly actualPoints: number; readonly costCnyMicros: number }> => {
        if (!holdId || !deps.meteringService) return { actualPoints: 0, costCnyMicros: 0 };
        const currentHoldId = holdId;
        holdId = null;
        const settled = await deps.meteringService.settleCommit(meteringCtx, {
          holdId: currentHoldId,
          actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
        });
        return { actualPoints: settled.actualPoints, costCnyMicros: settled.costCnyMicros };
      };

      const releaseIfHeld = async (reason: string): Promise<void> => {
        if (!holdId || !deps.meteringService) return;
        const currentHoldId = holdId;
        holdId = null;
        await deps.meteringService
          .releaseHold(meteringCtx, { holdId: currentHoldId, failureReason: reason })
          .catch(() => undefined);
      };

      // 1. 命中 24h 平台缓存：仍正常 Hold + Commit 扣分（缓存仅省平台采购成本并提速）
      if (ttl > 0) {
        const cached = await deps.redis.get(cacheKey).catch(() => null);
        if (cached) {
          await acquireHoldIfMetered();
          try {
            const { actualPoints: chargedPoints } = await commitIfHeld();
            const durationMs = Date.now() - startedAt;
            await writeAuditSafe(connector, input, {
              status: 'SUCCESS',
              cacheHit: true,
              meterKey,
              chargedPoints,
              estimatedCostMicros: 0,
              durationMs,
              responseBytes: Buffer.byteLength(cached, 'utf8'),
            });
            return {
              ok: true,
              data: parseJsonOrText<T>(cached),
              cacheHit: true,
              durationMs,
              estimatedCostMicros: 0,
              chargedPoints,
            };
          } finally {
            await releaseIfHeld('CACHE_COMMIT_ABORTED');
          }
        }
      }

      // 2. 未命中缓存：前置校验运行时凭证（未配凭证直接降级返回，绝不建 Hold 防泄漏）
      let authHeaders: Record<string, string> = {};
      let authQuery: Record<string, string> = {};
      if (connector.authScope === 'PLATFORM_SHARED' && connector.authType !== 'NONE' && !deps.transportOverride) {
        const resolved = await deps.credentialVault.resolveRuntimeAuth(
          {
            tenantId: PLATFORM_TENANT_ID,
            userId: input.userId,
            role: 'platform_admin',
            traceId: input.traceId,
          },
          {
            connectorId: connector.id as ConnectorId,
            authScope: 'PLATFORM_SHARED',
            authType: connector.authType,
            authConfig: connector.authConfig,
          },
        );
        if (!resolved) {
          return {
            ok: false,
            degraded: true,
            reason: 'NOT_CONFIGURED',
            message: `平台内置连接器 ${input.connectorSlug} 尚未配置 API 凭证`,
          };
        }
        authHeaders = resolved.headers;
        authQuery = resolved.query;
      }

      // 3. 凭证就绪后再预冻结，经 try/finally 确保任何非 Commit 出口 100% 释放 Hold
      await acquireHoldIfMetered();
      let releaseReason = 'UNEXPECTED_EXIT';
      try {
        const execRes = await deps.resilienceExecutor.execute({
          tenantId: PLATFORM_TENANT_ID,
          connectorId: connector.id,
          timeoutMs: input.timeoutMs ?? 10_000,
          fn: async (signal) => {
            if (deps.transportOverride) {
              return deps.transportOverride(connector, input.toolName, input.args);
            }
            if (connector.transportType === 'MCP_STREAMABLE_HTTP') {
              const endpointUrl = String(connector.endpointConfig.url ?? '');
              if (!endpointUrl) {
                throw AppError.of({
                  code: 'CONNECTOR_NOT_FOUND',
                  httpStatus: 503,
                  message: '平台内置连接器端点未配置',
                });
              }
              return callMcpTool({
                transportType: 'MCP_STREAMABLE_HTTP',
                endpointUrl,
                headers: {
                  ...((connector.endpointConfig.headers as Record<string, string> | undefined) ?? {}),
                  ...authHeaders,
                },
                fetchImpl: deps.fetchImpl,
                signal,
                rawToolName: input.toolName,
                args: input.args,
              });
            }
            if (!toolSnap?.httpSpec) {
              throw AppError.of({
                code: 'CONNECTOR_TOOL_NOT_FOUND',
                httpStatus: 404,
                message: `连接器工具 ${input.toolName} 未定义`,
              });
            }
            return executeHttpBridgeTool({
              httpSpec: toolSnap.httpSpec,
              args: input.args,
              authHeaders,
              authQuery,
              fetchImpl: deps.fetchImpl,
              signal,
            });
          },
        });

        // 拦截 MCP 业务报错（isError: true）：绝不写入 24h 全平台缓存，也不扣租户积分
        if ('isError' in execRes && execRes.isError === true) {
          releaseReason = 'MCP_TOOL_IS_ERROR';
          const durationMs = Date.now() - startedAt;
          const preview = buildAuditedResponsePreview(execRes.text);
          await writeAuditSafe(connector, input, {
            status: 'FAILED',
            cacheHit: false,
            meterKey,
            chargedPoints: 0,
            estimatedCostMicros: 0,
            durationMs,
            responseBytes: execRes.bytes,
            responsePreview: preview.responsePreview,
            responseTruncated: preview.responseTruncated,
            errorCode: 'MCP_TOOL_IS_ERROR',
          });
          return {
            ok: false,
            degraded: true,
            reason: 'UPSTREAM_ERROR',
            message: execRes.text.slice(0, 300) || `平台内置连接器 ${input.connectorSlug} 返回业务错误`,
          };
        }

        if (ttl > 0) {
          await deps.redis.set(cacheKey, execRes.text, 'EX', ttl).catch(() => undefined);
        }
        const { actualPoints: chargedPoints, costCnyMicros } = await commitIfHeld();
        const durationMs = Date.now() - startedAt;
        const estimatedCostMicros =
          costCnyMicros > 0
            ? costCnyMicros
            : (ruleUnitCostMicros ?? resolveToolCostMicros(connector.slug, input.toolName));
        const preview = buildAuditedResponsePreview(execRes.text);
        await writeAuditSafe(connector, input, {
          status: 'SUCCESS',
          cacheHit: false,
          meterKey,
          chargedPoints,
          estimatedCostMicros,
          durationMs,
          responseBytes: execRes.bytes,
          responsePreview: preview.responsePreview,
          responseTruncated: preview.responseTruncated,
        });
        return {
          ok: true,
          data: parseJsonOrText<T>(execRes.text),
          cacheHit: false,
          durationMs,
          estimatedCostMicros,
          chargedPoints,
        };
      } catch (err) {
        const durationMs = Date.now() - startedAt;
        const code = err instanceof AppError ? err.code : 'UPSTREAM_ERROR';
        const isCircuitOpen = code === 'CONNECTOR_CIRCUIT_OPEN';
        const isTimeout = !isCircuitOpen && isTimeoutError(err);
        const auditStatus: ConnectorAuditStatus = isCircuitOpen
          ? 'CIRCUIT_OPEN'
          : isTimeout
            ? 'TIMEOUT'
            : 'FAILED';
        releaseReason = auditStatus;
        await releaseIfHeld(releaseReason);
        await writeAuditSafe(connector, input, {
          status: auditStatus,
          cacheHit: false,
          meterKey,
          chargedPoints: 0,
          estimatedCostMicros: 0,
          durationMs,
          errorCode: code,
          responsePreview: err instanceof Error ? err.message.slice(0, 400) : null,
        });
        return {
          ok: false,
          degraded: true,
          reason: isCircuitOpen
            ? 'CIRCUIT_OPEN'
            : isTimeout
              ? 'TIMEOUT'
              : code === 'CONNECTOR_NOT_FOUND'
                ? 'NOT_CONFIGURED'
                : 'UPSTREAM_ERROR',
          message: isCircuitOpen
            ? '上游通道熔断中，已自动降级（0 扣分）'
            : isTimeout
              ? '上游服务响应超时，已自动降级（0 扣分）'
              : '上游服务暂不可用，已自动降级（0 扣分）',
        };
      } finally {
        await releaseIfHeld(releaseReason);
      }
    },
  };
}
