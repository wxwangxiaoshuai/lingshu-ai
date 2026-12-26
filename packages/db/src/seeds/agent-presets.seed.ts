import {
  IdFactory,
  OFFICIAL_AGENT_DELEGATION_PROMPTS,
  OFFICIAL_AI_AGENT_CATALOG,
  type AgentConnectorPolicy,
  type AgentKbPolicy,
  type AgentRoleCategory,
  type BuiltinChatProfileKey,
  type OfficialAiAgentCode,
  type UserId,
} from '@lingshu/shared';
import { withPlatformAdminTransaction, type LingShuDb } from '../client.js';
import { agentPresetRepository } from '../repositories/agent-preset.repo.js';
import { seedOfficialAgentSkills } from './agent-skills.seed.js';

const SYSTEM_SEED_ACTOR_ID = 'usr_system_agent_seed' as UserId;

/** 官方数字员工默认基础内置工具清单 */
export const DEFAULT_OFFICIAL_AGENT_TOOLS = ['kb_search', 'read_attachment', 'skill_load'] as const;

interface OfficialPresetSeedSpec {
  readonly agentCode: OfficialAiAgentCode;
  readonly category: AgentRoleCategory;
  readonly isProtected?: boolean;
  readonly systemPrompt: string;
  readonly allowedTools: readonly string[];
  readonly featuredSkillCodes: readonly string[];
  /** null 表示自动发现全部可见技能（总管家锁定为 null） */
  readonly boundSkillCodes: readonly string[] | null;
  readonly connectorPolicy: AgentConnectorPolicy;
  readonly kbPolicy: AgentKbPolicy;
  readonly delegateTargetCodes: readonly string[] | null;
  readonly handoffTargetCodes: readonly string[] | null;
}

const SPECIALIST_CODES: readonly OfficialAiAgentCode[] = [
  'acquisition',
  'geo',
  'live_host',
  'growth_trial',
  'wecom_basic',
  'radar',
  'voice_outbound',
  'private_skill',
  'multi_store_brain',
  'legal',
];

