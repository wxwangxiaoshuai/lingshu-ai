import type { OfficialIndustrySkillSeedSpec } from './types.js';

/** 文旅休闲行业精选技能（3 条） */
export const CULTURE_TOURISM_INDUSTRY_SKILLS: readonly OfficialIndustrySkillSeedSpec[] = [
  {
    industryCode: 'culture_tourism',
    skillCode: 'ind_ct_vibe_guide_viral',
    category: 'content_growth',
    title: '在地攻略与氛围感视觉爆款创作',
    summary: '用实景氛围大片与“本地人私藏错峰路线”产出高收藏种草笔记，自然拉动周末与假期预订',
    content:
      '【执行步骤】\n' +
      '1. 从素材库筛选民宿/营地/场馆真实实景照片与视频，参考追爆工具提炼「城市周边 1 小时逃离计划」「亲子/宠物友好」等高点击钩子。\n' +
      '2. 撰写带交通耗时、停车充电、必拍机位与一日轻松行程表的小红书图文与抖音脚本，严禁网图照骗与虚假房态。\n' +
      '3. 必过合规检查（明确退改规则，健身类严禁承诺几天瘦几斤）。',
    sampleOutputTitle: '周末 1 小时逃离计划 · 在地错峰攻略种草稿',
    sampleOutputContent:
      '【标题】离市区 1 小时！周末带娃/闺蜜放松的宝藏实景地，附不踩雷错峰一日攻略\n' +
      '【内容结构】自驾停车与充电指引 + 实景房型/场地亮点 + 周边地道美食清单 + 提前锁档小贴士。',
    starterPrompt: '结合门店实景素材，帮我写一篇“周末周边 1 小时轻松出游攻略”小红书种草笔记和抖音短脚本。',
    targetAgentCodes: ['acquisition'],
    requiredSystemPacks: ['sys_assets', 'sys_viral', 'sys_compliance'],
  },
  {
    industryCode: 'culture_tourism',
    skillCode: 'ind_ct_ota_to_direct',
    category: 'customer_followup',
    title: 'OTA 高佣客转企微零佣金直订 SOP',
    summary: '用在地美食攻略和管家贴心服务把平台客人沉淀到企微，复购与转介绍直订省下高额佣金',
    content:
      '【执行步骤】\n' +
      '1. 设计「入住前加管家企微发错峰攻略 → 在店贴心关怀 → 离店 24 小时回访送老客/亲友直订礼遇」三步承接话术。\n' +
      '2. 明确直订专属价值（如优先协调心仪房型/延时退房/欢迎果盘，均以门店实际规则为准），避免在平台端违规引流。\n' +
      '3. 配置欢迎语与回访群发前须过合规校验并弹出确认卡。',
    sampleOutputTitle: 'OTA 入住客转企微直订三步管家话术',
    sampleOutputContent:
      '【欢迎语】「欢迎入住！这是管家为您整理的《周边本地人私藏美食与错峰游玩清单》，在店需要加枕头、约接送随时找我～」\n' +
      '【离店回访】「感谢光临！您和亲友下次直接找管家预订可享老客专属礼遇，工作日错峰出游房态更宽松哦。」',
    starterPrompt: '平台抽佣太高了，帮我设计一套客人入住后加企微、离店后引导复购和亲友直订的完整管家话术。',
    targetAgentCodes: ['wecom_basic'],
    requiredSystemPacks: ['sys_wecom', 'sys_compliance'],
  },
  {
    industryCode: 'culture_tourism',
    skillCode: 'ind_ct_offpeak_b2b',
    category: 'customer_followup',
    title: '淡季企业团建与研学包场大单拓客',
    summary: '填补周二至周四淡季空房与空场，扫描周边企业与机构商机并生成一站式包场团建方案',
    content:
      '【执行步骤】\n' +
      '1. 调用地图雷达扫描周边 20~50 公里内的科技园区、中大型企业与培训机构，高意向线索入线索池。\n' +
      '2. 设计「周中错峰包栋/草坪团建/会议度假」一站式省心方案（含场地、餐饮、交通与正规发票），突出比周末高性价比。\n' +
      '3. 生成面向企业 HR/行政的简洁破冰话术并通过合规检查。',
    sampleOutputTitle: '周中淡季企业团建包场方案与 HR 破冰话术',
    sampleOutputContent:
      '【破冰话术】「您好！我们是距离园区 50 分钟车程的【品牌名】，专门承接 20-80 人周中错峰团建与季度复盘会，场地+餐饮+住宿一站式配齐且支持专票，发您一份精选行程方案参考？」',
    starterPrompt: '工作日空房和空场太多了，帮我搜一批周边可能办团建的企业线索，并生成一份周中包场团建方案和行政破冰话术。',
    targetAgentCodes: ['radar'],
    requiredSystemPacks: ['sys_map', 'sys_lead', 'sys_compliance'],
  },
];
