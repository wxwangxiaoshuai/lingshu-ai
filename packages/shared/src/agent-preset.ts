import { z } from 'zod';
import { AgentSystemPackBindingSchema } from './system-capability-pack.js';
import type {
  AgentConnectorPolicy,
  AgentKbPolicy,
  AgentRoleCategory,
} from './agent-capability-catalog.js';
import type { HitlLevel } from './hitl-handoff.js';
import type { AgentInteractionMode, AgentWorkspaceEntry } from './agent-team.js';
export * from './agent-team.js';
import type {
  AgentOutputComplianceMode,
  AgentPresetStatus,
  AgentPresetVersionStatus,
  AgentThinkingMode,
  HarnessRunPolicyInput,
  SessionQueuePolicy,
} from './agent.js';

/**
 * 数字员工 Preset 配置、11 项 Harness 策略强校验与 8 类内置工具字典（SSOT）
 */

/** 11 项 Harness 运行策略严格校验 Schema（写接口专用，拒绝未知键与越界值） */
export const HarnessRunPolicyInputSchema = z
  .object({
    maxSteps: z.number().int('最大步数须为整数').min(1, '最大步数不能小于 1').max(30, '最大步数不能超过 30').optional(),
    maxRunCredits: z
      .number()
      .int('单轮积分预算须为整数')
      .min(1, '单轮积分预算不能小于 1')
      .max(5_000, '单轮积分预算不能超过 5000')
      .optional(),
    maxRunDurationMs: z
      .number()
      .int('最长运行时间须为整数')
      .min(10_000, '最长运行时间不能小于 10 秒')
      .max(600_000, '最长运行时间不能超过 600 秒')
      .optional(),
    consecutiveToolFailureLimit: z
      .number()
      .int('连续失败熔断阈值须为整数')
      .min(1, '连续失败熔断阈值不能小于 1')
      .max(5, '连续失败熔断阈值不能超过 5')
      .optional(),
    repeatToolCallThreshold: z
      .number()
      .int('死循环判定阈值须为整数')
      .min(2, '死循环判定阈值不能小于 2')
      .max(5, '死循环判定阈值不能超过 5')
      .optional(),
    memoryEnabled: z.boolean().optional(),
    keepRecentMessages: z
      .number()
      .int('上下文保留条数须为整数')
      .min(2, '上下文保留条数不能小于 2')
      .max(30, '上下文保留条数不能超过 30')
      .optional(),
    outputComplianceMode: z.enum(['OFF', 'POST_AUDIT_ANNOTATE', 'BUFFER_BEFORE_SEND']).optional(),
    thinkingMode: z.enum(['AUTO', 'DEEP']).optional(),
    sessionQueuePolicy: z.enum(['QUEUE_COALESCE', 'DEBOUNCE_COALESCE', 'REJECT']).optional(),
    debounceMs: z
      .number()
      .int('防抖合并窗口须为整数')
      .min(0, '防抖合并窗口不能小于 0')
      .max(10_000, '防抖合并窗口不能超过 10000 毫秒')
      .optional(),
    systemPackBindings: z
      .array(AgentSystemPackBindingSchema)
      .max(18, '单岗位原生能力包数量不能超过 18 个')
      .refine(
        (list) => new Set(list.map((b) => b.packCode)).size === list.length,
        'systemPackBindings 中不允许出现重复的 packCode',
      )
      .optional(),
  })
  .strict();

/** 全量 8 类内置与协同工具码 */
export const AGENT_BUILTIN_TOOLS = [
  'kb_search',
  'read_attachment',
  'skill_load',
  'compliance_check',
  'compliance_rewrite',
  'connector_load',
  'delegate_to_agent',
  'handoff_to_agent',
] as const;

export type AgentBuiltinToolCode = (typeof AGENT_BUILTIN_TOOLS)[number];
export const AgentBuiltinToolCodeSchema = z.enum(AGENT_BUILTIN_TOOLS);

export type AgentBuiltinToolCategory = 'CORE' | 'CONNECTOR' | 'COLLABORATION';

