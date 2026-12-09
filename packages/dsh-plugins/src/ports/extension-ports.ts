import {
  AppError,
  type AgentRunId,
  type AgentSessionVisibility,
  type AgentSpawnSource,
  type AgentTurnEndReason,
  type FileId,
  type HandoffId,
  type HandoffPacket,
  type HarnessRunPolicyInput,
  type SessionId,
  type TenantContext,
  type TraceId,
} from '@lingshu/shared';

/** 无头后台唤醒端口（供 W2-6 Handoff、未来企微私域通道、job-worker 复用） */
export interface AgentSessionLauncherPort {
  launchHeadless(input: {
    readonly ctx: TenantContext;
    readonly sessionId?: SessionId;
    readonly agentCode?: string;
    readonly userMessage: string;
    readonly fileIds?: readonly FileId[];
    readonly visibilityScope?: AgentSessionVisibility;
    readonly spawnSource: AgentSpawnSource;
    readonly lineage?: {
      readonly parentSessionId?: SessionId;
      readonly rootSessionId?: SessionId;
      readonly rootTraceId?: TraceId;
      readonly handoffId?: HandoffId;
      readonly leadId?: string;
      readonly inheritedEventCount?: number;
    };
    readonly handoffPacket?: HandoffPacket;
    readonly policy?: HarnessRunPolicyInput;
  }): Promise<{
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
    readonly turnEndReason: AgentTurnEndReason;
    readonly finalText: string;
    readonly consumedCredits: number;
  }>;
}

/** 预留给 W2-5b（971）HITL 人工审批门禁挂点 */
export interface HitlGatePort {
  evaluateBeforeTool(ctx: TenantContext, toolName: string, args: unknown): Promise<'ALLOW' | 'SUSPEND_HITL' | 'DENY'>;
}

/** 预留给 W2-5b（971）数字员工人设解析挂点 */
export interface PresetResolverPort {
  resolve(ctx: TenantContext, agentCode: string): Promise<{
    readonly agentCode: string;
    readonly prompt: string;
    readonly allowedTools: readonly string[];
  }>;
}

/** 预留给 W2-5b（971）三层 Skill 目录注入挂点 */
export interface SkillCatalogPort {
  buildCatalogSummary(ctx: TenantContext, agentCode: string): Promise<string | undefined>;
}

/** 预留给 W2-5b（971）L3 长期记忆注入挂点 */
export interface MemorySlotPort {
  buildMemorySummary(ctx: TenantContext, agentCode: string): Promise<string | undefined>;
}

/** 预留给后续 MCP 工具动态接入的抽象端口 */
export interface McpToolProvider {
  listTools(ctx: TenantContext): Promise<readonly { readonly name: string; readonly description: string; readonly inputSchema: unknown }[]>;
  invokeTool(ctx: TenantContext, name: string, args: unknown, signal: AbortSignal): Promise<unknown>;
}

/** 预留给后续轻量代码沙箱执行器的抽象端口（W2-5a 仅契约零容器） */
export interface SandboxExecutorPort {
  execute(
    ctx: TenantContext,
    req: { readonly language: string; readonly code: string; readonly timeoutMs: number },
    signal: AbortSignal,
  ): Promise<unknown>;
}

/** 预留给 W2-6 跨 Agent 线索交接总线挂点 */
export interface HandoffBusPort {
  dispatchHandoff(ctx: TenantContext, packet: HandoffPacket): Promise<{ readonly handoffId: HandoffId }>;
}

/** 预留给 W2-6 子智能体派发挂点 */
export interface SubagentPort {
  spawnSubagent(
    ctx: TenantContext,
    input: { readonly parentSessionId: SessionId; readonly agentCode: string; readonly prompt: string },
  ): Promise<{ readonly childSessionId: SessionId }>;
}

export const DEFAULT_PLATFORM_BASELINE_PROMPT = [
  '你是灵枢 AI 企业级智能经营助手，服务于中国中小企业商家。',
  '必须遵守广告法与平台合规红线，严禁输出违禁极限词、虚假承诺或泄露租户隐私信息。',
  '回答应专业、清晰、可执行；需要引用企业知识或核验合规风险时优先调用可用工具。',
].join('\n');

export const DEFAULT_ORCHESTRATOR_PROMPT = [
  '当前角色：灵枢总管家（orchestrator）。',
  '职责：理解商家经营诉求，调度知识库检索与合规校验工具，给出结构化、可直接落地的经营建议与文案方案。',
].join('\n');

export function createNoopHitlGatePort(): HitlGatePort {
  return {
    async evaluateBeforeTool() {
      return 'ALLOW';
    },
  };
}

export function createDefaultPresetResolverPort(): PresetResolverPort {
  return {
    async resolve(_ctx, agentCode) {
      return {
        agentCode: agentCode || 'orchestrator',
        prompt: DEFAULT_ORCHESTRATOR_PROMPT,
        allowedTools: ['kb_search', 'compliance_check', 'compliance_rewrite'],
      };
    },
  };
}

export function createNoopSkillCatalogPort(): SkillCatalogPort {
  return {
    async buildCatalogSummary() {
      return undefined;
    },
  };
}

export function createNoopMemorySlotPort(): MemorySlotPort {
  return {
    async buildMemorySummary() {
      return undefined;
    },
  };
}

export function createNoopMcpToolProvider(): McpToolProvider {
  return {
    async listTools() {
      return [];
    },
    async invokeTool(_ctx, name) {
      throw AppError.of({
        code: 'VALIDATION_FAILED',
        httpStatus: 422,
        message: `MCP 工具 ${name} 尚未配置提供方`,
      });
    },
  };
}

export function createNoopSandboxExecutorPort(): SandboxExecutorPort {
  return {
    async execute() {
      throw AppError.of({
        code: 'VALIDATION_FAILED',
        httpStatus: 422,
        message: '代码沙箱执行器尚未启用',
      });
    },
  };
}
