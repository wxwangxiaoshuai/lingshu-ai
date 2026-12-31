import {
  GeoAnchorApprovalSchema,
  GeoBatchSyndicateApprovalSchema,
  GeoContentApprovalSchema,
  UpsertGeoAnchorPageBodySchema,
  ViralTaskIdSchema,
} from '@lingshu/shared';
import { z } from 'zod';
import {
  BUSINESS_PROFILE_KEYS,
  COMPLIANCE_CHAT_BATCH_MAX_WORDS,
  CreateLeadBodySchema,
  CreateProactiveRoutineInputSchema,
  CreateGroupJoinWayToolArgsSchema,
  CreateStandardScrmChannelEntryBodySchema,
  DraftGroupBroadcastToolArgsSchema,
  GenerateGroupBroadcastDraftToolArgsSchema,
  KbBizScopeCategorySchema,
  LeadIdSchema,
  MerchantSkillCategorySchema,
  ProactiveRoutineIdSchema,
  StoreIdSchema,
  UpdateLeadProgressBodySchema,
  UpdateProactiveRoutineInputSchema,
  WecomMomentsTaskIdSchema,
  WecomSessionIdSchema,
  WecomWakeupCampaignIdSchema,
} from '@lingshu/shared';
import type {
  AgentToolGovernanceRegistry,
  AgentToolGovernanceSpec,
} from './tool-governance-registry.js';

/**
 * 跨 apps/api 与 apps/agent-worker 共享的纯声明式系统能力包 HITL 工具入参 Schema（零 I/O）
 */

export const SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA = z.object({
  kbId: z.string().trim().min(1, '知识库 ID 不能为空'),
  chunkId: z.string().trim().min(1, '切片 ID 不能为空'),
  content: z.string().trim().min(1, '切片正文不能为空').max(8000, '切片正文不能超过 8000 字'),
  reason: z.string().trim().max(200).optional(),
});

export const SYS_KB_OVERRIDE_DOCUMENT_ARGS_SCHEMA = z.object({
  kbId: z.string().trim().min(1, '知识库 ID 不能为空'),
  docId: z.string().trim().min(1, '文档 ID 不能为空'),
  title: z.string().trim().min(1).max(200).optional(),
  storageFileId: z.string().trim().min(1).optional(),
  rawContent: z.string().trim().min(1).max(200_000).optional(),
});

export const SYS_KB_CREATE_KB_ARGS_SCHEMA = z.object({
  name: z.string().trim().min(1, '知识库名称不能为空').max(80),
  bizScope: KbBizScopeCategorySchema,
  description: z.string().trim().max(400).optional(),
  scope: z.enum(['TENANT_GLOBAL', 'STORE_SCOPED']).optional(),
  storeId: z.string().trim().min(1).optional(),
});

export const SYS_KB_UNMOUNT_PLATFORM_ARGS_SCHEMA = z.object({
  platformKbId: z.string().trim().min(1, '官方知识库 ID 不能为空'),
});

export const SYS_KB_DELETE_DOCUMENT_ARGS_SCHEMA = z.object({
  kbId: z.string().trim().min(1, '知识库 ID 不能为空'),
  docId: z.string().trim().min(1, '文档 ID 不能为空'),
});

/* ── sys_store_team 写工具入参 Schema（严禁明文密码字段） ─────────────────────────── */

export const SYS_STORE_CREATE_ARGS_SCHEMA = z.object({
  name: z.string().trim().min(1, '门店名称不能为空').max(64),
  city: z.string().trim().max(32).optional(),
  address: z.string().trim().max(200).optional(),
});

export const SYS_STORE_UPDATE_ARGS_SCHEMA = z.object({
  storeId: z.string().trim().min(1, '门店 ID 不能为空'),
  name: z.string().trim().min(1, '门店名称不能为空').max(64),
  city: z.string().trim().max(32).optional(),
  address: z.string().trim().max(200).optional(),
});

export const SYS_STORE_ID_ARGS_SCHEMA = z.object({
  storeId: z.string().trim().min(1, '门店 ID 不能为空'),
});

