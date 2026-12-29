import type { OfficialIndustrySkillSeedSpec } from './types.js';

/** 教育培训行业精选技能（3 条） */
export const EDUCATION_INDUSTRY_SKILLS: readonly OfficialIndustrySkillSeedSpec[] = [
  {
    industryCode: 'education',
    skillCode: 'ind_edu_trial_magnet',
    category: 'content_growth',
    title: '真题测评包与体验课合规引流',
    summary: '用高价值真题/考纲/能力测评包替代生硬卖课，产出零违规的招生引流图文与短视频脚本',
    content:
      '【执行步骤】\n' +
      '1. 结合校区实拍素材与追爆样本，设计「最新考纲变化/高频错题集/年龄段能力自测表」免费引流资料包。\n' +
      '2. 撰写小红书/抖音/视频号招生笔记与脚本，以解决具体学习卡点为核心，引导评论/私信领资料并预约 1 对 1 基础测评。\n' +
      '3. 严格调用合规工具排查「包过/提分率/保录取/名校押题/教育焦虑」等教培高压红线。',
    sampleOutputTitle: '免费真题测评包招生引流笔记（合规版）',
    sampleOutputContent:
      '【标题】2026 在职备考每天只有 1 小时？这份 30 天通关打卡表帮你少走弯路！\n' +
      '【钩子】整理了最新考纲重点与高频易错题集，私信回复「打卡」即可免费领取，还能约一次 15 分钟基础水平测评。',
    starterPrompt: '帮我设计一个免费学习资料包作为引流钩子，写一篇零违规的小红书和抖音招生引流内容。',
    targetAgentCodes: ['acquisition'],
    requiredSystemPacks: ['sys_viral', 'sys_assets', 'sys_compliance'],
  },
  {
    industryCode: 'education',
    skillCode: 'ind_edu_trial_48h_close',
    category: 'sales_conversion',
    title: '试听后 48h 黄金关单与家长异议',
    summary: '把试听课观察转化为可视化能力反馈，在 48 小时黄金窗口内温和化解价格与时间异议促成报名',
    content:
      '【执行步骤】\n' +
      '1. 读取线索档案、企业知识库班型价目与历史偏好记忆，严禁编造优惠或做包过承诺。\n' +
      '2. 输出「试听后 2 小时课堂亮点反馈 → 第 24 小时个性化学习路径图 → 第 48 小时温和定班邀约」三步跟进话术。\n' +
      '3. 针对「太贵/再商量/没时间/怕坚持不下来」提供顾问式专业回应原话。',
    sampleOutputTitle: '试听后 48 小时黄金关单三步反馈模板',
    sampleOutputContent:
      '【2 小时反馈】「妈妈您好，今天试听课观察到孩子专注力和模仿力都很棒，尤其在【具体环节】表现很主动，但在【具体弱项】还需要系统练一练。」\n' +
      '【24 小时规划】附上一页清晰的阶段学习路径与每周时间安排建议，降低家长决策压力。',
    starterPrompt: '有几位家长刚带孩子上完试听课说回去商量，帮我整理一套试听后 48 小时跟进反馈和异议化解话术。',
    targetAgentCodes: ['private_skill'],
    requiredSystemPacks: ['sys_lead', 'sys_kb', 'sys_memory'],
  },
  {
    industryCode: 'education',
    skillCode: 'ind_edu_renewal_referral',
    category: 'customer_followup',
    title: '期中成果外化与续费老带新裂变',
    summary: '把学员阶段进步做成家长愿意转发的成长简报，借期中成果自然撬动续费与亲友拼班',
    content:
      '【执行步骤】\n' +
      '1. 结合校区课堂实拍素材，为在读学员设计「阶段进步对比 + 老师专属评语 + 下阶段提升重点」一页式成长简报模板。\n' +
      '2. 撰写期中公开课/作品展邀请函、早鸟续费通知与「好友同行体验」零压迫感老带新分享文案。\n' +
      '3. 外发前必过合规检查（严禁虚构原价与承诺提分），并弹出确认卡。',
    sampleOutputTitle: '期中成长简报与老带新拼班邀请文案',
    sampleOutputContent:
      '【成长反馈】「这半个学期孩子一共完成了 12 节核心课，从刚开始不敢开口到现在能完整展示作品，进步特别明显！」\n' +
      '【老带新邀约】「下周六上午是班级开放日，欢迎带上好朋友一起来体验课堂氛围，同行还享有校区当期拼班礼遇～」',
    starterPrompt: '马上到春季期中了，帮我准备一套学员阶段成长反馈文案，以及带动续费和老带新拼班的企微话术。',
    targetAgentCodes: ['wecom_basic'],
    requiredSystemPacks: ['sys_wecom', 'sys_assets', 'sys_compliance'],
  },
];
