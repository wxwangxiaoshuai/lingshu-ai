import { createHash } from 'node:crypto';
import type { AgentAbortTiming, AgentTurnEndReason, ResolvedHarnessRunPolicy } from '@lingshu/shared';

export type RunExecutionPhase = 'BEFORE_FIRST_TOKEN' | 'DURING_STREAMING' | 'DURING_TOOL';

/** 规范化工具参数并计算确定性 SHA-256 哈希，用于重复死循环检测 */
export function hashCanonicalToolArgs(args: unknown): string {
  const stableStringify = (val: unknown): string => {
    if (val === null || typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) return `[${val.map(stableStringify).join(',')}]`;
    const entries = Object.entries(val as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  };
  return createHash('sha256').update(stableStringify(args), 'utf8').digest('hex').slice(0, 16);
}

/**
 * harness-guard 四重实时熔断与中断时机追踪器：
 * 1. 步数上限（maxSteps）
 * 2. 单 Run 积分预算（maxRunCredits）
 * 3. 连续重复工具调用死循环检测（repeatToolCallThreshold）
 * 4. 连续工具失败熔断（consecutiveToolFailureLimit）
 */
export class HarnessGuardTracker {
  private stepCount = 0;
  private consumedCredits = 0;
  private wastedCredits = 0;
  private consecutiveToolFailures = 0;
  private lastToolSignature: string | null = null;
  private repeatToolCount = 0;
  private phase: RunExecutionPhase = 'BEFORE_FIRST_TOKEN';

  constructor(private readonly policy: ResolvedHarnessRunPolicy) {}

  markFirstToken(): void {
    if (this.phase === 'BEFORE_FIRST_TOKEN') {
      this.phase = 'DURING_STREAMING';
    }
  }

  enterToolPhase(): void {
    this.phase = 'DURING_TOOL';
  }

  enterStreamingPhase(): void {
    this.phase = 'DURING_STREAMING';
  }

  currentAbortTiming(): AgentAbortTiming {
    return this.phase;
  }

  /** 每步 LLM 推理前调用，触线直接返回熔断原因 */
  checkBeforeStep(): AgentTurnEndReason | null {
    if (this.stepCount >= this.policy.maxSteps) return 'MAX_STEPS_EXCEEDED';
    if (this.consumedCredits >= this.policy.maxRunCredits) return 'BUDGET_EXCEEDED';
    this.stepCount += 1;
    return null;
  }

  /** 累加本步或 Compaction 实耗积分（中止/熔断/失败步骤计入 wastedCredits） */
  recordStepCredits(points: number, isWasted = false): void {
    const safePoints = Math.max(0, Math.trunc(points));
    this.consumedCredits += safePoints;
    if (isWasted) {
      this.wastedCredits += safePoints;
    }
  }

  /** 整轮非正常完成时将全部已耗积分按需记入无效消耗 */
  markRemainingAsWasted(): void {
    this.wastedCredits = this.consumedCredits;
  }

  /** 每次工具调用前检测重复死循环；达到阈值返回 LOOP_DETECTED */
  checkAndRecordToolCall(toolName: string, args: unknown): AgentTurnEndReason | null {
    const sig = `${toolName}:${hashCanonicalToolArgs(args)}`;
    if (sig === this.lastToolSignature) {
      this.repeatToolCount += 1;
    } else {
      this.lastToolSignature = sig;
      this.repeatToolCount = 1;
    }
    return this.repeatToolCount >= this.policy.repeatToolCallThreshold ? 'LOOP_DETECTED' : null;
  }

  /** 每次工具执行后更新连续失败熔断器 */
  recordToolOutcome(ok: boolean): AgentTurnEndReason | null {
    if (ok) {
      this.consecutiveToolFailures = 0;
      return null;
    }
    this.consecutiveToolFailures += 1;
    return this.consecutiveToolFailures >= this.policy.consecutiveToolFailureLimit
      ? 'TOOL_FAILURE_CIRCUIT_OPEN'
      : null;
  }

  summary() {
    const wastedCreditRatioBps =
      this.consumedCredits > 0
        ? Math.min(10_000, Math.round((this.wastedCredits * 10_000) / this.consumedCredits))
        : 0;
    return {
      stepCount: this.stepCount,
      consumedCredits: this.consumedCredits,
      wastedCredits: this.wastedCredits,
      wastedCreditRatioBps,
    };
  }
}