const TEAM_ASSIGNABLE_ROLE_SCHEMA = z
  .enum(['store_manager', 'store_operator'])
  .describe('成员角色：store_operator=运营/运营专员/运营决策/门店运营；store_manager=店长/门店负责人');

export const SYS_TEAM_CREATE_INVITE_ARGS_SCHEMA = z.object({
  storeId: z.string().trim().min(1, '门店 ID 不能为空').describe('目标门店 ID（多店「当前门店」以当前会话门店为准）'),
  role: TEAM_ASSIGNABLE_ROLE_SCHEMA,
  expiresInDays: z.number().int().min(1).max(30).optional().describe('邀请链接有效期天数，支持 1～30 天，不填默认 7 天'),
});

export const SYS_TEAM_CREATE_MEMBER_DIRECT_ARGS_SCHEMA = z.object({
  displayName: z.string().trim().min(1, '成员姓名不能为空').max(64),
  mobile: z.string().trim().regex(/^1[3-9]\d{9}$/, '请输入有效的 11 位中国大陆手机号'),
  role: TEAM_ASSIGNABLE_ROLE_SCHEMA,
  storeId: z.string().trim().min(1, '所属门店不能为空').describe('目标门店 ID'),
});

export const SYS_TEAM_REVIEW_JOIN_REQUEST_ARGS_SCHEMA = z.object({
  requestId: z.string().trim().min(1, '申请单 ID 不能为空'),
  decision: z.enum(['APPROVE', 'REJECT']),
  rejectReason: z.string().trim().max(200).optional(),
});

export const SYS_TEAM_UPDATE_MEMBER_ARGS_SCHEMA = z.object({
  userId: z.string().trim().min(1, '成员 ID 不能为空'),
  displayName: z.string().trim().min(1).max(64).optional(),
  storeId: z.string().trim().min(1).optional(),
});

export const SYS_TEAM_MEMBER_ID_ARGS_SCHEMA = z.object({
  userId: z.string().trim().min(1, '成员 ID 不能为空'),
});

export const SYS_TEAM_CHANGE_ROLE_ARGS_SCHEMA = z.object({
  userId: z.string().trim().min(1, '成员 ID 不能为空'),
  role: TEAM_ASSIGNABLE_ROLE_SCHEMA,
});

/* ── sys_agent_ops 写工具入参 Schema ───────────────────────────────────────────── */

export const SYS_AGENT_UPDATE_KB_BINDING_ARGS_SCHEMA = z.object({
  agentCode: z.string().trim().min(1, '数字员工标识不能为空'),
  boundKbIds: z.array(z.string().trim().min(1)).max(50),
});

export const SYS_AGENT_UPSERT_PRIVATE_SKILL_ARGS_SCHEMA = z.object({
  skillId: z.string().trim().min(1).optional(),
  skillCode: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_-]{1,63}$/, 'skillCode 必须为小写字母开头、仅含小写字母/数字/下划线/连字符的 2-64 位标识')
    .optional(),
  title: z.string().trim().min(1, '技能名称不能为空').max(100),
  summary: z.string().trim().min(1, '技能简介不能为空').max(300),
  content: z.string().trim().min(1, '技能正文不能为空').max(8000),
  category: MerchantSkillCategorySchema.optional(),
  enabled: z.boolean().optional(),
  assignedAgentCodes: z.array(z.string().trim().min(1)).max(20).optional(),
  pinnedAgentCodes: z.array(z.string().trim().min(1)).max(20).optional(),
});

export const SYS_AGENT_DELETE_SKILL_ARGS_SCHEMA = z.object({
  skillId: z.string().trim().min(1, '技能 ID 不能为空'),
});

/* ── sys_compliance 写工具入参 Schema ──────────────────────────────────────────── */

export const SYS_COMPLIANCE_BATCH_ADD_BLACKLIST_ARGS_SCHEMA = z.object({
  words: z
    .array(z.string().trim().min(1).max(64))
    .min(1, '请至少提供 1 个禁用词')
    .max(COMPLIANCE_CHAT_BATCH_MAX_WORDS, `单次最多批量添加 ${COMPLIANCE_CHAT_BATCH_MAX_WORDS} 个禁用词`),
  severity: z.enum(['BLOCK', 'WARN']).optional(),
  note: z.string().trim().max(200).optional(),
});

