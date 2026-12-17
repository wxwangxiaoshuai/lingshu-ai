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
  CHAT_EXTRACTED: '通过对话更新',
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
  'sys_store_team.create_store': '新建门店',
  'sys_store_team.update_store': '修改门店信息',
  'sys_store_team.restore_store': '恢复已冻结门店',
  'sys_store_team.freeze_store': '冻结门店',
  'sys_store_team.create_invite': '生成团队邀请链接',
  'sys_store_team.create_member_direct': '直接创建团队成员',
  'sys_store_team.review_join_request': '审批加入申请',
  'sys_store_team.update_member': '修改成员信息',
  'sys_store_team.enable_member': '启用成员账号',
  'sys_store_team.disable_member': '停用成员账号',
  'sys_store_team.change_role': '变更成员角色',
  'sys_store_team.reset_password': '重置成员密码',
  'sys_agent_ops.update_kb_binding': '更新数字员工知识库绑定',
  'sys_agent_ops.upsert_private_skill': '配置租户私有技能',
  'sys_agent_ops.delete_skill': '删除租户私有技能',
  'sys_compliance.batch_add_blacklist': '批量新增企业禁用词',
  'sys_compliance.update_or_delete_blacklist': '调整企业禁用词',
  'sys_compliance.update_reach_policy': '修改触达时段策略',
  'sys_compliance.submit_whitelist': '提交企业白名单申请',
  'sys_memory.propose_business_profile': '更新经营画像',
  'sys_memory.propose_team_rule': '沉淀团队规范',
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
  sys_store_list: '查询门店与配额',
  sys_store_create: '准备新建门店',
  sys_store_update: '准备修改门店信息',
  sys_store_restore: '准备恢复门店',
  sys_store_freeze: '准备冻结门店',
  sys_team_list_members: '查询团队成员名单',
  sys_team_list_invites: '查询有效邀请链接',
  sys_team_list_join_requests: '查询待审加入申请',
  sys_team_create_invite: '准备生成邀请链接',
  sys_team_create_member_direct: '准备创建团队成员',
  sys_team_review_join_request: '准备审批加入申请',
  sys_team_update_member: '准备修改成员信息',
  sys_team_enable_member: '准备启用成员账号',
  sys_team_disable_member: '准备停用成员账号',
  sys_team_change_role: '准备变更成员角色',
  sys_team_reset_password: '准备重置成员密码',
  sys_agent_list_dossier: '查询数字员工档案',
  sys_agent_list_skills: '查询技能库列表',
  sys_connector_list: '查询外部连接器状态',
  sys_agent_update_kb_binding: '准备更新知识库绑定',
  sys_agent_upsert_private_skill: '准备配置私有技能',
  sys_connector_request_oauth: '发起连接器原位授权',
  sys_agent_delete_skill: '准备删除私有技能',
  sys_compliance_list_entries: '查询企业合规词库',
  sys_compliance_list_whitelistable: '查询可豁免词列表',
  sys_compliance_get_policy: '查询触达时段策略',
  sys_compliance_check_text: '执行文案合规检测',
  sys_compliance_batch_add_blacklist: '准备批量添加禁用词',
  sys_compliance_update_or_delete_blacklist: '准备维护禁用词',
  sys_compliance_update_reach_policy: '准备调整触达时段',
  sys_compliance_submit_whitelist: '准备提交白名单申请',
  sys_memory_get_effective: '读取当前经营画像与偏好',
  sys_memory_propose_business_profile: '提炼并更新经营画像',
  sys_memory_propose_team_rule: '沉淀团队规范',
  sys_memory_save_personal: '记住个人工作偏好',
  sys_memory_delete_personal: '清理个人工作偏好',
};

/** 将底层工具名映射为商家可读中文步骤名，杜绝裸露英文 toolName */
export function formatAgentToolStepLabel(toolName: string): string {
  const key = toolName.trim();
  return AGENT_TOOL_STEP_LABELS[key] ?? '执行业务工具处理';
}
