import { describe, expect, it } from 'vitest';
import {
  AGENT_BUILTIN_TOOL_CATALOG,
  AGENT_BUILTIN_TOOLS,
  AGENT_HARNESS_CEILINGS,
  DEFAULT_HARNESS_RUN_POLICY,
  HarnessRunPolicyInputSchema,
  resolveHarnessRunPolicy,
} from './agent.js';

describe('HarnessRunPolicyInputSchema & resolveHarnessRunPolicy', () => {
  it('解析默认 11 项策略并包含 memoryEnabled 与 keepRecentMessages', () => {
    const resolved = resolveHarnessRunPolicy({});
    expect(resolved).toEqual(DEFAULT_HARNESS_RUN_POLICY);
    expect(resolved.memoryEnabled).toBe(true);
    expect(resolved.keepRecentMessages).toBe(AGENT_HARNESS_CEILINGS.keepRecentMessages.default);
  });

  it('合法的 11 项配置全部通过强校验', () => {
    const input = {
      maxSteps: 18,
      maxRunCredits: 1200,
      maxRunDurationMs: 120_000,
      consecutiveToolFailureLimit: 4,
      repeatToolCallThreshold: 4,
      memoryEnabled: false,
      keepRecentMessages: 12,
      outputComplianceMode: 'BUFFER_BEFORE_SEND' as const,
      thinkingMode: 'DEEP' as const,
      sessionQueuePolicy: 'DEBOUNCE_COALESCE' as const,
      debounceMs: 2500,
    };
    const parsed = HarnessRunPolicyInputSchema.safeParse(input);
    expect(parsed.success).toBe(true);
    expect(resolveHarnessRunPolicy(input)).toMatchObject(input);
  });

  it('拒绝未知键、越界值与非整数值', () => {
    expect(HarnessRunPolicyInputSchema.safeParse({ unknownKey: 1 }).success).toBe(false);
    expect(HarnessRunPolicyInputSchema.safeParse({ maxSteps: 31 }).success).toBe(false);
    expect(HarnessRunPolicyInputSchema.safeParse({ maxSteps: 0 }).success).toBe(false);
    expect(HarnessRunPolicyInputSchema.safeParse({ keepRecentMessages: 1 }).success).toBe(false);
    expect(HarnessRunPolicyInputSchema.safeParse({ keepRecentMessages: 31 }).success).toBe(false);
    expect(HarnessRunPolicyInputSchema.safeParse({ repeatToolCallThreshold: 1 }).success).toBe(false);
    expect(HarnessRunPolicyInputSchema.safeParse({ maxRunDurationMs: 9_999 }).success).toBe(false);
    expect(HarnessRunPolicyInputSchema.safeParse({ debounceMs: 10_001 }).success).toBe(false);
    expect(HarnessRunPolicyInputSchema.safeParse({ maxSteps: 2.5 }).success).toBe(false);
  });

  it('运行态钳制函数兜底越界输入', () => {
    const clamped = resolveHarnessRunPolicy({
      maxSteps: 999,
      keepRecentMessages: 1,
      memoryEnabled: false,
      debounceMs: -100,
    });
    expect(clamped.maxSteps).toBe(30);
    expect(clamped.keepRecentMessages).toBe(2);
    expect(clamped.memoryEnabled).toBe(false);
    expect(clamped.debounceMs).toBe(0);
  });

  it('内置与协同工具目录完整覆盖 8 类工具', () => {
    expect(AGENT_BUILTIN_TOOLS).toHaveLength(8);
    expect(AGENT_BUILTIN_TOOL_CATALOG.map((item) => item.code)).toEqual([...AGENT_BUILTIN_TOOLS]);
    expect(AGENT_BUILTIN_TOOLS).toContain('delegate_to_agent');
    expect(AGENT_BUILTIN_TOOLS).toContain('handoff_to_agent');
    expect(AGENT_BUILTIN_TOOLS).toContain('connector_load');
  });
});
