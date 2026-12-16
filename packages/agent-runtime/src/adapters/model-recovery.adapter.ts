import {
  modelInvocationLogRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { Logger, TenantContext, TenantId } from '@lingshu/shared';
import type {
  LlmRecoveryLookupResult,
  LlmRecoveryPort,
  RecoveredLlmResponsePayload,
} from '../core/durable-types.js';
import type { CoreToolCall } from '../core/types.js';

export interface ModelRecoveryAdapterDeps {
  readonly db: LingShuDb;
  readonly releaseHold?: (ctx: TenantContext, holdId: string, reason: string) => Promise<void>;
  readonly logger: Logger;
}

function parseRecoveredPayload(raw: Record<string, unknown> | null): RecoveredLlmResponsePayload | null {
  if (!raw) return null;
  const text = typeof raw['text'] === 'string' ? raw['text'] : '';
  const reasoningText = typeof raw['reasoningText'] === 'string' ? raw['reasoningText'] : undefined;
  const rawToolCalls = Array.isArray(raw['toolCalls']) ? (raw['toolCalls'] as CoreToolCall[]) : undefined;
  const object = raw['object'];
  return {
    text,
    ...(reasoningText ? { reasoningText } : {}),
    ...(rawToolCalls && rawToolCalls.length > 0 ? { toolCalls: rawToolCalls } : {}),
    ...(object !== undefined ? { object } : {}),
  };
}

/**
 * D7 / P0-1：基于 model_invocation_logs(idx_minv_tenant_idem) 的模型明文存证恢复适配器。
 * 崩溃恢复步骤 3 调用本适配器查询原 LLM_STEP 幂等键是否已完成；命中 SUCCEEDED 且含明文 payload 时 100% 零重复调模型。
 */
export function createModelRecoveryAdapter(deps: ModelRecoveryAdapterDeps): LlmRecoveryPort {
  return {
    async lookupByIdempotencyKey(
      tenantId: TenantId,
      idempotencyKey: string,
    ): Promise<LlmRecoveryLookupResult> {
      const row = await withTenantTransaction(deps.db, tenantId, (tx) =>
        modelInvocationLogRepository.findLatestByIdempotencyKey(tx, tenantId, idempotencyKey),
      );
      if (!row) {
        return { state: 'NOT_COMPLETED', unsettledHoldId: null, dispatched: false };
      }

      if (row.status === 'SUCCEEDED') {
        const parsed = parseRecoveredPayload(row.responsePayloadJson);
        if (parsed) {
          return {
            state: 'SUCCEEDED',
            responsePayload: parsed,
            holdId: row.holdId,
          };
        }
      }

      // 已产生调用日志即视为已派发；未完成且尚未生成 ledgerId 结算时回传 holdId 供恢复器转入待核
      const unsettledHoldId = row.holdId && !row.ledgerId ? row.holdId : null;
      return { state: 'NOT_COMPLETED', unsettledHoldId, dispatched: true };
    },

    async markStaleHoldUnknown(ctx: TenantContext, holdId: string, reason: string): Promise<void> {
      if (!deps.releaseHold) return;
      try {
        await deps.releaseHold(ctx, holdId, reason);
      } catch (err) {
        deps.logger.warn(
          { err, traceId: ctx.traceId, tenantId: ctx.tenantId, holdId, reason },
          '崩溃恢复释放旧 LLM Hold 失败（将由 985 超时清扫兜底）',
        );
      }
    },
  };
}
