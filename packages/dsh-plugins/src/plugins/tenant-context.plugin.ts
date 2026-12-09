import { Context } from '@deepseek-ai/cordis';
import { createScope, type ScopeKey } from '@deepseek-ai/dsh-scope';
import type { AgentRunId, ResolvedHarnessRunPolicy, TenantContext } from '@lingshu/shared';

export interface RunTenantScopeBinding {
  readonly scopeKey: ScopeKey;
  readonly scopedCtx: ReturnType<typeof createScope>;
  readonly tenantContext: TenantContext;
  readonly runId: AgentRunId;
  readonly policy: ResolvedHarnessRunPolicy;
  readonly abortController: AbortController;
  dispose(): void;
}

const activeRunScopes = new WeakMap<ScopeKey, {
  readonly tenantContext: TenantContext;
  readonly runId: AgentRunId;
  readonly policy: ResolvedHarnessRunPolicy;
  readonly abortController: AbortController;
}>();

/**
 * tenant-context 原生 Cordis 插件：
 * 为每次 Run 从 Root Cordis Context 经 @deepseek-ai/dsh-scope 派生不可变独立 ScopeKey，
 * 彻底隔离多租户并发执行态，Run 结束时立即 dispose 回收零残留。
 */
export function createRunTenantScope(
  rootCtx: Context,
  input: {
    readonly tenantContext: TenantContext;
    readonly runId: AgentRunId;
    readonly policy: ResolvedHarnessRunPolicy;
    readonly parentSignal?: AbortSignal;
  },
): RunTenantScopeBinding {
  const scopeKey: ScopeKey = Object.freeze({ runId: input.runId, tenantId: input.tenantContext.tenantId });
  const scopedCtx = createScope(rootCtx, scopeKey);
  const abortController = new AbortController();

  const onParentAbort = () => {
    abortController.abort(input.parentSignal?.reason ?? 'PARENT_ABORTED');
  };
  if (input.parentSignal) {
    if (input.parentSignal.aborted) {
      onParentAbort();
    } else {
      input.parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  activeRunScopes.set(scopeKey, {
    tenantContext: input.tenantContext,
    runId: input.runId,
    policy: input.policy,
    abortController,
  });

  return {
    scopeKey,
    scopedCtx,
    tenantContext: input.tenantContext,
    runId: input.runId,
    policy: input.policy,
    abortController,
    dispose() {
      if (input.parentSignal) {
        input.parentSignal.removeEventListener('abort', onParentAbort);
      }
      activeRunScopes.delete(scopeKey);
    },
  };
}

/** 按 ScopeKey 读取当前 Run 绑定的多租户上下文 */
export function resolveRunTenantScope(scopeKey: ScopeKey) {
  return activeRunScopes.get(scopeKey);
}
