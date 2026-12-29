import type { OfficialIndustrySkillSeedSpec } from './types.js';

/** 本地餐饮行业精选技能（3 条） */
export const LOCAL_FOOD_INDUSTRY_SKILLS: readonly OfficialIndustrySkillSeedSpec[] = [
  {
    industryCode: 'local_food',
    skillCode: 'ind_food_dish_viral',
    category: 'content_growth',
    title: '菜品实拍爆款与上新种草',
    summary: '用门店明档与招牌菜实拍，产出小红书/抖音高食欲爆款种草稿并自动规避食安广告禁词',
    content:
      '【执行步骤】\n' +
      '1. 先从门店素材库挑选清晰的招牌菜特写、明档现炒或包间实景图；了解门店主打菜系、人均区间与所在商圈。\n' +
      '2. 调用追爆工具参考同城美食高互动开头钩子，围绕「商圈 + 人群场景（聚餐/宵夜/工作餐）+ 食材新鲜细节」产出小红书图文与抖音 30 秒口播稿。\n' +
      '3. 必须调用合规检查工具排查「最佳/第一/养生治病/零添加虚标」等餐饮广告红线；成稿外发前弹出确认卡交由老板拍板。',
    sampleOutputTitle: '商圈招牌菜上新种草图文（含合规自检）',
    sampleOutputContent:
      '【小红书标题】在【商圈】带家人吃顿不踩雷的现炒家常菜，这 3 道招牌菜点单率最高！\n' +
      '【正文结构】① 明档现炒锅气实拍切入 → ② 3 道招牌菜口味与不辣/清淡贴心提示 → ③ 包间订座与停车实用攻略。\n' +
      '【合规校验】已剔除绝对化用语与食疗疗效词汇，配图已绑定门店实拍素材。',
    starterPrompt: '结合门店实拍素材，帮我写一篇适合本商圈的招牌菜上新小红书种草稿和抖音短脚本，顺便做合规检查。',
    targetAgentCodes: ['acquisition'],
    requiredSystemPacks: ['sys_assets', 'sys_viral', 'sys_compliance'],
  },
  {
    industryCode: 'local_food',
    skillCode: 'ind_food_groupon_scrm',
    category: 'customer_followup',
    title: '团购防亏转企微与差评挽回',
    summary: '设计团购到店核销转企微沉淀话术与复购钩子，同时提供等位/口味客诉的快速安抚方案',
    content:
      '【执行步骤】\n' +
      '1. 结合企业知识库核对本店团购套餐与加微权益（如当餐小料/次日满减券），避免口头承诺不存在的赠品。\n' +
      '2. 设计「前台核销 10 秒口播 + 活码自动欢迎语 + 次周复购券发放」三段承接话术，并配套等位过长、菜品偏咸等常见客诉的温和安抚模板。\n' +
      '3. 所有活码变更与群发配置均须过合规检查并经确认卡批准后生效。',
    sampleOutputTitle: '团购核销转企微 3 步承接与差评安抚包',
    sampleOutputContent:
      '【前台 10 秒口播】「您好，扫这个门店福利码加一下店长微信，今天这桌直接送您一份现做冰粉，下次周末聚餐还能微信提前免排队订包间～」\n' +
      '【企微欢迎语】自动发送当餐兑礼凭证 + 招牌点单攻略。\n' +
      '【口味客诉安抚】先诚恳致歉 → 立刻协调重做或换菜 → 事后店长微信回访送老客体验礼。',
    starterPrompt: '我们门店团购核销完顾客就走了，帮我设计一套团购转企微沉淀话术，顺便准备好口味和等位差评的挽回模板。',
    targetAgentCodes: ['wecom_basic'],
    requiredSystemPacks: ['sys_wecom', 'sys_compliance'],
  },
  {
    industryCode: 'local_food',
    skillCode: 'ind_food_mealtime_wakeup',
    category: 'customer_followup',
    title: '节气新品与饭点前社群激活',
    summary: '卡准周五晚市、周末午市与二十四节气节点，生成不打扰的饭点前企微社群激活文案',
    content:
      '【执行步骤】\n' +
      '1. 明确本次激活时段（如周五 16:30 晚市预热、周末 10:30 午市订座、或节气时令上新）与门店真实库存/包间规则。\n' +
      '2. 撰写短平快、有食欲画面感的社群通知与 1 对 1 沉默老客轻提醒（严禁夸大疗效与霸王条款），附带清晰的免排队预约入口。\n' +
      '3. 触发企微群发或朋友圈发布前必须经合规校验并弹出确认卡。',
    sampleOutputTitle: '周五 16:30 晚市社群激活与老客轻提醒',
    sampleOutputContent:
      '【社群文案】「家人们周五快乐！今天刚到一批鲜切食材，晚市 6 点后包间只剩 2 间啦～群友今天回复人数即可优先留座，免去门口排长队！」\n' +
      '【老客私信】「张哥好久不见，这周店里上了秋季暖锅新品，周末带家人聚餐随时微信叫我提前留好位置～」',
    starterPrompt: '帮我准备一套周五下午 4 点半发到企微顾客群的晚市激活文案，以及 2 条发给沉默老客的节气新品问候语。',
    targetAgentCodes: ['wecom_basic'],
    requiredSystemPacks: ['sys_wecom', 'sys_compliance'],
  },
];