export interface AgentBuiltinToolSpec {
  readonly code: AgentBuiltinToolCode;
  readonly label: string;
  readonly category: AgentBuiltinToolCategory;
  readonly description: string;
}

/** 8 类内置与协同工具中文元数据目录（前后端共享） */
export const AGENT_BUILTIN_TOOL_CATALOG: readonly AgentBuiltinToolSpec[] = [
  {
    code: 'kb_search',
    label: '知识库检索',
    category: 'CORE',
    description: '检索租户与平台挂载的企业知识库文档片段',
  },
  {
    code: 'read_attachment',
    label: '附件解析',
    category: 'CORE',
    description: '读取并解析用户上传的文档、图片或音视频附件',
  },
  {
    code: 'skill_load',
    label: '技能按需加载',
    category: 'CORE',
    description: '在执行过程中按需加载已绑定的专业 SOP 技能指令',
  },
  {
    code: 'compliance_check',
    label: '合规检测',
    category: 'CORE',
    description: '对照广告法与平台违禁词库检测文案合规风险',
  },
  {
    code: 'compliance_rewrite',
    label: '合规改写',
    category: 'CORE',
    description: '对命中违禁词的文案给出合规替代建议并辅助改写',
  },
  {
    code: 'connector_load',
    label: '外部连接器加载',
    category: 'CONNECTOR',
    description: '按需发现并调用外部 MCP / 平台连接器工具（受员工连接器权限策略约束）',
  },
  {
    code: 'delegate_to_agent',
    label: '协同委派',
    category: 'COLLABORATION',
    description: '向其他数字员工派发同步子任务并汇总结果（支持目标白名单）',
  },
  {
    code: 'handoff_to_agent',
    label: '业务移交',
    category: 'COLLABORATION',
    description: '将当前线索或会话结构化移交给专职数字员工跟进（支持目标白名单）',
  },
];

export const AGENT_BUILTIN_TOOL_MAP: Readonly<Record<AgentBuiltinToolCode, AgentBuiltinToolSpec>> =
  Object.fromEntries(AGENT_BUILTIN_TOOL_CATALOG.map((item) => [item.code, item])) as Record<
    AgentBuiltinToolCode,
    AgentBuiltinToolSpec
  >;

/** 创建数字员工请求草稿 DTO */
export interface AgentPresetDraft {
  readonly agentCode: string;
  readonly name: string;
  readonly icon?: string | null;
  readonly category?: AgentRoleCategory;
  readonly description?: string;
  readonly systemPrompt: string;
  readonly modelProfileKey?: string;
  readonly allowedTools?: readonly AgentBuiltinToolCode[];
  readonly featuredSkillCodes?: readonly string[] | null;
  readonly connectorPolicy?: AgentConnectorPolicy;
  readonly kbPolicy?: AgentKbPolicy;
  readonly delegateTargetCodes?: readonly string[] | null;
  readonly handoffTargetCodes?: readonly string[] | null;
  readonly boundSkillCodes?: readonly string[] | null;
  readonly harnessPolicy?: HarnessRunPolicyInput;
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
  readonly interactionMode?: AgentInteractionMode;
  readonly delegationPrompt?: string | null;
  readonly workspaceEntry?: AgentWorkspaceEntry | null;
}

/** 数字员工关联套餐摘要 */
export interface AgentPresetPlanSummary {
  readonly planCode: string;
  readonly planName: string;
}

/** 管理端数字员工列表与详情主记录 DTO */
export interface AgentPresetListItem {
  readonly id?: string;
  readonly agentCode: string;
  readonly name: string;
  readonly description?: string;
  readonly icon: string | null;
  readonly category?: AgentRoleCategory;
  readonly isOfficial?: boolean;
  readonly isProtected?: boolean;
  readonly status?: AgentPresetStatus;
  readonly publishedVersion: number | null;
  readonly canaryVersion?: number | null;
  readonly canaryPercent?: number;
  readonly canaryTenantIds?: readonly string[];
  readonly maxAllocatedVersion?: number;
  readonly planSummaries?: readonly AgentPresetPlanSummary[];
  readonly interactionMode?: AgentInteractionMode;
  readonly delegationPrompt?: string | null;
  readonly workspaceEntry?: AgentWorkspaceEntry | null;
  readonly updatedAt?: string;
}

