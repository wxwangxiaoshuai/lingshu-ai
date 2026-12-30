import type {
  AgentSystemPackBinding,
  SystemCapabilityPackCode,
} from './system-capability-pack.js';

/**
 * 数字员工「开箱即用本领」大白话展示目录（SSOT）
 * - 将底层 systemPackBindings 映射为商家一眼看懂的中文业务本领；
 * - 默认过滤 4 个平台基建能力包（sys_nav / sys_approval / sys_store_team / sys_agent_ops），去技术噪音。
 */

export interface DossierNativeAbilityDto {
  readonly code: string;
  readonly title: string;
  readonly summary: string;
}

const HIDDEN_INFRA_PACKS = new Set<SystemCapabilityPackCode>([
  'sys_nav',
  'sys_approval',
  'sys_store_team',
  'sys_agent_ops',
]);

/** 15 个面向商家的原生业务能力包大白话映射 */
export const NATIVE_ABILITY_BY_PACK: Readonly<
  Partial<Record<SystemCapabilityPackCode, DossierNativeAbilityDto>>
> = {
  sys_overview: {
    code: 'sys_overview',
    title: '经营数据与异常体检',
    summary: '汇总门店营收、漏斗转化与每日经营异常预警',
  },
  sys_routine: {
    code: 'sys_routine',
    title: '定时巡检与早报播报',
    summary: '按计划推送每日经营简报与关键待办提醒',
  },
  sys_lead: {
    code: 'sys_lead',
    title: '线索池管理与跟进',
    summary: '录入、分层跟进高意向客户并生成破冰话术',
  },
  sys_wecom: {
    code: 'sys_wecom',
    title: '企微私域接待与养熟',
    summary: '活码获客、客户群轻运营、沉默唤醒与朋友圈养熟',
  },
  sys_viral: {
    code: 'sys_viral',
    title: '爆款拆解与脚本创作',
    summary: '拆解同行爆款结构并生成多平台图文与短视频脚本',
  },
  sys_geo: {
    code: 'sys_geo',
    title: 'AI 搜店优化与名片发布',
    summary: '诊断 AI 搜索曝光、维护官方门店名片与多平台分发',
  },
  sys_assets: {
    code: 'sys_assets',
    title: '门店实拍素材调取',
    summary: '检索与引用门店实拍图文视频素材',
  },
  sys_map: {
    code: 'sys_map',
    title: '地图找客与周边竞品雷达',
    summary: '按区域扫描潜在客户与门店周边同行评价动态',
  },
  sys_legal: {
    code: 'sys_legal',
    title: '合同审查、台账与合规急救',
    summary: '合同风险快扫/深审、履约预警、文书起草与客诉急救',
  },
  sys_compliance: {
    code: 'sys_compliance',
    title: '广告法与违禁词把关',
    summary: '自动排查营销文案与话术中的合规风险词',
  },
  sys_kb: {
    code: 'sys_kb',
    title: '企业与行业知识库检索',
    summary: '检索企业自有资料与官方行业知识库精准作答',
  },
  sys_memory: {
    code: 'sys_memory',
    title: '门店经营偏好记忆',
    summary: '记住老板的经营口径、常用话术与底线规则',
  },
  open_web: {
    code: 'open_web',
    title: '实时联网资料检索',
    summary: '搜索全网最新行业资讯、政策与公开信息',
  },
  open_media: {
    code: 'open_media',
    title: 'AI 视觉配图与媒体生成',
    summary: '生成营销海报配图与多媒体创意内容',
  },
  open_desktop: {
    code: 'open_desktop',
    title: '电脑助手公域采集与发布',
    summary: '联动本机电脑助手站内搜爆款、挖评论线索与同步实拍素材',
  },
};

/** AI 总管家专属 6 项核心经营统筹领域摘要（避免 15 项全量平铺刷屏） */
export const ORCHESTRATOR_NATIVE_ABILITIES: readonly DossierNativeAbilityDto[] = [
  {
    code: 'orch_brief',
    title: '经营体检与早报统筹',
    summary: '统筹门店经营数据、天气预警与每日早报异常提醒',
  },
  {
    code: 'orch_collab',
    title: '多岗位任务拆解与派单',
    summary: '将复杂目标拆解给专项数字员工协同推进并汇总成果',
  },
  {
    code: 'orch_growth',
    title: '获客增长与内容策划',
    summary: '串联爆款脚本、AI 搜店曝光与门店实拍素材产出方案',
  },
  {
    code: 'orch_crm',
    title: '线索跟进与企微私域协同',
    summary: '衔接公域拓客线索与企微客户群接待、老客唤醒闭环',
  },
  {
    code: 'orch_compliance',
    title: '广告合规与法务风险把关',
    summary: '在对外发布与签约前自动协同排查违禁词与合同风险',
  },
  {
    code: 'orch_memory',
    title: '知识库检索与经营记忆',
    summary: '结合企业资料、联网资讯与老板偏好给出贴合门店的建议',
  },
];

/** 按员工配置投影大白话「开箱即用本领」清单 */
export function projectNativeAbilitiesForAgent(input: {
  readonly isOrchestrator: boolean;
  readonly systemPackBindings?: readonly AgentSystemPackBinding[];
  readonly allowedTools?: readonly string[];
}): readonly DossierNativeAbilityDto[] {
  if (input.isOrchestrator) {
    return ORCHESTRATOR_NATIVE_ABILITIES;
  }

  const result: DossierNativeAbilityDto[] = [];
  const seen = new Set<string>();

  for (const binding of input.systemPackBindings ?? []) {
    if (HIDDEN_INFRA_PACKS.has(binding.packCode)) continue;
    // 内容获客官仅通过 sys_overview 窄绑定天气工具时，不误展「经营数据与异常体检」
    if (
      binding.packCode === 'sys_overview' &&
      binding.access === 'TOOL_ALLOWLIST' &&
      binding.allowedToolNames?.every((tool) => tool === 'sys_weather_forecast')
    ) {
      continue;
    }
    const meta = NATIVE_ABILITY_BY_PACK[binding.packCode];
    if (meta && !seen.has(meta.code)) {
      seen.add(meta.code);
      result.push(meta);
    }
  }

  // 兜底：无 systemPackBindings 的自定义员工按内置工具补齐基础本领
  if (result.length === 0) {
    if (input.allowedTools?.includes('kb_search') && NATIVE_ABILITY_BY_PACK.sys_kb) {
      result.push(NATIVE_ABILITY_BY_PACK.sys_kb);
    }
    if (input.allowedTools?.includes('compliance_check') && NATIVE_ABILITY_BY_PACK.sys_compliance) {
      result.push(NATIVE_ABILITY_BY_PACK.sys_compliance);
    }
    if (result.length === 0 && NATIVE_ABILITY_BY_PACK.sys_memory) {
      result.push(NATIVE_ABILITY_BY_PACK.sys_memory);
    }
  }

  return result;
}