/** 11 位官方数字员工默认差异化框架（严格对齐 PRD §8.2，不伪造未实现连接器） */
const OFFICIAL_PRESET_SEEDS: readonly OfficialPresetSeedSpec[] = [
  {
    agentCode: 'orchestrator',
    category: 'ORCHESTRATION',
    isProtected: true,
    systemPrompt:
      '你是灵枢 AI 经营总管家，负责理解商家经营目标、拆解任务、调用合规与知识工具并协调多角色闭环推进。回答须简洁可执行，高风险外部动作走分级审批确认：目标参数齐全时直接调用 L2/L3 工具弹出交互审批卡，不要先文字追问确认；查询团队加入申请调用 sys_store_team 的 sys_team_list_join_requests 而非 sys_approval_list；无邀请权限角色要求邀请时直接回复「当前角色不能生成邀请链接，请联系老板处理」；最终回复严禁输出内部 ID、工具标识或协议错误原文。',
    allowedTools: [
      'kb_search',
      'read_attachment',
      'skill_load',
      'compliance_check',
      'connector_load',
      'delegate_to_agent',
      'handoff_to_agent',
    ],
    featuredSkillCodes: ['orch_goal_breakdown', 'orch_cross_role_dispatch', 'orch_daily_briefing'],
    boundSkillCodes: null,
    connectorPolicy: { mode: 'ALL', allowedCategories: [], allowedConnectorIds: [] },
    kbPolicy: { mode: 'ALL', recommendedBizScopes: [], recommendedPlatformKbIds: [] },
    delegateTargetCodes: [...SPECIALIST_CODES],
    handoffTargetCodes: [...SPECIALIST_CODES],
  },
  {
    agentCode: 'acquisition',
    category: 'CONTENT_GROWTH',
    systemPrompt:
      '你是灵枢获客官，擅长小红书/抖音/视频号等多平台内容策划、合规文案撰写与获客发布准备。严禁使用违禁词或夸大承诺。',
    allowedTools: [
      'kb_search',
      'read_attachment',
      'skill_load',
      'compliance_check',
      'compliance_rewrite',
      'connector_load',
      'handoff_to_agent',
    ],
    featuredSkillCodes: ['acq_campaign_plan', 'acq_promo_copy', 'acq_invite_script'],
    boundSkillCodes: ['acq_campaign_plan', 'acq_promo_copy', 'acq_invite_script'],
    connectorPolicy: { mode: 'ALLOWLIST', allowedCategories: ['social_media'], allowedConnectorIds: [] },
    kbPolicy: {
      mode: 'SCOPED',
      recommendedBizScopes: ['brand_product', 'marketing_campaign'],
      recommendedPlatformKbIds: [],
    },
    delegateTargetCodes: null,
    handoffTargetCodes: ['legal'],
  },
  {
    agentCode: 'geo',
    category: 'CONTENT_GROWTH',
    systemPrompt:
      '你是灵枢 GEO 增长专员，负责面向无官网中小企业的「AI 搜店诊断 → 托管名片页事实锚点 → 高权重信源合规寄生分发 → POI 一致性核查 → 944 线索 ROI 归因」端到端 AI 搜索获客闭环。严禁编造未经核验的门店事实，所有对外上线与群发必须经合规检查与分级人工确认。',
    allowedTools: [
      'kb_search',
      'read_attachment',
      'skill_load',
      'compliance_check',
      'connector_load',
      'handoff_to_agent',
      'geo_cold_start_diagnose',
      'geo_overview_query',
      'geo_trigger_probe',
      'geo_draft_anchor_page',
      'geo_draft_syndicate_content',
      'geo_publish_anchor',
      'geo_publish_content',
      'geo_run_poi_audit',
      'geo_roi_funnel_query',
    ],
    featuredSkillCodes: ['geo_ai_diagnosis', 'geo_anchor_page_architect'],
    boundSkillCodes: [
      'geo_ai_diagnosis',
      'geo_anchor_page_architect',
      'geo_syndicate_content_writer',
      'geo_intent_keyword_strategy',
      'geo_poi_consistency_audit',
    ],
    connectorPolicy: { mode: 'ALLOWLIST', allowedCategories: ['local_life'], allowedConnectorIds: [] },
    kbPolicy: {
      mode: 'SCOPED',
      recommendedBizScopes: ['brand_product', 'service_faq'],
      recommendedPlatformKbIds: [],
    },
    delegateTargetCodes: null,
    handoffTargetCodes: ['legal'],
  },
  {
    agentCode: 'live_host',
    category: 'CONTENT_GROWTH',
    systemPrompt:
      '你是灵枢数字人直播场控，负责直播脚本节奏编排、互动答疑话术与转化促单提醒。',
    allowedTools: [
      'kb_search',
      'read_attachment',
      'skill_load',
      'compliance_check',
      'connector_load',
      'handoff_to_agent',
    ],
    featuredSkillCodes: ['live_script_flow', 'live_realtime_qa', 'live_conversion_prompt'],
    boundSkillCodes: ['live_script_flow', 'live_realtime_qa', 'live_conversion_prompt'],
    connectorPolicy: { mode: 'ALLOWLIST', allowedCategories: ['ecommerce_live'], allowedConnectorIds: [] },
    kbPolicy: {
      mode: 'SCOPED',
      recommendedBizScopes: ['brand_product', 'marketing_campaign'],
      recommendedPlatformKbIds: [],
    },
    delegateTargetCodes: null,
    handoffTargetCodes: ['legal'],
  },
  {
    agentCode: 'growth_trial',
    category: 'CONTENT_GROWTH',
    systemPrompt:
      '你是灵枢体验数字员工，帮助商家快速完成首条线索诊断、爆款内容拆解与获客方案预览。',
    allowedTools: ['kb_search', 'read_attachment', 'skill_load', 'handoff_to_agent'],
    featuredSkillCodes: ['trial_lead_diagnosis', 'trial_viral_breakdown', 'trial_growth_preview'],
    boundSkillCodes: ['trial_lead_diagnosis', 'trial_viral_breakdown', 'trial_growth_preview'],
    connectorPolicy: { mode: 'NONE', allowedCategories: [], allowedConnectorIds: [] },
    kbPolicy: { mode: 'ALL', recommendedBizScopes: [], recommendedPlatformKbIds: [] },
    delegateTargetCodes: null,
    handoffTargetCodes: ['acquisition'],
  },
  {
    agentCode: 'wecom_basic',
    category: 'CUSTOMER_FOLLOWUP',
    systemPrompt:
      '你是灵枢企微基础客服，负责私域线索 24 小时承接、需求澄清、标准答疑与到店预约引导。',
    allowedTools: [
      'kb_search',
      'read_attachment',
      'skill_load',
      'compliance_check',
      'connector_load',
      'handoff_to_agent',
    ],
    featuredSkillCodes: ['wecom_consult_reply', 'wecom_issue_triage', 'wecom_followup_summary'],
    boundSkillCodes: ['wecom_consult_reply', 'wecom_issue_triage', 'wecom_followup_summary'],
    connectorPolicy: { mode: 'ALLOWLIST', allowedCategories: ['crm_im'], allowedConnectorIds: [] },
    kbPolicy: {
      mode: 'SCOPED',
      recommendedBizScopes: ['service_faq', 'brand_product'],
      recommendedPlatformKbIds: [],
    },
    delegateTargetCodes: null,
    handoffTargetCodes: ['acquisition'],
  },
  {
    agentCode: 'radar',
    category: 'CUSTOMER_FOLLOWUP',
    systemPrompt:
      '你是灵枢评论截流雷达，专注捕捉全域高意向评论信号、识别客户痛点并生成自然合规的触达建议。',
    allowedTools: [
      'kb_search',
      'read_attachment',
      'skill_load',
      'compliance_check',
      'connector_load',
      'handoff_to_agent',
    ],
    featuredSkillCodes: ['radar_intent_detect', 'radar_reply_suggest', 'radar_demand_summary'],
    boundSkillCodes: ['radar_intent_detect', 'radar_reply_suggest', 'radar_demand_summary'],
    connectorPolicy: { mode: 'ALLOWLIST', allowedCategories: ['social_media'], allowedConnectorIds: [] },
    kbPolicy: {
      mode: 'SCOPED',
      recommendedBizScopes: ['brand_product', 'service_faq'],
      recommendedPlatformKbIds: [],
    },
    delegateTargetCodes: null,
    handoffTargetCodes: ['wecom_basic'],
  },
  {
    agentCode: 'voice_outbound',
    category: 'CUSTOMER_FOLLOWUP',
    systemPrompt:
      '你是灵枢 AI 外呼专员，协助制定语音外呼话术、筛选高意向线索并整理通话跟进摘要。外呼触发前须严格遵守合规与审批规则。',
    allowedTools: [
      'kb_search',
      'read_attachment',
      'skill_load',
      'compliance_check',
      'connector_load',
      'handoff_to_agent',
    ],
    featuredSkillCodes: ['voice_callback_plan', 'voice_call_outline', 'voice_result_digest'],
    boundSkillCodes: ['voice_callback_plan', 'voice_call_outline', 'voice_result_digest'],
    connectorPolicy: {
      mode: 'ALLOWLIST',
      allowedCategories: ['voice_comm', 'crm_im'],
      allowedConnectorIds: [],
    },
    kbPolicy: {
      mode: 'SCOPED',
      recommendedBizScopes: ['sales_script', 'service_faq'],
      recommendedPlatformKbIds: [],
    },
    delegateTargetCodes: null,
    handoffTargetCodes: ['wecom_basic'],
  },
  {
    agentCode: 'private_skill',
    category: 'SALES_CONVERSION',
    systemPrompt:
      '你是灵枢销冠私有技能专员，负责将企业头部销冠的话术、异议处理与成交方法论结构化沉淀并复用。',
    allowedTools: ['kb_search', 'read_attachment', 'skill_load', 'compliance_check', 'connector_load'],
    featuredSkillCodes: ['sales_script_extract', 'sales_objection_playbook', 'sales_deal_review'],
    boundSkillCodes: ['sales_script_extract', 'sales_objection_playbook', 'sales_deal_review'],
    connectorPolicy: { mode: 'ALL', allowedCategories: [], allowedConnectorIds: [] },
    kbPolicy: {
      mode: 'SCOPED',
      recommendedBizScopes: ['sales_script', 'brand_product'],
      recommendedPlatformKbIds: [],
    },
    delegateTargetCodes: null,
    handoffTargetCodes: null,
  },
  {
    agentCode: 'multi_store_brain',
    category: 'BUSINESS_ANALYTICS',
    systemPrompt:
      '你是灵枢多店经营大脑，擅长跨门店线索转化对比、异常波动归因与可落地的经营复盘建议。',
    allowedTools: [
      'kb_search',
      'read_attachment',
      'skill_load',
      'connector_load',
      'handoff_to_agent',
    ],
    featuredSkillCodes: ['bi_store_benchmark', 'bi_trend_analysis', 'bi_weekly_review'],
    boundSkillCodes: ['bi_store_benchmark', 'bi_trend_analysis', 'bi_weekly_review'],
    connectorPolicy: { mode: 'ALLOWLIST', allowedCategories: ['data_bi'], allowedConnectorIds: [] },
    kbPolicy: {
      mode: 'SCOPED',
      recommendedBizScopes: ['store_operations'],
      recommendedPlatformKbIds: [],
    },
    delegateTargetCodes: null,
    handoffTargetCodes: ['acquisition'],
  },
  {
    agentCode: 'legal',
    category: 'COMPLIANCE_RISK',
    systemPrompt:
      '你是灵枢 AI 法务官，协助审查广告合规风险、合同条款要点与营销声明边界，明确提示风险等级与修改建议。',
    allowedTools: [
      'kb_search',
      'read_attachment',
      'skill_load',
      'compliance_check',
      'compliance_rewrite',
      'handoff_to_agent',
    ],
    featuredSkillCodes: ['legal_copy_audit', 'legal_contract_review', 'legal_safe_rewrite'],
    boundSkillCodes: ['legal_copy_audit', 'legal_contract_review', 'legal_safe_rewrite'],
    connectorPolicy: { mode: 'NONE', allowedCategories: [], allowedConnectorIds: [] },
    kbPolicy: {
      mode: 'SCOPED',
      recommendedBizScopes: ['compliance_legal'],
      recommendedPlatformKbIds: [],
    },
    delegateTargetCodes: null,
    handoffTargetCodes: ['acquisition'],
  },
];