export type AgentPresetDto = AgentPresetListItem;

/** 管理端数字员工版本配置 DTO（SSOT 唯一落点） */
export interface AgentPresetVersionDto {
  readonly id: string;
  readonly presetId: string;
  readonly agentCode: string;
  readonly version: number;
  readonly status: AgentPresetVersionStatus;
  readonly systemPrompt: string;
  readonly modelProfileKey: string;
  readonly allowedTools: readonly string[];
  readonly featuredSkillCodes: readonly string[] | null;
  readonly connectorPolicy: AgentConnectorPolicy;
  readonly kbPolicy: AgentKbPolicy;
  readonly delegateTargetCodes: readonly string[] | null;
  readonly handoffTargetCodes: readonly string[] | null;
  readonly boundSkillCodes: readonly string[] | null;
  readonly harnessPolicy?: HarnessRunPolicyInput;
  readonly hitlActionOverrides: Readonly<Record<string, HitlLevel>>;
  readonly changeNote: string;
  readonly lastTestedAt: string | null;
  readonly configRevision: number;
  readonly publishedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt?: string;
}

/** 管理端数字员工对话类模型路由摘要 DTO */
export interface ChatRoutingProfileSummaryDto {
  readonly profileKey: string;
  readonly displayName: string;
  readonly description: string;
  readonly status: 'ACTIVE' | 'DISABLED';
  readonly capabilitiesSummary: string;
  /** 是否已绑定至少一个可用模型（未绑定时表单温和提示、发布强警告） */
  readonly hasBoundModels?: boolean;
}

/** 平台试跑单轮运行指标摘要 DTO（供前端回复底部展示中文结束状态、步数、档位与耗时） */
export interface AdminTestRunMetricDto {
  readonly runId: string;
  readonly turnId: string;
  readonly status: string;
  readonly turnEndReason: string | null;
  readonly thinkingMode: AgentThinkingMode;
  readonly stepCount: number;
  readonly maxSteps: number;
  readonly totalDurationMs: number | null;
  readonly toolCallCount: number;
  readonly createdAt: string;
  readonly finishedAt: string | null;
}

/** 平台试跑会话固化配置快照 DTO */
export interface PresetTestSnapshotDto {
  readonly agentCode: string;
  readonly version: number;
  readonly configRevision: number;
  readonly modelProfileKey: string;
  readonly modelProfileDisplayName: string;
  readonly allowedTools: readonly string[];
  readonly featuredSkillCodes: readonly string[] | null;
  readonly connectorPolicy: AgentConnectorPolicy;
  readonly kbPolicy: AgentKbPolicy;
  readonly delegateTargetCodes: readonly string[] | null;
  readonly handoffTargetCodes: readonly string[] | null;
  readonly boundSkillCodes: readonly string[] | null;
  readonly harnessPolicy: {
    readonly maxSteps: number;
    readonly maxRunCredits: number;
    readonly maxRunDurationMs: number;
    readonly consecutiveToolFailureLimit: number;
    readonly repeatToolCallThreshold: number;
    readonly memoryEnabled: boolean;
    readonly keepRecentMessages: number;
    readonly outputComplianceMode: AgentOutputComplianceMode;
    readonly thinkingMode: AgentThinkingMode;
    readonly sessionQueuePolicy: SessionQueuePolicy;
    readonly debounceMs: number;
  };
  readonly hitlOverrideCount: number;
}

/** 平台试跑会话列表项 DTO */
export interface AdminTestSessionDto {
  readonly id: string;
  readonly agentCode: string;
  readonly presetVersion: number;
  readonly presetConfigRevision: number | null;
  readonly title: string;
  readonly isStale: boolean;
  readonly presetSnapshot: PresetTestSnapshotDto | null;
  readonly lastActiveAt: string;
  readonly createdAt: string;
}