export const SYS_COMPLIANCE_UPDATE_OR_DELETE_BLACKLIST_ARGS_SCHEMA = z.object({
  entryId: z.string().trim().min(1, '词条 ID 不能为空'),
  operation: z.enum(['UPDATE', 'DELETE']),
  severity: z.enum(['BLOCK', 'WARN']).optional(),
  isActive: z.boolean().optional(),
  suggestedReplacement: z.string().trim().max(120).nullable().optional(),
});

export const SYS_COMPLIANCE_UPDATE_REACH_POLICY_ARGS_SCHEMA = z.object({
  reachStartMinute: z.number().int().min(0).max(1439),
  reachEndMinute: z.number().int().min(1).max(1440),
});

export const SYS_COMPLIANCE_SUBMIT_WHITELIST_ARGS_SCHEMA = z.object({
  word: z.string().trim().min(1, '申请豁免词不能为空').max(64),
  qualificationNote: z.string().trim().min(1, '请提供资质说明').max(500),
  chatFileId: z.string().trim().min(1, '请附带已上传的资质图片'),
  expiresAt: z.string().datetime().optional(),
});

/* ── sys_memory 写工具入参 Schema ──────────────────────────────────────────────── */

export const SYS_MEMORY_PROPOSE_PROFILE_ARGS_SCHEMA = z.object({
  scope: z.enum(['TENANT', 'STORE']),
  storeId: z.string().trim().min(1).nullable().optional(),
  updates: z
    .array(
      z.object({
        key: z.enum(BUSINESS_PROFILE_KEYS),
        value: z.string().trim().min(1).max(400),
      }),
    )
    .min(1)
    .max(6),
  selectedKeys: z.array(z.enum(BUSINESS_PROFILE_KEYS)).optional(),
});

export const SYS_MEMORY_PROPOSE_TEAM_RULE_ARGS_SCHEMA = z.object({
  scope: z.enum(['TENANT', 'STORE']),
  storeId: z.string().trim().min(1).nullable().optional(),
  category: z.enum(['TONE', 'TABOO', 'HABIT']),
  memoryKey: z.string().trim().min(1).max(64),
  content: z.string().trim().min(1).max(500),
  agentCode: z.string().trim().min(1).max(64).nullable().optional(),
});

/** sys_kb 治理契约 */
export const SYS_KB_GOVERNANCE_SPECS: readonly AgentToolGovernanceSpec[] = [
  {
    name: 'sys_kb_update_chunk',
    description: '更新知识库切片正文并重算向量',
    parameters: SYS_KB_UPDATE_CHUNK_ARGS_SCHEMA,
    requiredPermission: 'kb.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_kb.update_chunk',
    editableFieldDefs: [{ key: 'content', label: '切片正文', multiline: true, maxLength: 8000 }],
    isHardRedline: false,
    meterKey: 'kb.ingest',
  },
  {
    name: 'sys_kb_override_document',
    description: '覆盖已有知识库文档内容并重新解析入库',
    parameters: SYS_KB_OVERRIDE_DOCUMENT_ARGS_SCHEMA,
    requiredPermission: 'kb.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_kb.override_document',
    editableFieldDefs: [{ key: 'title', label: '文档标题', multiline: false, maxLength: 200 }],
    isHardRedline: false,
    meterKey: 'kb.ingest',
  },
  {
    name: 'sys_kb_create_kb',
    description: '新建商家知识库',
    parameters: SYS_KB_CREATE_KB_ARGS_SCHEMA,
    requiredPermission: 'kb.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_kb.create_kb',
    editableFieldDefs: [
      { key: 'name', label: '知识库名称', multiline: false, maxLength: 80 },
      { key: 'description', label: '知识库简介', multiline: true, maxLength: 400 },
    ],
    isHardRedline: false,
  },
  {
    name: 'sys_kb_unmount_platform',
    description: '卸载已挂载的官方行业知识库',
    parameters: SYS_KB_UNMOUNT_PLATFORM_ARGS_SCHEMA,
    requiredPermission: 'kb.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_kb.unmount_platform',
    isHardRedline: true,
  },
  {
    name: 'sys_kb_delete_document',
    description: '删除知识库中的单个文档及其向量切片',
    parameters: SYS_KB_DELETE_DOCUMENT_ARGS_SCHEMA,
    requiredPermission: 'kb.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_kb.delete_document',
    isHardRedline: true,
  },
];