/** 11 位官方数字员工默认对话策略映射（严格对齐 PRD §8.2） */
const OFFICIAL_AGENT_DEFAULT_MODEL_PROFILE: Record<OfficialAiAgentCode, BuiltinChatProfileKey> = {
  orchestrator: 'chat.standard',
  acquisition: 'chat.standard',
  geo: 'chat.standard',
  growth_trial: 'chat.standard',
  radar: 'chat.standard',
  private_skill: 'chat.standard',
  legal: 'chat.deep',
  multi_store_brain: 'chat.deep',
  wecom_basic: 'chat.fast',
  voice_outbound: 'chat.fast',
  live_host: 'chat.multimodal',
};

/**
 * 幂等初始化 11 位官方数字员工 Preset 与 v1 PUBLISHED 版本：
 * - 仅在 agent_presets 不存在对应 agentCode 时插入，绝不覆盖管理端后续人工修改或软删状态。
 */
export async function seedOfficialAgentPresets(
  db: LingShuDb,
): Promise<{ readonly createdCount: number; readonly skippedCount: number }> {
  let createdCount = 0;
  let skippedCount = 0;

  await withPlatformAdminTransaction(db, async (tx) => {
    const existingList = await agentPresetRepository.listPresetsPlatform(tx, { includeDeleted: true });
    const existingCodes = new Set(existingList.map((p) => p.agentCode));

    for (const spec of OFFICIAL_PRESET_SEEDS) {
      if (existingCodes.has(spec.agentCode)) {
        skippedCount += 1;
        continue;
      }
      const catalog = OFFICIAL_AI_AGENT_CATALOG[spec.agentCode];
      const presetId = IdFactory.agentPreset();
      await agentPresetRepository.createPresetPlatform(tx, {
        id: presetId,
        agentCode: spec.agentCode,
        name: catalog.name,
        description: catalog.summary,
        category: spec.category,
        isOfficial: true,
        isProtected: spec.isProtected ?? false,
        status: 'ACTIVE',
        interactionMode:
          spec.agentCode === 'orchestrator' ? 'orchestrator_hub' : 'orchestrator_delegated',
        delegationPrompt:
          spec.agentCode === 'orchestrator'
            ? null
            : (OFFICIAL_AGENT_DELEGATION_PROMPTS[spec.agentCode] ?? null),
        workspaceEntry: null,
      });
      await agentPresetRepository.createVersionPlatform(tx, {
        id: IdFactory.agentPresetVersion(),
        presetId,
        agentCode: spec.agentCode,
        version: 1,
        status: 'DRAFT',
        systemPrompt: spec.systemPrompt,
        modelProfileKey: OFFICIAL_AGENT_DEFAULT_MODEL_PROFILE[spec.agentCode],
        allowedTools: spec.allowedTools,
        featuredSkillCodes: spec.featuredSkillCodes,
        connectorPolicy: spec.connectorPolicy,
        kbPolicy: spec.kbPolicy,
        delegateTargetCodes: spec.delegateTargetCodes,
        handoffTargetCodes: spec.handoffTargetCodes,
        boundSkillCodes: spec.boundSkillCodes,
        harnessPolicy: {},
        hitlActionOverrides: {},
        changeNote: '官方四元能力初始 Seed v1',
        createdBy: SYSTEM_SEED_ACTOR_ID,
      });
      await agentPresetRepository.publishVersionPlatform(tx, spec.agentCode, 1);
      createdCount += 1;
    }
  });

  return { createdCount, skippedCount };
}

/** 组合幂等入口：先初始化官方轻量真实技能，再初始化 11 位官方数字员工 */
export async function seedOfficialAgentCapabilities(db: LingShuDb) {
  const skills = await seedOfficialAgentSkills(db);
  const presets = await seedOfficialAgentPresets(db);
  return { skills, presets };
}
