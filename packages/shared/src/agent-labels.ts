import type {
  AgentSessionVisibility,
  AgentThinkingMode,
  TenantAgentMemoryCategory,
  TenantAgentMemorySourceType,
} from './agent.js';
import type { HitlApprovalStatus, HitlLevel } from './hitl-handoff.js';

/**
 * 商家端 AI 工作台与审批中心中文标签与动作名称映射（SSOT）
 * 严禁在前端界面直接暴露后端英文枚举、工具名或 actionType。
 */

export const AGENT_VISIBILITY_LABELS: Readonly<Record<AgentSessionVisibility, string>> = {
  PRIVATE: '仅自己可见',
  STORE_SHARED: '本店共享',
  TENANT_SHARED: '全企共享',
};

export const AGENT_THINKING_MODE_LABELS: Readonly<Record<AgentThinkingMode, string>> = {
  AUTO: '标准响应',
  DEEP: '深度思考',
};

export const HITL_LEVEL_LABELS: Readonly<Record<HitlLevel, string>> = {
  L1_AUTO: 'L1 自动执行',
  L2_INLINE_CONFIRM: 'L2 需确认',
  L3_STRONG_APPROVAL: 'L3 强审批',
};

export const HITL_APPROVAL_STATUS_LABELS: Readonly<Record<HitlApprovalStatus, string>> = {
  PENDING: '待审批',
  APPROVED: '已批准',
  APPROVED_WITH_EDITS: '已微调批准',
  REJECTED: '已驳回',
  EXPIRED: '已过期',
  CANCELLED: '已取消',
};

export const AGENT_MEMORY_CATEGORY_LABELS: Readonly<Record<TenantAgentMemoryCategory, string>> = {
  TONE: '表达风格',
  TABOO: '禁忌红线',
  HABIT: '工作习惯',
  PROFILE: '门店画像',
  PROGRESSIVE_TRUST: '自动授权',
};

export const AGENT_MEMORY_SOURCE_LABELS: Readonly<Record<TenantAgentMemorySourceType, string>> = {
  MANUAL: '手动录入',
  HITL_EDIT: '改稿沉淀',
  PROGRESSIVE_TRUST: '渐进授权',
};

export const HITL_ACTION_TYPE_LABELS: Readonly<Record<string, string>> = {
  'content.publish': '对外发布内容',
  'content.schedule_publish': '定时发布内容',
  'lead.handoff': '线索交接跟进',
  'lead.outbound_reply': '对外回复客户消息',
  'agent.temp_hire': '临时雇佣数字员工',
  'connector.write': '外部连接器写入操作',
  'connector.authorize': '连接器账号授权',
  'campaign.launch': '启动营销活动',
};

/** 将审批动作编码转换为商家可读中文名称，未知项优雅兜底 */
export function formatHitlActionTypeLabel(actionType: string): string {
  const key = actionType.trim();
  return HITL_ACTION_TYPE_LABELS[key] ?? '高风险业务操作';
}

export const AGENT_TOOL_STEP_LABELS: Readonly<Record<string, string>> = {
  kb_search: '检索企业知识库',
  knowledge_search: '检索企业知识库',
  compliance_check: '执行广告法与平台合规检查',
  compliance_rewrite: '生成合规改写建议',
  content_publish: '准备对外发布内容',
  lead_handoff: '整理并交接销售线索',
  agent_handoff: '协同其他数字员工处理',
  web_search: '检索外部参考信息',
  store_overview: '读取门店经营概况',
};

/** 将底层工具名映射为商家可读中文步骤名，杜绝裸露英文 toolName */
export function formatAgentToolStepLabel(toolName: string): string {
  const key = toolName.trim();
  return AGENT_TOOL_STEP_LABELS[key] ?? '执行业务工具处理';
}