/** sys_store_team 治理契约（8 L2 + 4 L3 硬红线禁降级） */
export const SYS_STORE_TEAM_GOVERNANCE_SPECS: readonly AgentToolGovernanceSpec[] = [
  {
    name: 'sys_store_create',
    description: '新建门店',
    parameters: SYS_STORE_CREATE_ARGS_SCHEMA,
    requiredPermission: 'store.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_store_team.create_store',
    isHardRedline: false,
  },
  {
    name: 'sys_store_update',
    description: '修改门店基础信息',
    parameters: SYS_STORE_UPDATE_ARGS_SCHEMA,
    requiredPermission: 'store.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_store_team.update_store',
    isHardRedline: false,
  },
  {
    name: 'sys_store_restore',
    description: '恢复已冻结门店',
    parameters: SYS_STORE_ID_ARGS_SCHEMA,
    requiredPermission: 'store.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_store_team.restore_store',
    isHardRedline: false,
  },
  {
    name: 'sys_store_freeze',
    description: '冻结门店并强制下线在线成员',
    parameters: SYS_STORE_ID_ARGS_SCHEMA,
    requiredPermission: 'store.manage',
    hitlLevel: 'L3_STRONG_APPROVAL',
    actionType: 'sys_store_team.freeze_store',
    isHardRedline: true,
  },
  {
    name: 'sys_team_create_invite',
    description: '生成团队邀请链接',
    parameters: SYS_TEAM_CREATE_INVITE_ARGS_SCHEMA,
    requiredPermission: 'team.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_store_team.create_invite',
    isHardRedline: false,
  },
  {
    name: 'sys_team_create_member_direct',
    description: '直接创建团队成员（系统生成初始密码并短信下发）',
    parameters: SYS_TEAM_CREATE_MEMBER_DIRECT_ARGS_SCHEMA,
    requiredPermission: 'team.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_store_team.create_member_direct',
    isHardRedline: false,
  },
  {
    name: 'sys_team_review_join_request',
    description: '审批成员加入申请',
    parameters: SYS_TEAM_REVIEW_JOIN_REQUEST_ARGS_SCHEMA,
    requiredPermission: 'team.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_store_team.review_join_request',
    isHardRedline: false,
  },
  {
    name: 'sys_team_update_member',
    description: '修改团队成员姓名或所属门店',
    parameters: SYS_TEAM_UPDATE_MEMBER_ARGS_SCHEMA,
    requiredPermission: 'team.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_store_team.update_member',
    isHardRedline: false,
  },
  {
    name: 'sys_team_enable_member',
    description: '启用已停用成员账号',
    parameters: SYS_TEAM_MEMBER_ID_ARGS_SCHEMA,
    requiredPermission: 'team.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_store_team.enable_member',
    isHardRedline: false,
  },
  {
    name: 'sys_team_disable_member',
    description: '停用团队成员账号并强制下线会话',
    parameters: SYS_TEAM_MEMBER_ID_ARGS_SCHEMA,
    requiredPermission: 'team.manage',
    hitlLevel: 'L3_STRONG_APPROVAL',
    actionType: 'sys_store_team.disable_member',
    isHardRedline: true,
  },
  {
    name: 'sys_team_change_role',
    description: '变更团队成员角色并强制下线会话',
    parameters: SYS_TEAM_CHANGE_ROLE_ARGS_SCHEMA,
    requiredPermission: 'team.manage',
    hitlLevel: 'L3_STRONG_APPROVAL',
    actionType: 'sys_store_team.change_role',
    isHardRedline: true,
  },
  {
    name: 'sys_team_reset_password',
    description: '重置团队成员密码并强制下线会话',
    parameters: SYS_TEAM_MEMBER_ID_ARGS_SCHEMA,
    requiredPermission: 'team.manage',
    hitlLevel: 'L3_STRONG_APPROVAL',
    actionType: 'sys_store_team.reset_password',
    isHardRedline: true,
  },
];

