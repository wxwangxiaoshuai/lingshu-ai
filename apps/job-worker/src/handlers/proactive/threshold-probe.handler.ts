import type { ProactiveProbeRunner } from '@lingshu/core-domains/agent-ops';
import type { JobHandler } from '@lingshu/redis';

/** PROACTIVE_THRESHOLD_PROBE（每 5 分钟）：0 积分确定性阈值探针巡检 */
export function createProactiveThresholdProbeHandler(
  probeRunner: ProactiveProbeRunner,
): JobHandler {
  return async () => probeRunner.runThresholdProbeSweep(new Date());
}
