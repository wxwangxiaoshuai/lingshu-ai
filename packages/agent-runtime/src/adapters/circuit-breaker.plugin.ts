import type { AgentCircuitBreaker } from '../coordination/circuit-breaker.js';
import type { AgentHarnessPlugin } from '../core/plugin.js';

/** 零侵入实时熔断插件：在 beforeRun 与 beforeStep 校验租户/Preset 熔断开关 */
export function createCircuitBreakerPlugin(circuitBreaker: AgentCircuitBreaker): AgentHarnessPlugin {
  return {
    name: 'lingshu-circuit-breaker',
    async beforeRun(ctx) {
      await circuitBreaker.assertNotCircuitOpen(ctx.scope.tenantContext.tenantId, ctx.agentCode);
    },
    async beforeStep(ctx) {
      await circuitBreaker.assertNotCircuitOpen(ctx.scope.tenantContext.tenantId, ctx.agentCode);
    },
  };
}