/** sys_agent_ops 治理契约（2 L2 + 1 L3 硬红线禁降级） */
export const SYS_AGENT_OPS_GOVERNANCE_SPECS: readonly AgentToolGovernanceSpec[] = [
  {
    name: 'sys_agent_update_kb_binding',
    description: '更新数字员工精准知识库绑定',
    parameters: SYS_AGENT_UPDATE_KB_BINDING_ARGS_SCHEMA,
    requiredPermission: 'agent.config.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_agent_ops.update_kb_binding',
    isHardRedline: false,
  },
  {
    name: 'sys_agent_upsert_private_skill',
    description: '新建或更新租户私有技能及员工分配',
    parameters: SYS_AGENT_UPSERT_PRIVATE_SKILL_ARGS_SCHEMA,
    requiredPermission: 'agent.config.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_agent_ops.upsert_private_skill',
    isHardRedline: false,
  },
  {
    name: 'sys_agent_delete_skill',
    description: '删除租户私有技能',
    parameters: SYS_AGENT_DELETE_SKILL_ARGS_SCHEMA,
    requiredPermission: 'agent.config.manage',
    hitlLevel: 'L3_STRONG_APPROVAL',
    actionType: 'sys_agent_ops.delete_skill',
    isHardRedline: true,
  },
];

/** sys_compliance 治理契约（4 L2） */
export const SYS_COMPLIANCE_GOVERNANCE_SPECS: readonly AgentToolGovernanceSpec[] = [
  {
    name: 'sys_compliance_batch_add_blacklist',
    description: '批量新增企业黑名单禁用词',
    parameters: SYS_COMPLIANCE_BATCH_ADD_BLACKLIST_ARGS_SCHEMA,
    requiredPermission: 'compliance.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_compliance.batch_add_blacklist',
    isHardRedline: false,
  },
  {
    name: 'sys_compliance_update_or_delete_blacklist',
    description: '修改或删除单条企业黑名单禁用词',
    parameters: SYS_COMPLIANCE_UPDATE_OR_DELETE_BLACKLIST_ARGS_SCHEMA,
    requiredPermission: 'compliance.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_compliance.update_or_delete_blacklist',
    isHardRedline: false,
  },
  {
    name: 'sys_compliance_update_reach_policy',
    description: '修改东八区私域触达时段策略',
    parameters: SYS_COMPLIANCE_UPDATE_REACH_POLICY_ARGS_SCHEMA,
    requiredPermission: 'compliance.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_compliance.update_reach_policy',
    isHardRedline: false,
  },
  {
    name: 'sys_compliance_submit_whitelist',
    description: '提交企业持证白名单豁免词申请',
    parameters: SYS_COMPLIANCE_SUBMIT_WHITELIST_ARGS_SCHEMA,
    requiredPermission: 'compliance.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_compliance.submit_whitelist',
    isHardRedline: false,
  },
];

/** sys_memory 治理契约（2 L2，requiredPermission=agent.config.manage 拦截专员） */
export const SYS_MEMORY_GOVERNANCE_SPECS: readonly AgentToolGovernanceSpec[] = [
  {
    name: 'sys_memory_propose_business_profile',
    description: '提炼并更新企业/门店 6 维经营画像',
    parameters: SYS_MEMORY_PROPOSE_PROFILE_ARGS_SCHEMA,
    requiredPermission: 'agent.config.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_memory.propose_business_profile',
    isHardRedline: false,
  },
  {
    name: 'sys_memory_propose_team_rule',
    description: '沉淀企业/门店团队话术与禁忌规范',
    parameters: SYS_MEMORY_PROPOSE_TEAM_RULE_ARGS_SCHEMA,
    requiredPermission: 'agent.config.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_memory.propose_team_rule',
    editableFieldDefs: [{ key: 'content', label: '团队规范内容', multiline: true, maxLength: 500 }],
    isHardRedline: false,
  },
];

