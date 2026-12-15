import { z } from 'zod';
import type { OfficialAiAgentCode } from './hitl-handoff.js';

/**
 * 商家端数字员工交互模式、团队名录 DTO 与默认引导语（SSOT）
 */

/** 商家端数字员工交互模式（总管家主入口 / 由总管家调度 / 岗位专属空间） */
export const AGENT_INTERACTION_MODES = [
  'orchestrator_hub',
  'orchestrator_delegated',
  'dedicated_workspace',
] as const;
export const AgentInteractionModeSchema = z.enum(AGENT_INTERACTION_MODES);
export type AgentInteractionMode = z.infer<typeof AgentInteractionModeSchema>;

/** 商家端数字员工套餐编制准入三态（已包含 / 按次雇佣 / 未包含） */
export const MERCHANT_AGENT_ACCESS_DECISIONS = [
  'INCLUDED',
  'TEMP_HIRE_ALLOWED',
  'DENIED',
] as const;
export const MerchantAgentAccessDecisionSchema = z.enum(MERCHANT_AGENT_ACCESS_DECISIONS);
export type MerchantAgentAccessDecision = z.infer<typeof MerchantAgentAccessDecisionSchema>;

/** 岗位专属空间入口元数据（仅 dedicated_workspace 模式使用，阻断外链与协议注入） */
export const AgentWorkspaceEntrySchema = z.object({
  routePath: z
    .string()
    .trim()
    .min(1, '专属空间路由不能为空')
    .max(200, '专属空间路由不能超过 200 字符')
    .refine((p) => p.startsWith('/') && !p.startsWith('//'), '专属空间路由必须为站内相对路径'),
  actionLabel: z
    .string()
    .trim()
    .min(1, '入口按钮文案不能为空')
    .max(32, '入口按钮文案不能超过 32 字符'),
});
export type AgentWorkspaceEntry = z.infer<typeof AgentWorkspaceEntrySchema>;

/** 商家端数字员工团队名录项 DTO（GET /api/v1/merchant/agent/presets 唯一契约） */
export interface MerchantAgentTeamItemDto {
  readonly agentCode: string;
  readonly name: string;
  readonly icon?: string | null;
  readonly description: string;
  readonly category: string;
  readonly accessDecision: MerchantAgentAccessDecision;
  readonly interactionMode: AgentInteractionMode;
  readonly delegationPrompt: string | null;
  readonly workspaceEntry: AgentWorkspaceEntry | null;
}

/** 10 位官方专项员工默认引导语（供 Seed 与服务端兜底复用，与 PRD COPY-06 对齐） */
export const OFFICIAL_AGENT_DELEGATION_PROMPTS: Readonly<
  Partial<Record<OfficialAiAgentCode, string>>
> = {
  acquisition: '帮我安排获客官，准备一条本周的门店获客内容：',
  geo: '帮我安排 GEO 专员，检查一下门店在全域搜索里的曝光情况：',
  wecom_basic: '帮我安排企微基础客服，调整一下私域客户的接待与跟进策略：',
  radar: '帮我安排评论截流雷达，梳理一下近期高意向评论和回复建议：',
  voice_outbound: '帮我安排 AI 外呼专员，规划一批高意向客户的回访外呼：',
  legal: '帮我安排 AI 法务官，检查一下这份内容或合同的合规风险：',
  live_host: '帮我安排数字人直播场控，准备下一场直播的脚本和互动安排：',
  multi_store_brain: '帮我安排多店经营大脑，对比一下各门店本周的经营与线索情况：',
  private_skill: '帮我安排销冠私有技能，帮我把一段成交对话沉淀成可复用话术：',
  growth_trial: '帮我安排体验数字员工，带我走通一条从线索到回访的示例：',
};

/** 构造专项员工默认引导语：优先取官方种子语，自定义员工按名称自动生成 */
export function buildDefaultDelegationPrompt(agentCode: string, agentName: string): string {
  const official = OFFICIAL_AGENT_DELEGATION_PROMPTS[agentCode as OfficialAiAgentCode];
  if (official) return official;
  return `帮我安排${agentName}处理这项任务：`;
}
