import type { AgentTurnEndReason } from '@lingshu/shared';
import type {
  BeforeToolDecision,
  CoreChatMessage,
  CoreToolDefinition,
  ExecuteAgentRunInput,
  ExecuteAgentRunResult,
  LingshuSessionEvent,
  PendingToolCall,
  RunScope,
  StreamSinkPort,
  ToolExecutionOutcome,
  ToolSpec,
} from './types.js';

/** 插件可读写的可变上下文（单 Run 隔离） */
export interface RunPluginContext {
  readonly scope: RunScope;
  readonly input: ExecuteAgentRunInput;
  readonly agentCode: string;
  readonly sink: StreamSinkPort;
  readonly events: LingshuSessionEvent[];
  readonly loadedEventCount: number;
  systemPromptExtras: string[];
  /** 本轮动态瞬时尾注（写入 Layer 5，绝不混入 Layer 1-3，保护 Prompt Cache） */
  dynamicTailHints: string[];
  modelProfileKey: string;
  /** 归一化后的本轮深度思考生效开关（结合 thinkingPolicy 与用户 thinkingMode，避免 always_on 丢弃思考流） */
  effectiveEnableThinking: boolean;
  availableTools: CoreToolDefinition[];
  /** 本轮租户/用户隔离的动态挂载工具表（P0-1：严禁写入单例 toolMap） */
  readonly runToolSession: Map<string, ToolSpec>;
  loopMessages: CoreChatMessage[];
  stablePrefixHash: string;
  /** 附加键值对供插件间传递临时状态 */
  readonly state: Map<string, unknown>;
}

/**
 * 标准 AgentHarnessPlugin 生命周期钩子接口：
 * 内置 Watchdog、检查点、异步标题以及 971 Kill Switch / HITL / Preset / Memory 均可零侵入接入。
 */
export interface AgentHarnessPlugin {
  readonly name: string;
  beforeRun?(ctx: RunPluginContext): Promise<void>;
  assembleContext?(ctx: RunPluginContext): Promise<void>;
  beforeStep?(ctx: RunPluginContext, step: number): Promise<AgentTurnEndReason | void>;
  beforeTool?(ctx: RunPluginContext, call: PendingToolCall): Promise<BeforeToolDecision | void>;
  afterTool?(ctx: RunPluginContext, call: PendingToolCall, outcome: ToolExecutionOutcome): Promise<void>;
  afterStep?(ctx: RunPluginContext, step: number): Promise<void>;
  afterRun?(ctx: RunPluginContext, result: ExecuteAgentRunResult): Promise<void>;
}

/** 有序生命周期插件管线执行器 */
export class AgentPluginPipeline {
  constructor(private readonly plugins: readonly AgentHarnessPlugin[]) {}

  async runBeforeRun(ctx: RunPluginContext): Promise<void> {
    for (const p of this.plugins) {
      if (p.beforeRun) await p.beforeRun(ctx);
    }
  }

  async runAssembleContext(ctx: RunPluginContext): Promise<void> {
    for (const p of this.plugins) {
      if (p.assembleContext) await p.assembleContext(ctx);
    }
  }

  async runBeforeStep(ctx: RunPluginContext, step: number): Promise<AgentTurnEndReason | null> {
    for (const p of this.plugins) {
      if (p.beforeStep) {
        const stop = await p.beforeStep(ctx, step);
        if (stop) return stop;
      }
    }
    return null;
  }

  async runBeforeTool(ctx: RunPluginContext, call: PendingToolCall): Promise<BeforeToolDecision | null> {
    for (const p of this.plugins) {
      if (p.beforeTool) {
        const decision = await p.beforeTool(ctx, call);
        if (decision && decision.decision !== 'ALLOW') {
          return decision;
        }
      }
    }
    return null;
  }

  async runAfterTool(
    ctx: RunPluginContext,
    call: PendingToolCall,
    outcome: ToolExecutionOutcome,
  ): Promise<void> {
    for (const p of this.plugins) {
      if (p.afterTool) await p.afterTool(ctx, call, outcome);
    }
  }

  async runAfterStep(ctx: RunPluginContext, step: number): Promise<void> {
    for (const p of this.plugins) {
      if (p.afterStep) await p.afterStep(ctx, step);
    }
  }

  async runAfterRun(ctx: RunPluginContext, result: ExecuteAgentRunResult): Promise<void> {
    for (const p of this.plugins) {
      if (p.afterRun) await p.afterRun(ctx, result);
    }
  }
}