/** sys_routine 治理契约（3 L2 确认工具：创建/修改/删除均走 RoutineConfigConfirmCard） */
export const SYS_ROUTINE_PROPOSE_CREATE_ARGS_SCHEMA = CreateProactiveRoutineInputSchema;

export const SYS_ROUTINE_PROPOSE_UPDATE_ARGS_SCHEMA = UpdateProactiveRoutineInputSchema.extend({
  routineId: ProactiveRoutineIdSchema,
});

export const SYS_ROUTINE_PROPOSE_DELETE_ARGS_SCHEMA = z.object({
  routineId: ProactiveRoutineIdSchema,
});

export const SYS_ROUTINE_GOVERNANCE_SPECS: readonly AgentToolGovernanceSpec[] = [
  {
    name: 'sys_routine_propose_create',
    description: '创建主动托管任务（周期简报、自定义周期指令或 0 积分阈值巡检）',
    parameters: SYS_ROUTINE_PROPOSE_CREATE_ARGS_SCHEMA,
    requiredPermission: 'workspace.chat',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_routine.create',
    isHardRedline: false,
  },
  {
    name: 'sys_routine_propose_update',
    description: '修改已有主动托管任务的频次、阈值或接收人配置',
    parameters: SYS_ROUTINE_PROPOSE_UPDATE_ARGS_SCHEMA,
    requiredPermission: 'workspace.chat',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_routine.update',
    isHardRedline: false,
  },
  {
    name: 'sys_routine_propose_delete',
    description: '删除指定主动托管任务并停止后续调度',
    parameters: SYS_ROUTINE_PROPOSE_DELETE_ARGS_SCHEMA,
    requiredPermission: 'workspace.chat',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_routine.delete',
    isHardRedline: false,
  },
];

/** sys_lead 治理契约（2 L2 写工具：录入线索与推进状态/成交/流失均走原位确认卡） */
export const SYS_LEAD_CREATE_ARGS_SCHEMA = CreateLeadBodySchema;

export const SYS_LEAD_PROGRESS_ARGS_SCHEMA = UpdateLeadProgressBodySchema.extend({
  leadId: LeadIdSchema,
});

export const SYS_LEAD_GOVERNANCE_SPECS: readonly AgentToolGovernanceSpec[] = [
  {
    name: 'sys_lead_create',
    description: '通过自然语言录入一条新线索（含称呼、联系方式、来源与意图）',
    parameters: SYS_LEAD_CREATE_ARGS_SCHEMA,
    requiredPermission: 'lead.follow',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_lead.create',
    isHardRedline: false,
  },
  {
    name: 'sys_lead_progress',
    description: '推进线索状态、记录跟进备注、追加成交金额或标注流失/无效原因',
    parameters: SYS_LEAD_PROGRESS_ARGS_SCHEMA,
    requiredPermission: 'lead.follow',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_lead.progress',
    isHardRedline: false,
  },
];

export const DESKTOP_ZHIHU_ARTICLE_ARGS_SCHEMA = z.object({
  slotId: z.string().trim().min(1, '请选择目标知乎账号槽位'),
  mode: z.enum(['DRAFT', 'PUBLISH']).default('DRAFT'),
  title: z.string().trim().min(1, '文章标题不能为空').max(120, '文章标题不能超过 120 字'),
  bodyMarkdown: z.string().trim().min(1, '文章正文不能为空').max(30_000, '文章正文不能超过 30000 字'),
  imageFileIds: z.array(z.string().startsWith('file_')).max(9).optional(),
});

export const OPEN_DESKTOP_GOVERNANCE_SPECS: readonly AgentToolGovernanceSpec[] = [
  {
    name: 'desktop_zhihu_article',
    description: '通过商家本地桌面执行端将合规图文保存至知乎草稿箱或直接发布',
    parameters: DESKTOP_ZHIHU_ARTICLE_ARGS_SCHEMA,
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'desktop.zhihu_article',
    isHardRedline: false,
    isWriteExternal: true,
    complianceChannel: 'GENERAL',
    extractComplianceText: (args) => {
      const title = typeof args.title === 'string' ? args.title : '';
      const body = typeof args.bodyMarkdown === 'string' ? args.bodyMarkdown : '';
      return `${title}\n${body}`.trim();
    },
    editableFieldDefs: [
      { key: 'title', label: '文章标题', maxLength: 120 },
      { key: 'bodyMarkdown', label: '文章正文', multiline: true, maxLength: 30_000 },
    ],
  },
];

