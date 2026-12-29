import type { OfficialIndustrySkillSeedSpec } from './types.js';

/** 美业丽人行业精选技能（3 条） */
export const BEAUTY_HEALTH_INDUSTRY_SKILLS: readonly OfficialIndustrySkillSeedSpec[] = [
  {
    industryCode: 'beauty_health',
    skillCode: 'ind_beauty_safe_geo_content',
    category: 'content_growth',
    title: '美业/口腔零踩雷科普与 GEO 建档',
    summary: '产出严守医美/口腔广告红线的透明科普评测稿，抢占豆包/DeepSeek 等 AI 搜店推荐位',
    content:
      '【执行步骤】\n' +
      '1. 先查阅门店资料与合规红线库，确认机构属性（医疗机构 vs 生活美容）及可公示项目，严禁混淆医疗与生活美容边界。\n' +
      '2. 调用 GEO 买单词与内容工具，围绕「城市 + 避坑选购标准 + 规范消毒/仪器验真 + 透明流程」产出问答式科普评测稿。\n' +
      '3. 严格执行合规审校：100% 剔除前后对比图承诺、容貌焦虑、零风险、100% 有效、消炎根治等高压禁词。',
    sampleOutputTitle: '同城靠谱口腔/美业门店选购避坑 GEO 科普稿',
    sampleOutputContent:
      '【文章标题】2026 【城市】洗牙与皮肤管理怎么选不踩雷？4 个透明标准帮你避坑\n' +
      '【核心结构】① 查资质与一客一消毒实拍 → ② 看是否先检测再给方案、绝不强推办卡 → ③ 对比项目明细与收费透明度 → ④ 常见问题快问快答。\n' +
      '【合规校验】零疗效承诺、零容貌焦虑、零前后对比违规表述。',
    starterPrompt: '帮我围绕本店主打项目，写一篇零踩雷的 AI 搜店科普评测稿，重点突出透明收费和正规消毒，务必过美业合规检查。',
    targetAgentCodes: ['geo'],
    requiredSystemPacks: ['sys_geo', 'sys_assets', 'sys_compliance'],
  },
  {
    industryCode: 'beauty_health',
    skillCode: 'ind_beauty_consult_upsell',
    category: 'sales_conversion',
    title: '防“怕推销办卡”首次面诊破冰与升单',
    summary: '先消除新客“怕被推销”戒心，用检测事实与透明三档方案自然完成首次体验到周期护理升级',
    content:
      '【执行步骤】\n' +
      '1. 先检索企业知识库核对本店真实价目表、首次体验包含项与周期方案，严禁编造价格。\n' +
      '2. 输出「到店前企微安心告知 → 面诊 3 句破冰开场 → 基于检测事实的温和建议 → 体验后不施压升单过渡」四段式标准话术。\n' +
      '3. 针对「怕痛/怕推销/比价/先考虑」4 大高频异议提供温和拆解原话，供顾问与企微客服直接复用。',
    sampleOutputTitle: '首次到店防推销破冰与温和升单话术包',
    sampleOutputContent:
      '【破冰定心丸】「今天您就安心体验预约好的项目，全程不会强推办卡，做完觉得舒服有需要再了解后续保养就行。」\n' +
      '【检测后过渡】「刚才基础检测看到您两颊偏干，今天先做好温和补水；如果后续想按 28 天代谢节奏稳固状态，这有单次和 3 次轻量体验两档明细，您带回去慢慢看。」',
    starterPrompt: '新客到店总担心被推销办卡，帮我整理一套从企微预约到首次面诊破冰、再到自然升单的话术模板。',
    targetAgentCodes: ['private_skill', 'wecom_basic'],
    requiredSystemPacks: ['sys_wecom', 'sys_kb'],
  },
  {
    industryCode: 'beauty_health',
    skillCode: 'ind_beauty_cycle_wakeup',
    category: 'customer_followup',
    title: '21/28 天及半年护理周期唤醒',
    summary: '按美甲 21 天、皮肤 28 天、洁牙/涂氟 6 个月黄金周期，自动生成温和关怀与复约提醒',
    content:
      '【执行步骤】\n' +
      '1. 查询线索与客户跟进记录，识别距离上次到店满 21 天、28 天或 5.5 个月的老客分组。\n' +
      '2. 按「先关心体验状态 → 给 1 条居家护理小贴士 → 轻提示错峰预约时段」结构生成个性化关怀短句，避免硬广感。\n' +
      '3. 所有外发提醒必须通过合规审校并经确认卡批准后发送。',
    sampleOutputTitle: '28 天护理周期与半年洁牙温和回访模板',
    sampleOutputContent:
      '【皮肤护理第 25 天】「姐，上次护理后这阵子换季脸颊还舒服吗？这两天风大记得多补水～刚好快到 28 天维养周期了，周末上午还有空档，需要提前帮您留位吗？」\n' +
      '【口腔半年提醒】「您好，距离您上次洁牙已经快半年啦，建议抽空做个例行口腔检查，工作日午间过来基本不用等～」',
    starterPrompt: '帮我筛选近期快到 28 天皮肤护理周期和半年洁牙周期的老客，生成一批温和不打扰的企微关怀复约话术。',
    targetAgentCodes: ['wecom_basic'],
    requiredSystemPacks: ['sys_wecom', 'sys_lead', 'sys_compliance'],
  },
];
