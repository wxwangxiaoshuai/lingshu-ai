import {
  AppError,
  type A2UIV1Message,
  type AgentRunId,
  type AgentSessionVisibility,
  type AgentSpawnSource,
  type AgentTurnEndReason,
  type FileId,
  type HandoffId,
  type HandoffPacket,
  type HarnessRunPolicyInput,
  type HitlLevel,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
} from '@lingshu/shared';
import type { HitlCheckpointRef } from '../core/hitl-types.js';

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
    /** 调用方自定义幂等键，缺失时按 headless:{runId} 兜底 */
    readonly idempotencyKey?: string;
    /** 首轮预置种子事件（如交接上下文/系统提示），追加于 turn/start 之前 */
    readonly seedEvents?: readonly {
      readonly type: 'plugin:lingshu/handoff-seed' | 'session/end-seed';
      readonly data: Record<string, unknown>;
      readonly ignorable?: true;
    }[];
    /** 是否向 Redis Stream 推送实时帧（默认 false） */
    readonly publishToStream?: boolean;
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

/** HITL 工具前审批决策判别联合（H-02） */
export type HitlBeforeToolDecision =
  | { readonly decision: 'ALLOW' }
  | { readonly decision: 'DENY'; readonly reason?: string }
  | {
      readonly decision: 'SUSPEND_HITL';
      readonly approvalId: string;
      readonly a2uiCard?: A2UIV1Message;
      readonly summary?: string;
    };

/** HITL 人工审批门禁入参 */
export interface HitlEvaluateInput {
  readonly ctx: TenantContext;
  readonly sessionId: SessionId;
  readonly runId: AgentRunId;
  readonly agentCode: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
  /** 当前 Preset 动作级 HITL 覆写与挂起检查点引用 */
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
  readonly checkpointRef?: HitlCheckpointRef;
}

/** 预留给 W2-5b（971）HITL 人工审批门禁挂点 */
export interface HitlGatePort {
  evaluateBeforeTool(input: HitlEvaluateInput): Promise<HitlBeforeToolDecision>;
}

/** 数字员工人设解析结果（DR-11：统一 number 版本号，补齐绑定 Skill 与动作级 HITL 覆写） */
export interface ResolvedAgentPreset {
  readonly agentCode: string;
  readonly presetVersion: number;
  readonly prompt: string;
  readonly allowedTools: readonly string[];
  readonly boundSkillCodes?: readonly string[];
  readonly harnessPolicy?: HarnessRunPolicyInput;
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
  readonly modelProfileKey?: string;
}

/** 数字员工人设解析挂点 */
export interface PresetResolverPort {
  resolve(
    ctx: TenantContext,
    agentCode: string,
    opts?: { readonly pinnedVersion?: number },
  ): Promise<ResolvedAgentPreset>;
  /** 可选白名单/存在性校验（供会话创建入口校验 agentCode 合法性） */
  exists?(ctx: TenantContext, agentCode: string): Promise<boolean>;
}

/** 三层 Skill 目录注入挂点 */
export interface SkillCatalogPort {
  buildCatalogSummary(
    ctx: TenantContext,
    agentCode: string,
    opts?: { readonly boundSkillCodes?: readonly string[] },
  ): Promise<string | undefined>;
}

/** 预留给 W2-5b（971）L3 长期记忆注入挂点 */
export interface MemorySlotPort {
  buildMemorySummary(ctx: TenantContext, agentCode: string): Promise<string | undefined>;
}

/** 租户与门店静态画像查询端口（H-10：注入层 3 缓存稳定前缀） */
export interface TenantProfileSnapshot {
  readonly tenantId: TenantId;
  readonly tenantName?: string;
  readonly industry?: string;
  readonly storeId?: StoreId;
  readonly storeName?: string;
}

export interface TenantProfilePort {
  getProfile(tenantId: TenantId, storeId?: StoreId): Promise<TenantProfileSnapshot>;
}

/** 预留给后续 MCP 工具动态接入的抽象端口 */
export interface McpToolProvider {
  listTools(
    ctx: TenantContext,
  ): Promise<readonly { readonly name: string; readonly description: string; readonly inputSchema: unknown }[]>;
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
  '回答应专业、清晰、可执行；需要引用企业知识、读取长文档附件或核验合规风险时优先调用可用工具。',
].join('\n');

export const DEFAULT_ORCHESTRATOR_PROMPT = [
  '当前角色：灵枢总管家（orchestrator）。',
  '职责：理解商家经营诉求，调度知识库检索、附件阅读与合规校验工具，给出结构化、可直接落地的经营建议与文案方案。',
].join('\n');

export function createNoopHitlGatePort(): HitlGatePort {
  return {
    async evaluateBeforeTool() {
      return { decision: 'ALLOW' };
    },
  };
}

export function createDefaultPresetResolverPort(): PresetResolverPort {
  return {
    async resolve(_ctx, agentCode) {
      return {
        agentCode: agentCode || 'orchestrator',
        presetVersion: 1,
        prompt: DEFAULT_ORCHESTRATOR_PROMPT,
        allowedTools: ['kb_search', 'compliance_check', 'compliance_rewrite', 'read_attachment', 'skill_load'],
        modelProfileKey: 'chat.default',
      };
    },
    async exists(_ctx, agentCode) {
      return agentCode === 'orchestrator';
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

export function createFallbackTenantProfilePort(): TenantProfilePort {
  return {
    async getProfile(tenantId, storeId) {
      return { tenantId, ...(storeId ? { storeId } : {}) };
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