export const SYS_WECOM_ADD_KEYWORD_ARGS_SCHEMA = z.object({
  keyword: z.string().trim().min(1, '关键词不能为空').max(32, '关键词最多 32 字'),
  reasonSummary: z.string().trim().max(120).optional(),
});

export const SYS_WECOM_HANDBACK_ARGS_SCHEMA = z.object({
  sessionId: WecomSessionIdSchema,
  reasonSummary: z.string().trim().max(120).optional(),
});

export const SYS_WECOM_GOVERNANCE_SPECS: readonly AgentToolGovernanceSpec[] = [
  {
    name: 'sys_wecom_prepare_channel_code',
    description: '准备创建企微好友活码或微信客服入口（L2 审批后写入企微与 944 归因规则；客户群活码请使用 sys_wecom_create_group_join_way）',
    parameters: CreateStandardScrmChannelEntryBodySchema,
    requiredPermission: 'connector.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.create_channel_code',
    isHardRedline: false,
    isWriteExternal: true,
  },
  {
    name: 'sys_wecom_generate_group_broadcast_draft',
    description: '基于客户群画像与活动主题生成合规企微客户群群发草稿（L1 只读起草并入库 PENDING_APPROVAL）',
    parameters: GenerateGroupBroadcastDraftToolArgsSchema,
    requiredPermission: 'content.generate',
    hitlLevel: 'L1_AUTO',
    actionType: 'sys_wecom.generate_group_broadcast_draft',
    isHardRedline: false,
    isWriteExternal: false,
  },
  {
    name: 'sys_wecom_create_group_join_way',
    description: '创建企微客户群活码（最多挂 5 个群，自动满员切换，L2 硬红线审批后生效）',
    parameters: CreateGroupJoinWayToolArgsSchema,
    requiredPermission: 'connector.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.create_group_join_way',
    isHardRedline: true,
    isWriteExternal: true,
  },
  {
    name: 'sys_wecom_draft_group_broadcast',
    description: '批准并下发企微客户群精准合规群发任务至群主企微确认（L2 硬红线禁降级，支持行内微调正文）',
    parameters: DraftGroupBroadcastToolArgsSchema,
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.dispatch_group_broadcast',
    isHardRedline: true,
    isWriteExternal: true,
    complianceChannel: 'WECHAT_PRIVATE',
    extractComplianceText: (args) => {
      const a = args as { contentText?: unknown };
      return typeof a.contentText === 'string' ? a.contentText : '';
    },
  },
  {
    name: 'sys_wecom_prepare_add_keyword',
    description: '新增企业自定义转人工触发关键词（L2 审批后生效）',
    parameters: SYS_WECOM_ADD_KEYWORD_ARGS_SCHEMA,
    requiredPermission: 'connector.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.add_handoff_keyword',
    isHardRedline: false,
  },
  {
    name: 'sys_wecom_prepare_handback',
    description: '将人工接管中的企微私域会话一键交回 AI 托管（L2 审批后同步企微官方状态）',
    parameters: SYS_WECOM_HANDBACK_ARGS_SCHEMA,
    requiredPermission: 'lead.follow',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.handback_session',
    isHardRedline: false,
    isWriteExternal: true,
  },
  {
    name: 'sys_wecom_prepare_wakeup',
    description: '批准并下发企微沉默唤醒企业群发方案至员工手机确认（L2 硬红线禁降级）',
    parameters: z.object({ campaignId: WecomWakeupCampaignIdSchema, storeId: StoreIdSchema.optional() }),
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.dispatch_wakeup',
    isHardRedline: true,
    isWriteExternal: true,
  },
  {
    name: 'sys_wecom_prepare_moments',
    description: '批准并下发企微合规朋友圈任务至员工手机确认发表（L2 硬红线禁降级）',
    parameters: z.object({ taskId: WecomMomentsTaskIdSchema, storeId: StoreIdSchema.optional() }),
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.dispatch_moments',
    isHardRedline: true,
    isWriteExternal: true,
  },
  {
    name: 'sys_wecom_trigger_contact_sync',
    description: '触发企微存量外部联系人 0 积分合规同步（L2 确认后入队执行）',
    parameters: z.object({ filterTagIds: z.array(z.string().min(1)).max(50).optional() }),
    requiredPermission: 'connector.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.trigger_contact_sync',
    isHardRedline: false,
    isWriteExternal: true,
  },
  {
    name: 'sys_wecom_nudge_unconfirmed_staff',
    description: '对超 4 小时未确认群发或朋友圈的员工发送 0 积分企微应用消息轻催',
    parameters: z.object({
      kind: z.enum(['WAKEUP', 'MOMENTS']),
      targetId: z.string().min(1),
    }),
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.nudge_staff',
    isHardRedline: false,
    isWriteExternal: true,
  },
];

