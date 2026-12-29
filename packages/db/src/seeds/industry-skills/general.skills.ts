import type { OfficialIndustrySkillSeedSpec } from './types.js';

/** 综合本地商业与小微经营（general）行业精选技能（3 条） */
export const GENERAL_INDUSTRY_SKILLS: readonly OfficialIndustrySkillSeedSpec[] = [
  {
    industryCode: 'general',
    skillCode: 'ind_gen_7day_coldstart',
    category: 'general',
    title: '小微门店 7 天零粉丝冷启动起盘',
    summary: '专为刚起步的小微门店与工作室定制，7 天串齐门面建档、报价承接、首批内容与老客私域启动',
    content:
      '【执行步骤】\n' +
      '1. 了解门店主营业务、客单价、所在商圈及现有实拍素材情况。\n' +
      '2. 按「第 1-2 天 4 平台信息统一与 AI 搜店建档 → 第 3-4 天企微活码与欢迎语承接 → 第 5-6 天首批避坑干货与实拍发布 → 第 7 天老客入群启动口碑」输出 7 天逐日行动表。\n' +
      '3. 引导老板从第 1 步开始逐项落地，每项均标明预计耗时与零门槛做法。',
    sampleOutputTitle: '小微门店 7 天零粉丝冷启动逐日清单',
    sampleOutputContent:
      '【Day 1-2】补齐高德/点评/小红书门头图与品牌名片，完成 AI 搜店首诊。\n' +
      '【Day 3-4】配置企微承接活码与透明三档报价卡。\n' +
      '【Day 5-7】发出 2 条实拍避坑内容 + 邀请前 20 位老客入企微领小礼遇，跑通首轮复购与转介绍。',
    starterPrompt: '我是刚起步的小微门店/工作室，目前没粉丝也没专门运营，帮我制定一份 7 天零粉丝冷启动落地计划。',
    targetAgentCodes: [],
    requiredSystemPacks: ['sys_geo', 'sys_wecom', 'sys_assets'],
  },
  {
    industryCode: 'general',
    skillCode: 'ind_gen_3tier_quote',
    category: 'sales_conversion',
    title: '非标定制透明三档报价与成单话术',
    summary: '把容易聊丢的非标定制报价拆成“基础/品质/高定”三档清晰对比，消除比价焦虑加速锁单',
    content:
      '【执行步骤】\n' +
      '1. 检索企业知识库读取本店真实服务项、材质/工期差异与收费规则，严禁虚构价格。\n' +
      '2. 将模糊报价重构成一页看懂的「基础实用档 / 性价比主推档 / 专属高定档」对比表，写明包含项、交付周期与修改/售后保障。\n' +
      '3. 配套客户发问「太贵了/急单能做吗/先看看」时的企微温和推进话术。',
    sampleOutputTitle: '非标定制三档透明报价模板与锁单话术',
    sampleOutputContent:
      '【报价发送话术】「您好！根据您的需求帮您整理了三档清晰方案：基础档满足实用刚需，品质档（80% 客户首选）细节更精致，高定档支持全定制加急。您看哪一档更接近您的预算，我把对应实拍案例发您～」',
    starterPrompt: '我们是非标定制服务，每次一报价客户就不回了，帮我把报价重构为透明三档方案并配上企微跟进话术。',
    targetAgentCodes: ['private_skill', 'wecom_basic'],
    requiredSystemPacks: ['sys_kb', 'sys_wecom'],
  },
  {
    industryCode: 'general',
    skillCode: 'ind_gen_cross_promo',
    category: 'customer_followup',
    title: '周边异业联盟零成本互推与老带新',
    summary: '挖掘门店周边客群互补的邻居商家，零广告费设计互推体验券合作方案与老板合作话术',
    content:
      '【执行步骤】\n' +
      '1. 调用地图雷达扫描门店周边 1~3 公里客群高度重合但业务不冲突的潜力合作门店（如花艺 × 摄影/甜品、工作室 × 周边物业/健身房），沉淀入线索池。\n' +
      '2. 设计双赢的「高感知低成本互赠体验券」置换规则与核销统计方式。\n' +
      '3. 输出真诚直白的邻居老板合作破冰话术，并经合规校验确保无霸王条款。',
    sampleOutputTitle: '周边 3 公里异业联盟合作方案与老板破冰话术',
    sampleOutputContent:
      '【邻居老板破冰】「老板您好，我就在咱们商圈隔壁做【品类】，咱俩客户群很像但不冲突！想跟您聊聊零成本互推——您店里老客来我这免费领一份【低成本高感知小礼】，我店里老客也推去您那，咱们互相引流试试？」',
    starterPrompt: '不想花钱买流量，帮我搜一下门店周边 2 公里适合做异业联盟的邻居商家，并准备好合作方案和破冰话术。',
    targetAgentCodes: ['radar'],
    requiredSystemPacks: ['sys_map', 'sys_lead', 'sys_compliance'],
  },
];
