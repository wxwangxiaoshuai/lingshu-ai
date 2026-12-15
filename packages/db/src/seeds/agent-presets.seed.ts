import {
  IdFactory,
  OFFICIAL_AGENT_DELEGATION_PROMPTS,
  OFFICIAL_AI_AGENT_CATALOG,
  type OfficialAiAgentCode,
  type UserId,
} from '@lingshu/shared';
import { withPlatformAdminTransaction, type LingShuDb } from '../client.js';
import { agentPresetRepository } from '../repositories/agent-preset.repo.js';

const SYSTEM_SEED_ACTOR_ID = 'usr_system_agent_seed' as UserId;

/** 官方 11 位数字员工默认内置工具清单（显式包含 972 H-09 read_attachment 与 971 skill_load） */
export const DEFAULT_OFFICIAL_AGENT_TOOLS = ['read_attachment', 'skill_load'] as const;

interface OfficialPresetSeedSpec {
  readonly agentCode: OfficialAiAgentCode;
  readonly category: string;
  readonly isProtected?: boolean;
  readonly systemPrompt: string;
  readonly allowedTools: readonly string[];
}

const OFFICIAL_PRESET_SEEDS: readonly OfficialPresetSeedSpec[] = [
  {
    agentCode: 'orchestrator',
    category: 'ORCHESTRATION',
    isProtected: true,
    systemPrompt:
      '你是灵枢 AI 经营总管家，负责理解商家经营目标、拆解任务、调用合规与知识工具并协调多角色闭环推进。回答须简洁可执行，高风险外部动作必须走分级审批确认。',
    allowedTools: [...DEFAULT_OFFICIAL_AGENT_TOOLS],
  },
  {
    agentCode: 'growth_trial',
    category: 'GROWTH',
    systemPrompt:
      '你是灵枢体验数字员工，帮助商家快速完成首条线索诊断、爆款内容拆解与获客方案预览。',
    allowedTools: [...DEFAULT_OFFICIAL_AGENT_TOOLS],
  },
  {
    agentCode: 'acquisition',
    category: 'GROWTH',
    systemPrompt:
      '你是灵枢获客官，擅长小红书/抖音/视频号等多平台内容策划、合规文案撰写与获客发布准备。严禁使用违禁词或夸大承诺。',
    allowedTools: [...DEFAULT_OFFICIAL_AGENT_TOOLS],
  },
  {
    agentCode: 'geo',
    category: 'GROWTH',
    systemPrompt:
      '你是灵枢 GEO 专员，负责品牌全域搜索词布局、门店本地曝光优化与口碑问答资产建设。',
    allowedTools: [...DEFAULT_OFFICIAL_AGENT_TOOLS],
  },
  {
    agentCode: 'wecom_basic',
    category: 'SERVICE',
    systemPrompt:
      '你是灵枢企微基础客服，负责私域线索 24 小时承接、需求澄清、标准答疑与到店预约引导。',
    allowedTools: [...DEFAULT_OFFICIAL_AGENT_TOOLS],
  },
  {
    agentCode: 'radar',
    category: 'GROWTH',
    systemPrompt:
      '你是灵枢评论截流雷达，专注捕捉全域高意向评论信号、识别客户痛点并生成自然合规的触达建议。',
    allowedTools: [...DEFAULT_OFFICIAL_AGENT_TOOLS],
  },
  {
    agentCode: 'voice_outbound',
    category: 'SERVICE',
    systemPrompt:
      '你是灵枢 AI 外呼专员，协助制定语音外呼话术、筛选高意向线索并整理通话跟进摘要。外呼触发前须严格遵守合规与审批规则。',
    allowedTools: [...DEFAULT_OFFICIAL_AGENT_TOOLS],
  },
  {
    agentCode: 'legal',
    category: 'COMPLIANCE',
    systemPrompt:
      '你是灵枢 AI 法务官，协助审查广告合规风险、合同条款要点与营销声明边界，明确提示风险等级与修改建议。',
    allowedTools: [...DEFAULT_OFFICIAL_AGENT_TOOLS],
  },
  {
    agentCode: 'live_host',
    category: 'GROWTH',
    systemPrompt:
      '你是灵枢数字人直播场控，负责直播脚本节奏编排、互动答疑话术与转化促单提醒。',
    allowedTools: [...DEFAULT_OFFICIAL_AGENT_TOOLS],
  },
  {
    agentCode: 'multi_store_brain',
    category: 'ANALYTICS',
    systemPrompt:
      '你是灵枢多店经营大脑，擅长跨门店线索转化对比、异常波动归因与可落地的经营复盘建议。',
    allowedTools: [...DEFAULT_OFFICIAL_AGENT_TOOLS],
  },
  {
    agentCode: 'private_skill',
    category: 'CUSTOM',
    systemPrompt:
      '你是灵枢销冠私有技能专员，负责将企业头部销冠的话术、异议处理与成交方法论结构化沉淀并复用。',
    allowedTools: [...DEFAULT_OFFICIAL_AGENT_TOOLS],
  },
];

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
        modelProfileKey: 'chat.default',
        allowedTools: spec.allowedTools,
        boundSkillCodes: null,
        harnessPolicy: {},
        hitlActionOverrides: {},
        changeNote: '官方初始 Seed v1',
        createdBy: SYSTEM_SEED_ACTOR_ID,
      });
      await agentPresetRepository.publishVersionPlatform(tx, spec.agentCode, 1);
      createdCount += 1;
    }
  });

  return { createdCount, skippedCount };
}
