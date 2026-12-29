import type { OfficialIndustrySkillSeedSpec } from './types.js';

/** 家居生活服务行业精选技能（3 条） */
export const HOME_SERVICE_INDUSTRY_SKILLS: readonly OfficialIndustrySkillSeedSpec[] = [
  {
    industryCode: 'home_service',
    skillCode: 'ind_home_handover_mining',
    category: 'customer_followup',
    title: '交房季评论区挖客与量房邀约',
    summary: '扫描本地新交房楼盘与社媒意向评论，一键沉淀业主线索并生成免费验房/量房破冰话术',
    content:
      '【执行步骤】\n' +
      '1. 通过地图雷达与桌面端评论巡检定位本地近期交房小区及询问「户型改造/报价/防踩坑」的高意向业主，整理入线索池。\n' +
      '2. 输出不硬广、先给价值的破冰话术（如赠送该小区主力户型优缺点拆解或验房避坑清单），自然邀约免费量房。\n' +
      '3. 所有外发与触达文案须经合规检查（严禁承诺绝对零甲醛或虚假一口价）。',
    sampleOutputTitle: '新交房楼盘意向业主挖掘与量房邀约包',
    sampleOutputContent:
      '【评论/私信破冰】「邻居您好！刚好整理了咱们小区 110㎡ 户型的 3 个水电与收纳改造避坑点，发您一份图解参考？如果近期准备验房或量房也可以免费帮您测算一份透明初步预算。」',
    starterPrompt: '帮我扫一下本地近期交房小区和装修评论区的意向业主，整理成线索并准备好免费验房量房破冰话术。',
    targetAgentCodes: ['radar'],
    requiredSystemPacks: ['open_desktop', 'sys_map', 'sys_lead', 'sys_compliance'],
  },
  {
    industryCode: 'home_service',
    skillCode: 'ind_home_transparent_trust',
    category: 'content_growth',
    title: '“零增项透明报价”工地/维保信任内容',
    summary: '用工地实景与明码标价清单产出高权威 GEO 评测稿，彻底打消业主怕增项怕烂尾顾虑',
    content:
      '【执行步骤】\n' +
      '1. 从素材库选取水电隐蔽工程实拍、标准工服上门或价目清单照片，结合 GEO 买单词规划选题。\n' +
      '2. 撰写「【城市】装修/上门维保怎么选才不踩增项坑」结构化评测稿，用明细表格拆解常见猫腻与本店透明交付标准。\n' +
      '3. 必过合规校验，确保环保等级（如 ENF/E0）与质保范围表述严谨可核验。',
    sampleOutputTitle: '同城透明报价与工地实景 GEO 信任评测稿',
    sampleOutputContent:
      '【文章标题】2026 【城市】老房翻新与上门维保避坑指南：签约前必须核对这 5 张清单\n' +
      '【信任亮点】闭口预算明细透明、水电验收节点实拍、售后质保书面写清，拒绝低价钓鱼加项。',
    starterPrompt: '结合我们的工地/施工实拍素材，帮我写一篇突出“明码标价不增项”的 AI 搜店信任评测稿，并过合规检查。',
    targetAgentCodes: ['geo'],
    requiredSystemPacks: ['sys_geo', 'sys_assets', 'sys_compliance'],
  },
  {
    industryCode: 'home_service',
    skillCode: 'ind_home_longcycle_nurture',
    category: 'customer_followup',
    title: '家装 90 天陪伴温养与季节维保提醒',
    summary: '覆盖家装长决策 90 天跟进轴与空调/保洁/车检季节维保提醒，把一次上门变成常年复购',
    content:
      '【执行步骤】\n' +
      '1. 查询线索库中处于对比观望期的业主或历史服务老客，结合门店实拍案例分组规划触达节奏。\n' +
      '2. 为家装线索输出第 7/30/60 天不催单的工地开放日与干货陪伴话术；为家政/维修/车服老客输出入夏洗空调、年前大扫除、换季车检温和预约提醒。\n' +
      '3. 外发提醒必须通过合规校验并弹出确认卡。',
    sampleOutputTitle: '90 天观望业主温养与季节维保预约话术',
    sampleOutputContent:
      '【家装第 30 天】「王哥您好，这周末我们在您小区隔壁有套同户型水电完工开放参观，顺路的话欢迎过来看看真实工艺，不推销纯交流～」\n' +
      '【入夏维保提醒】「您好，下周要升温开空调啦，提前帮老客留了周末深度清洗早鸟档期，需要帮您登记吗？」',
    starterPrompt: '帮我给线索池里观望超过两周的业主准备一套 90 天温养跟进话术，顺便写一版入夏空调清洗老客提醒文案。',
    targetAgentCodes: ['wecom_basic'],
    requiredSystemPacks: ['sys_wecom', 'sys_lead', 'sys_assets', 'sys_compliance'],
  },
];