const ALL_SYSTEM_PACK_GOVERNANCE_SPECS: readonly AgentToolGovernanceSpec[] = [
  ...SYS_KB_GOVERNANCE_SPECS,
  ...SYS_STORE_TEAM_GOVERNANCE_SPECS,
  ...SYS_AGENT_OPS_GOVERNANCE_SPECS,
  ...SYS_COMPLIANCE_GOVERNANCE_SPECS,
  ...SYS_MEMORY_GOVERNANCE_SPECS,
  ...SYS_ROUTINE_GOVERNANCE_SPECS,
  ...SYS_LEAD_GOVERNANCE_SPECS,
  ...SYS_WECOM_GOVERNANCE_SPECS,
  // 仅保存品牌名片草稿（不公开上线），设为 L1_AUTO 消除与 geo_publish_anchor（L2 硬红线）的双层审批
  {name:'geo_draft_anchor_page',description:'保存名片草稿',parameters:UpsertGeoAnchorPageBodySchema,requiredPermission:'content.generate',hitlLevel:'L1_AUTO',actionType:'geo.draft',isHardRedline:false},
  {name:'geo_publish_anchor',description:'审批指定版本名片',parameters:GeoAnchorApprovalSchema,requiredPermission:'content.publish',hitlLevel:'L2_INLINE_CONFIRM',actionType:'geo.publish_anchor',isHardRedline:true,isWriteExternal:true},
  {name:'geo_publish_content',description:'审批渠道稿件',parameters:GeoContentApprovalSchema,requiredPermission:'content.publish',hitlLevel:'L2_INLINE_CONFIRM',actionType:'geo.publish_content',isHardRedline:true,isWriteExternal:true},
  {
    name: 'geo_batch_syndicate_dispatch',
    description: '提交一稿多态多渠道分发审批（支持正式发布、存草稿与错峰排队）',
    parameters: GeoBatchSyndicateApprovalSchema,
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'geo.batch_syndicate_dispatch',
    isHardRedline: true,
    isWriteExternal: true,
  },
  {
    name: 'media_generate_video',
    description: '生成高消耗短视频素材（L2 确认后进入异步媒资任务）',
    parameters: z.object({ prompt: z.string().trim().min(1).max(1500) }).passthrough(),
    requiredPermission: 'content.generate',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'media.generate_video',
    isHardRedline: false,
  },
  {
    name: 'viral_submit_or_publish',
    description: '提交追爆内容发布审批或发起矩阵发布（L2 确认后生效）',
    parameters: z.object({ taskId: ViralTaskIdSchema }),
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_viral.submit_or_publish',
    isHardRedline: false,
    isWriteExternal: true,
  },
  ...OPEN_DESKTOP_GOVERNANCE_SPECS,
];

/** 将全部系统能力包共享声明式治理契约注册到目标注册表（api 与 agent-worker 共同调用） */
export function registerSystemPackGovernanceSpecs(registry: AgentToolGovernanceRegistry): void {
  for (const spec of ALL_SYSTEM_PACK_GOVERNANCE_SPECS) {
    registry.register(spec);
  }
}
