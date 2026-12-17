import type { ProactiveProbeRunner } from '@lingshu/core-domains/agent-ops';
import type { JobHandler } from '@lingshu/redis';

/** PROACTIVE_MORNING_FLUSH（每 5 分钟）：夜间静默异常次日窗口二次核验与晨间合并 */
export function createProactiveMorningFlushHandler(
  probeRunner: ProactiveProbeRunner,
): JobHandler {
  return async () => probeRunner.runMorningFlushSweep(new Date());
}
