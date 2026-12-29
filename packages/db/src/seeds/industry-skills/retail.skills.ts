import type { OfficialIndustrySkillSeedSpec } from './types.js';

/** 零售商超行业精选技能（3 条） */
export const RETAIL_INDUSTRY_SKILLS: readonly OfficialIndustrySkillSeedSpec[] = [
  {
    industryCode: 'retail',
    skillCode: 'ind_retail_offline_seed',
    category: 'content_growth',
    title: '防电商比价实拍种草与成分避坑',
    summary: '用自然光实物细节、配料对比与即买即用体验，打破网购比价困局并产出高转化种草稿',
    content:
      '【执行步骤】\n' +
      '1. 从素材库选取商品自然光实拍、配料/材质细节或试穿试用图，参考追爆工具提炼本地消费者高频选购痛点。\n' +
      '2. 撰写「为什么懂行的人宁愿来店里挑」对比避坑图文，重点讲透验真保障、即买即用、免费调试/搭配等实体独有价值。\n' +
      '3. 必过合规校验，严禁虚构吊牌原价、母婴替代母乳或宠物粮治病等违规宣传。',
    sampleOutputTitle: '防电商比价实物测评种草图文（小红书/抖音）',
    sampleOutputContent:
      '【标题】网上挑花眼怕踩雷？实体店自然光实拍教你 3 步看懂【品类】好坏！\n' +
      '【核心卖点】① 现场摸面料/看批次防伪码 ② 当场试用不合适直接换 ③ 同城急用 1 小时闪送到家。',
    starterPrompt: '顾客总拿网上低价和我们比，帮我结合门店商品实拍写一篇突出实体店验真与服务优势的避坑种草笔记。',
    targetAgentCodes: ['acquisition'],
    requiredSystemPacks: ['sys_assets', 'sys_viral', 'sys_compliance'],
  },
  {
    industryCode: 'retail',
    skillCode: 'ind_retail_member_flash',
    category: 'customer_followup',
    title: '母婴宠物周期复购与闭门会员闪购',
    summary: '围绕纸尿裤/驱虫洗护/换季刚需周期，一键筹备企微老客闭门会员日与定时补货提醒',
    content:
      '【执行步骤】\n' +
      '1. 结合门店实拍素材与当季主推商品，设计「30 分钟预告 → 限时闭门福利 → 断码/限量截单提醒」三段式社群节奏。\n' +
      '2. 针对母婴月龄换码、宠物 15/30/45 天洗护驱虫囤粮周期，输出一对一贴心补货提醒话术。\n' +
      '3. 价格与促销表述必须通过合规检查（严禁虚假划线价），外发前弹出确认卡。',
    sampleOutputTitle: '老客闭门会员日社群 3 段式排期文案',
    sampleOutputContent:
      '【19:30 预告】「今晚 8 点老客闭门福利开抢，精选 5 款换季刚需品，都是新鲜批次现货，群内接龙优先留货～」\n' +
      '【周期提醒】「宝妈您好，宝宝快到换码阶段啦，店里新到一批高透气款，需要先留两包顺路来拿吗？」',
    starterPrompt: '帮我策划一场本周五晚上的企微老客闭门会员闪购，准备好预告、开抢和宠物/母婴周期补货提醒文案。',
    targetAgentCodes: ['wecom_basic'],
    requiredSystemPacks: ['sys_wecom', 'sys_assets', 'sys_compliance'],
  },
  {
    industryCode: 'retail',
    skillCode: 'ind_retail_gift_lifecycle',
    category: 'customer_followup',
    title: '节庆礼赠与周边企采大单拓客',
    summary: '扫描门店周边写字楼与企业商机，生成 3 档礼盒团购方案与行政破冰邀约话术',
    content:
      '【执行步骤】\n' +
      '1. 调用地图雷达扫描门店周边 3~5 公里写字楼、产业园与目标企业名单，高意向线索一键沉淀入线索池。\n' +
      '2. 围绕中秋/春节/企业福利节点，设计「200 元实用档 / 500 元体面档 / 1000 元定制档」三档方案，突出免费试品、定制贺卡与正规发票。\n' +
      '3. 产出行政/采购破冰话术并通过合规校验（酒茶类严禁违规功效与未成年人导向）。',
    sampleOutputTitle: '周边企业节庆福利团购三档方案与破冰话术',
    sampleOutputContent:
      '【周边商机】已定位附近 3 公里内科技园、律所与商会等潜在企采单位。\n' +
      '【破冰话术】「您好，我们是附近【门店名】，专门为周边企业提供节庆员工福利与客户茶礼定制，支持免费送样试品和开具正规发票，发您一份三档预算清单参考？」',
    starterPrompt: '节庆快到了，帮我搜一下门店周边 3 公里的企业线索，并准备一份三档预算的礼盒企采方案和破冰话术。',
    targetAgentCodes: ['radar'],
    requiredSystemPacks: ['sys_map', 'sys_lead', 'sys_compliance'],
  },
];
