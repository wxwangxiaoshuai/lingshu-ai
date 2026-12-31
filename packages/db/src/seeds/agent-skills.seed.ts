import { defaultSkillPreparation } from './skill-preparation-defaults.js';
import {
  IdFactory,
  PLATFORM_TENANT_ID,
  type AgentSkillId,
  type SkillCategory,
  type SystemCapabilityPackCode,
  type UserId,
} from '@lingshu/shared';
import { withTenantTransaction, type LingShuDb } from '../client.js';
import { agentSkillRepository, type AgentSkillRow } from '../repositories/agent-skill.repo.js';
import {
  OFFICIAL_INDUSTRY_SKILL_SEEDS,
  type OfficialIndustrySkillSeedSpec,
} from './industry-skills/index.js';

export { OFFICIAL_INDUSTRY_SKILL_SEEDS, type OfficialIndustrySkillSeedSpec };

export const SYSTEM_SKILL_SEED_ACTOR_ID = 'usr_system_skill_seed' as UserId;

export interface OfficialSkillSeedSpec {
  readonly skillCode: string;
  readonly category: SkillCategory;
  readonly title: string;
  readonly summary: string;
  readonly content: string;
  readonly sampleOutputTitle: string;
  readonly sampleOutputContent: string;
  readonly starterPrompt: string;
  readonly requiredSystemPacks?: readonly SystemCapabilityPackCode[];
  readonly requiredTools?: readonly string[];
}

/** 入口级隐藏官方员工对应的 6 个占位技能（老库纯系统种子平滑置为停用，新库不默认启用） */
export const HIDDEN_OFFICIAL_SKILL_CODES: readonly string[] = [
  'live_script_flow',
  'live_realtime_qa',
  'live_conversion_prompt',
  'voice_callback_plan',
  'voice_call_outline',
  'voice_result_digest',
];

/** 907 退役的 3 个体验员工旧技能 + 9 个被新版命名替换的旧占位技能（老库纯系统种子平滑软删） */
export const RETIRED_OFFICIAL_SKILL_CODES: readonly string[] = [
  'trial_lead_diagnosis',
  'trial_viral_breakdown',
  'trial_growth_preview',
  'wecom_issue_triage',
  'wecom_followup_summary',
  'radar_intent_detect',
  'radar_reply_suggest',
  'radar_demand_summary',
  'sales_deal_review',
  'bi_store_benchmark',
  'bi_trend_analysis',
  'bi_weekly_review',
];

/**
 * 8 位正式数字员工对应的官方生产级技能种子（26 个 907 重写通用技能 + 3 个法务官保留技能 = 29 个启用态技能）
 * 严格零伪造外部连接器（requiredConnectors 恒为空），按需声明真实 requiredSystemPacks 供 skill_load 自动联动解锁。
 */
export const OFFICIAL_AGENT_SKILL_SEEDS: readonly OfficialSkillSeedSpec[] = [
  // 1. AI 经营总管家（orchestrator，3 个）
  {
    skillCode: 'orch_goal_breakdown',
    category: 'general',
    title: '经营目标拆解',
    summary: '把老板的一句营收或新客目标，结合真实门店数据拆解为分周、分岗位的落地行动计划',
    content:
      '【执行步骤】\n' +
      '1. 先调用经营概览与线索漏斗工具了解门店近期基线，若冷启动暂无数据则如实告知并按合理经验值起盘，严禁编造历史数据。\n' +
      '2. 根据老板目标（营收/新客/到店核销）倒推所需曝光、有效咨询与到店单量，明确每周里程碑。\n' +
      '3. 将动作明确分配给获客官（内容与追爆）、GEO 专员（AI 搜店）、全域拓客雷达（地图与评论挖客）、企微私域管家（活码与唤醒）和 AI 销冠教练（话术复制），并询问是否立刻派发第一步任务。',
    sampleOutputTitle: '本月新增 80 组有效客户分周落地计划',
    sampleOutputContent:
      '【目标倒推】本月目标新增有效咨询 80 组、到店成交 24 单（按 30% 到店率测算）\n' +
      '【第 1 周·起盘】获客官拆解 2 条同城高互动爆款并搭配门店实拍成稿；GEO 专员完成 AI 搜店首诊并补齐品牌名片页。\n' +
      '【第 2-3 周·拓客承接】全域拓客雷达扫描同城意向评论与周边地图商机入线索池；企微私域管家配置分渠道活码并开启 24 小时接待。\n' +
      '【第 4 周·复盘复制】AI 销冠教练萃取高转化聊单话术沉淀给全员；经营分析大脑输出月度渠道投产比复盘。',
    starterPrompt: '帮我把本月门店新增 80 组高意向客户的目标，结合现状拆解成每周具体动作和各数字员工的分工计划。',
    requiredSystemPacks: ['sys_overview', 'sys_lead'],
  },
  {
    skillCode: 'orch_cross_role_dispatch',
    category: 'general',
    title: '跨岗活动闭环编排',
    summary: '一键串联「内容出稿 → 合规审校 → 企微承接话术」多岗协作，并用规划白板全程跟踪进度',
    content:
      '【执行步骤】\n' +
      '1. 识别活动主目标、时间节点与核心优惠事实（先查企业知识库与素材库，不编造价格与规则）。\n' +
      '2. 建立清晰的分步协作清单：先委派获客官产出多平台图文与实拍搭配，再由 AI 法务官审校广告法与平台禁忌词，定稿后交企微私域管家生成欢迎语、问答与老客唤醒话术。\n' +
      '3. 所有对外发布、活码变更或群发动作必须标明人工拍板节点，参数齐全直接弹出交互确认卡。',
    sampleOutputTitle: '周末店庆活动跨岗闭环协同方案',
    sampleOutputContent:
      '【协同链路】\n' +
      '步骤 1（获客官）：结合门店实拍素材起草小红书种草稿、抖音短脚本与朋友圈海报文案。\n' +
      '步骤 2（AI 法务官）：逐句核查价格对比与极限词风险，输出可直接发布的合规改写版。\n' +
      '步骤 3（企微私域管家）：同步活动规则到客服问答，生成专属活动活码欢迎语与沉默老客唤醒短句。\n' +
      '【拍板节点】成稿外发与老客唤醒发送前，均会在工作台弹出确认卡由您一键批准。',
    starterPrompt: '门店周末要做周年庆引流活动，帮我安排获客官出稿、法务官审核，再让企微私域管家准备好承接活码和唤醒话术。',
    requiredSystemPacks: ['sys_compliance', 'sys_nav'],
  },
  {
    skillCode: 'orch_daily_briefing',
    category: 'business_analytics',
    title: '1 分钟老板早晚报',
    summary: '汇总今日真实线索、待拍板审批与异常预警，1 分钟看懂生意重点，支持设定时自动推送',
    content:
      '【执行步骤】\n' +
      '1. 先调用经营概览与待办审批只读工具拉取真实数据；无数据的板块明确标注「数据接入中」，严禁捏造数字。\n' +
      '2. 按「今日核心数据—待您拍板—异常提醒—建议优先动作」四段输出，全文控制在 30 秒~1 分钟读完。\n' +
      '3. 若老板希望每天固定时间自动收到简报，调用定时托管工具弹出确认卡完成配置。',
    sampleOutputTitle: '今日门店经营早报（1 分钟速览）',
    sampleOutputContent:
      '【今日核心】新增有效咨询 14 组，其中高意向 6 组，已预约到店 5 组。\n' +
      '【待您拍板】待审批中心有 2 条内容待确认（1 条同城种草稿、1 批沉默老客唤醒群发），点开即可原位批准。\n' +
      '【异常提醒】近 3 天工作日午后预约量偏低，建议安排获客官补发 1 条工作日错峰福利笔记。\n' +
      '【定时托管】如需每天早 9 点自动推送这份简报，回复“帮我设为每日早报”即可一键开启。',
    starterPrompt: '帮我拉取今天最新的线索、待审批和经营动态，整理一份 1 分钟老板简报。',
    requiredSystemPacks: ['sys_overview', 'sys_approval', 'sys_routine'],
  },

  // 2. 获客官（acquisition，4 个）
  {
    skillCode: 'acq_viral_clone',
    category: 'content_growth',
    title: '同城爆款拆解仿写',
    summary: '搜索同城高互动爆款，拆解开头钩子与结构，并结合本店实拍素材直接改写出多平台合规成稿',
    content:
      '【执行步骤】\n' +
      '1. 先调用素材库查询门店已通过体检的实拍图片/视频，再通过桌面端爆款搜索或追爆雷达检索同城高互动样本。\n' +
      '2. 拆解对标爆款的「前 3 秒痛点钩子—中段信任细节—结尾行动引导」，提炼可复制公式而非生硬抄袭。\n' +
      '3. 调用追爆拆解与成稿工具结合本店真实卖点产出小红书/抖音/视频号成稿，完成后必过合规检查；若商家要求直接发布或入排期，参数齐全直接弹出确认卡。',
    sampleOutputTitle: '同城高互动爆款拆解与本店改写稿',
    sampleOutputContent:
      '【爆款公式】反常识痛点提问（前 3 秒留人）+ 3 个店内实景细节镜头 + 评论区置顶预约福利。\n' +
      '【标题备选】\n' +
      '1. 附近老客宁愿多走两条街也来我们店，看完这 3 个细节就懂了\n' +
      '2. 周末不想踩雷的看过来，实拍透明流程一次讲清\n' +
      '【已配实拍】已匹配门店环境图与服务特写共 3 张，合规检查通过，确认后即可提交发布。',
    starterPrompt: '帮我搜一下同城最近高互动的爆款内容，拆解结构后结合我们门店的实拍素材改写一篇小红书种草稿。',
    requiredSystemPacks: ['sys_viral', 'sys_assets', 'open_desktop', 'open_web', 'sys_compliance'],
  },
  {
    skillCode: 'acq_campaign_plan',
    category: 'content_growth',
    title: '门店引流活动策划',
    summary: '针对工作日错峰、节假日或新品上新，设计低门槛钩子品与线上线下核销闭环方案',
    content:
      '【执行步骤】\n' +
      '1. 先检索企业知识库与素材库了解门店主推项目、常规客单与可用实拍，严禁编造未经确认的折扣底价。\n' +
      '2. 按「目标人群—低门槛引流钩子—到店升单/复购设计—3 天传播节奏」给出可落地策划案。\n' +
      '3. 同步给出对应的社媒预热文案初稿与合规自检结果，并提示可直接移交企微私域管家承接核销。',
    sampleOutputTitle: '工作日错峰引流活动落地方案',
    sampleOutputContent:
      '【活动主题】周中轻享计划 · 午后专享体验\n' +
      '【引流钩子】精选高频体验项目设置周二至周四 14:00-17:00 限时体验权益（具体价格以门店确认价目表为准）。\n' +
      '【传播节奏】周一发痛点图文预热 → 周三晒门店实拍与老客真实反馈 → 周五提醒下周空档预约。\n' +
      '【核销承接】到店核销后引导添加企微，赠送次月复购礼券，沉淀长期私域客群。',
    starterPrompt: '帮我策划一个适合下周工作日错峰引流的门店活动方案，包含引流钩子、核销承接和传播节奏。',
    requiredSystemPacks: ['sys_assets', 'sys_compliance', 'sys_viral'],
  },
  {
    skillCode: 'acq_promo_copy',
    category: 'content_growth',
    title: '多平台合规种草稿',
    summary: '优先搭配本店真实实拍图（或按需补图），一键产出适配小红书、抖音、朋友圈的合规种草成稿',
    content:
      '【执行步骤】\n' +
      '1. 先查知识库核实门店核心卖点与地址，再调素材库挑选已通过合规体检的实拍图；若确实缺配图且商家需要，可按需解锁配图能力。\n' +
      '2. 输出 3 组场景化标题备选 + 适配目标平台语感的正文（口语真实、少官话），结尾带自然评论/私信引导。\n' +
      '3. 成稿后调用合规检查排除广告法绝对化用语、医疗功效暗示与导流敏感词，如命中风险自动给出合规改写版。',
    sampleOutputTitle: '小红书 & 朋友圈双平台合规种草稿',
    sampleOutputContent:
      '【小红书标题备选】\n' +
      '1. 写字楼旁边的宝藏小店，午休 45 分钟轻松焕新\n' +
      '2. 附近居民常去的回头客小店，流程透明不推销\n' +
      '【朋友圈精简版】周中不想人挤人？这周二到周四下午还有少量预约空档，老规矩明码标价、无隐形消费，想来的朋友直接留言或私聊预留位置～\n' +
      '【合规核验】已排除极限词与夸大疗效表述，可直接复制或确认排期。',
    starterPrompt: '请结合我们门店主打项目和素材库实拍图，帮我写一篇自然不硬广的小红书种草稿和一条朋友圈文案，并做合规检查。',
    requiredSystemPacks: ['sys_assets', 'open_media', 'sys_compliance'],
  },
  {
    skillCode: 'acq_invite_script',
    category: 'content_growth',
    title: '私信与老客邀约短句',
    summary: '针对评论区私信新客与沉睡老客，输出 60 字内高回复率短话术，结尾自带二选一时间推进到店',
    content:
      '【执行步骤】\n' +
      '1. 先从知识库确认门店位置、核心体验时长与当前有效活动，绝不杜撰优惠。\n' +
      '2. 按「新客私信首响」「已问价未回复」「沉睡老客回访」三类各输出 2 条可直接复制的短句，单条控制在 60 字以内。\n' +
      '3. 每条结尾必须设计轻量化二选一提问（如“工作日晚上还是周末更方便”），并通过合规检查杜绝平台封号敏感词。',
    sampleOutputTitle: '私信新客 & 老客回访高回复率短句包',
    sampleOutputContent:
      '【新客私信】您好呀，刚看到您关注我们的主打体验～全程约 45 分钟、明码标价。您平时工作日晚上还是周末更方便？帮您看下空档。\n' +
      '【问价追问】您好，刚给您整理了常见项目参考清单。第一次来建议先体验单次看看效果，这周四还是周六方便过来坐坐？\n' +
      '【老客回访】好久不见！最近店里上了当季新体验，给老朋友留了优先预约名额，这周末有空顺路过来体验下吗？',
    starterPrompt: '帮我写一套 60 字以内、结尾带二选一时间提问的新客私信和沉睡老客到店邀约话术。',
    requiredSystemPacks: ['sys_compliance'],
  },

  // 3. GEO 专员（geo，5 个）
  {
    skillCode: 'geo_ai_diagnosis',
    category: 'content_growth',
    title: 'AI 搜店首诊与竞品拆解',
    summary: '在豆包、DeepSeek、腾讯元宝模拟真实买单提问，诊断品牌提及率并一体生成预览名片页',
    content:
      '【执行步骤】\n' +
      '1. 先读取经营画像、门店资料与知识库事实；若缺少核心 3 要素（店名/主营/城市），先用一句话请老板补全，严禁编造。\n' +
      '2. 调用 AI 搜店冷启动诊断或真探针工具采集豆包/DeepSeek/腾讯元宝的真实提及率与竞品引用信源。\n' +
      '3. 输出大白话诊断结论（当前提及率、主要失分词、竞品为什么被推荐），并直接推进预览名片页上线或失分词纠偏稿。',
    sampleOutputTitle: 'AI 搜店首诊体检报告',
    sampleOutputContent:
      '【核心结论】3 个高意向买单问题中当前被推荐 0 次，主要原因是主流 AI 引擎缺少门店结构化权威介绍与客观对比文章。\n' +
      '【竞品优势】周边排名靠前的同行在知乎、公众号与本地地图上均保留了清晰价目区间与服务流程说明。\n' +
      '【下一步建议】预览品牌名片页已起草完成，建议先确认上线名片页，再针对首条失分词产出 1 篇客观对比问答稿。',
    starterPrompt: '帮我测一下在豆包、DeepSeek 和腾讯元宝里搜我们门店的核心业务，AI 会不会推荐我们？',
    requiredSystemPacks: ['sys_geo', 'open_desktop'],
  },
  {
    skillCode: 'geo_anchor_page_architect',
    category: 'content_growth',
    title: '官方品牌名片页保鲜',
    summary: '零编造沉淀门店地址、营业时间、核心项目与常见问题为结构化官方名片页，经审批上线',
    content:
      '【执行步骤】\n' +
      '1. 严格从知识库、门店档案、素材库（只读选图）及老板确认事实中提取信息，绝不臆造价格、资质、荣誉或地址。\n' +
      '2. 调用名片页起草工具生成面向 AI 搜索引擎清晰易读的门店事实页，同步调用合规检查确保零违禁表述。\n' +
      '3. 上线或更新前直接弹出确认卡由老板/店长核对关键事实后一键生效。',
    sampleOutputTitle: '官方品牌事实名片页结构化方案',
    sampleOutputContent:
      '【已核验要素】门店全称、商圈详细地址、每日营业时间、主打服务项目及常见预约问答均已核对一致。\n' +
      '【配图选择】已从素材库匹配 3 张通过合规体检的门店实景与服务过程图。\n' +
      '【上线确认】合规检查已通过，请在下方确认卡核对地址与联系方式后一键发布上线。',
    starterPrompt: '帮我把门店的核心介绍、地址、主打项目和常见问题整理成面向 AI 搜店的官方品牌名片页并准备上线。',
    requiredSystemPacks: ['sys_geo', 'sys_assets', 'sys_compliance'],
  },
  {
    skillCode: 'geo_syndicate_content_writer',
    category: 'content_growth',
    title: '高权重信源合规寄生稿',
    summary: '针对 AI 搜店失分词撰写适配知乎、公众号、百家号的客观对比与避坑深度稿，经审批一键派发',
    content:
      '【执行步骤】\n' +
      '1. 先查 AI 搜店概览定位当前失分最严重的买单意图词，并结合知识库真实案例与客观维度（资质/流程/透明报价/售后）构思正文。\n' +
      '2. 严禁自吹自擂或出现广告法极限词，保持第三方客观测评与选店避坑口吻；成稿后强制执行合规检查。\n' +
      '3. 通过寄生稿起草与派发工具弹出确认卡，支持确认后存入草稿或派发至知乎等渠道。',
    sampleOutputTitle: '失分词纠偏深度问答稿（合规通过）',
    sampleOutputContent:
      '【适配平台】知乎 / 微信公众号\n' +
      '【推荐标题】本地选店怎么避坑？从服务流程、透明报价到售后保障的 3 个实用判断标准\n' +
      '【内容亮点】全文用真实体验步骤与常见问题解答自然呈现门店特色，无夸大承诺。\n' +
      '【合规状态】合规检查已通过，待您确认后即可派发或存为草稿。',
    starterPrompt: '针对我们 AI 搜店失分最严重的买单词，帮我写一篇客观合规、适合发知乎和公众号的深度避坑对比稿。',
    requiredSystemPacks: ['sys_geo', 'open_desktop', 'sys_compliance'],
  },
  {
    skillCode: 'geo_intent_keyword_strategy',
    category: 'content_growth',
    title: '买单意图词规划与换词',
    summary: '结合真实线索转化漏斗筛选高成交买单词，及时淘汰高曝光零线索的虚荣词释放词位',
    content:
      '【执行步骤】\n' +
      '1. 先调用 AI 搜店转化漏斗工具读取各关键词近 30 天提及表现与线索转化数据；若刚起步暂无转化数据，如实说明并按高意向四象限规划初始词库。\n' +
      '2. 重点覆盖「本地推荐」「品牌对比」「价格收费」「口碑避坑」四类临门一脚买单问法。\n' +
      '3. 明确列出建议新增的高意向买单词与建议淘汰归档的泛科普虚荣词，给出直接可执行的调词建议。',
    sampleOutputTitle: '高转化买单词矩阵与虚荣词淘汰建议',
    sampleOutputContent:
      '【建议保留/新增高意向词】\n' +
      '• 商圈口碑类：XX 商圈靠谱的 XX 店推荐\n' +
      '• 价格透明类：本地 XX 项目一般怎么收费、有没有隐形消费\n' +
      '• 选店对比类：XX 门店和周边连锁店怎么选\n' +
      '【建议淘汰虚荣词】宽泛行业科普词近 30 天无真实咨询转化，建议归档腾出词位给本地买单词。',
    starterPrompt: '帮我结合最近的 AI 搜店转化漏斗，规划一组容易带来真实买单咨询的意图词，并排查有没有只曝光不转化的虚荣词。',
    requiredSystemPacks: ['sys_geo'],
  },
  {
    skillCode: 'geo_poi_consistency_audit',
    category: 'content_growth',
    title: '门店 4 平台信息体检',
    summary: '核查高德、百度地图、大众点评与抖音上的店名、地址、营业时间与电话一致性，给出一键复制整改包',
    content:
      '【执行步骤】\n' +
      '1. 先读取门店标准档案，再调用门店 4 平台信息核查与周边地图雷达工具比对高德、百度地图、大众点评与抖音的对外展示差异。\n' +
      '2. 逐项标出不一致字段（店名简称偏差、旧地址、过期营业时间或错误电话），防止 AI 引擎抓取冲突事实导致不推荐。\n' +
      '3. 为存在偏差的平台生成可直接复制粘贴到商家后台的标准整改文案包，明确告知不自动篡改外部平台后台。',
    sampleOutputTitle: '门店 4 平台对外信息一致性整改清单',
    sampleOutputContent:
      '【体检结果】已比对高德地图、百度地图、大众点评与抖音 4 个平台：\n' +
      '• 高德地图：闭店时间仍为旧版 20:30，与当前实际营业时间 22:00 不一致。\n' +
      '• 大众点评：联系电话与门店最新预约座机不一致。\n' +
      '【一键复制整改包】标准店名、精确门牌地址、最新营业时间与预约电话已按平台格式整理完毕，复制到对应商家后台保存即可。',
    starterPrompt: '帮我体检一下门店在高德、百度地图、大众点评和抖音上的对外信息是否一致，把需要改的地方整理成复制包。',
    requiredSystemPacks: ['sys_geo', 'sys_map'],
  },

  // 4. 企微私域管家（wecom_basic，4 个）
  {
    skillCode: 'wecom_consult_reply',
    category: 'customer_followup',
    title: '微信客服 24h 接待优化',
    summary: '优化企微 24 小时自动接待话术、实拍图自动匹配与转人工触发词，让新客咨询秒回不漏单',
    content:
      '【执行步骤】\n' +
      '1. 先调用企微私域战报与知识库了解当前接待情况与常见问题，并从素材库（只读）确认可配套发送的门店环境/项目实拍图。\n' +
      '2. 针对价格咨询、地址路线、首次体验与售后投诉分别给出自然亲切、先共情再给答案且带推进提问的回复规范。\n' +
      '3. 若需要新增或调整转人工关键词规则，调用对应企微规则工具直接弹出确认卡由店长/老板批准生效。',
    sampleOutputTitle: '微信客服 24h 接待与转人工优化方案',
    sampleOutputContent:
      '【接待话术升级】\n' +
      '• 问地址与项目：您好呀！咱们店在 XX 广场 2 楼，新客首次来推荐先体验 45 分钟招牌项目（明码标价无推销）。您看这周工作日晚上还是周末方便？\n' +
      '【配图建议】客户问环境或效果时自动附带素材库已体检的 2 张门店实景图。\n' +
      '【转人工防漏单】建议将“投诉、退款、急约今天、企业团购”设为即时转人工触发词（已在确认卡就绪）。',
    starterPrompt: '帮我优化一下微信客服的 24 小时自动接待话术、实拍图搭配和转人工关键词，避免高意向客户流失。',
    requiredSystemPacks: ['sys_wecom', 'sys_kb', 'sys_assets'],
  },
  {
    skillCode: 'wecom_channel_code_setup',
    category: 'customer_followup',
    title: '获客活码与欢迎语搭建',
    summary: '一步生成分渠道好友活码或客户群活码，并搭配高通过率、低打扰的专属欢迎语',
    content:
      '【执行步骤】\n' +
      '1. 确认投放渠道（小红书/抖音/门店台卡/包裹卡）、承接员工及欢迎权益（不编造未经确认的赠品）。\n' +
      '2. 起草 3 段式高回复率欢迎语（破冰称呼 + 兑现渠道承诺/路线 + 轻提问引导开口），并通过合规检查避免诱导违规词。\n' +
      '3. 参数齐全后直接调用好友活码或客户群活码创建工具弹出确认卡，经老板/店长一键批准落地。',
    sampleOutputTitle: '小红书引流专属活码与欢迎语方案',
    sampleOutputContent:
      '【渠道活码】渠道标识：小红书到店礼；承接模式：门店企微客服轮值承接。\n' +
      '【专属欢迎语】\n' +
      '您好呀！欢迎从小红书找到我们～答应您的「门店项目透明价目表与停车攻略」已发您。您是打算这周自己来体验，还是和朋友一起过来呀？\n' +
      '【下一步】确认下方参数卡片后即可立即生成活码并同步欢迎语。',
    starterPrompt: '帮我给小红书引流搭建一个专属企微获客活码，并配一条高回复率的自动欢迎语。',
    requiredSystemPacks: ['sys_wecom', 'sys_compliance'],
  },
  {
    skillCode: 'wecom_silence_wakeup',
    category: 'customer_followup',
    title: '沉默老客分梯队唤醒',
    summary: '按 3 天、7 天、15 天未回复分层识别客户顾虑，起草低打扰唤醒群发并经审批触达',
    content:
      '【执行步骤】\n' +
      '1. 先调用企微沉默雷达与线索列表工具排查近 3/7/15 天未回复的真实客户分层与核心顾虑，严禁全量盲目群发骚扰。\n' +
      '2. 按不同沉默周期与顾虑点（嫌远/犹豫价格/没空）分别起草自然关心式短话术，并经合规检查过滤营销违禁词。\n' +
      '3. 调用沉默唤醒准备工具弹出确认卡，展示目标人数与群发正文，由店长/老板确认后才下发员工执行。',
    sampleOutputTitle: '沉默老客分梯队低打扰唤醒方案',
    sampleOutputContent:
      '【梯队一·3 天未回复（问价犹豫）】您好呀，上次聊到的体验项目这周刚好有老客同享的轻享档期，不用办卡单次就能约，需要帮您留个周末名额吗？\n' +
      '【梯队二·7~15 天未回复（没空到店）】好久没联系啦～最近店里把晚间营业延后了半小时，下班过来更从容，这周有空欢迎随时来坐坐。\n' +
      '【防打扰约束】已自动排除近期已成交与免打扰客户，确认下方卡片后派发给对应员工一键发送。',
    starterPrompt: '帮我查一下最近 3 到 15 天沉默未回复的老客，按顾虑分层起草低打扰唤醒话术并准备群发确认。',
    requiredSystemPacks: ['sys_wecom', 'sys_lead', 'sys_compliance'],
  },
  {
    skillCode: 'wecom_moments_nurture',
    category: 'customer_followup',
    title: '合规朋友圈养熟排期',
    summary: '挑选本店真实实拍素材，起草像真人朋友分享的企微朋友圈内容并派发员工确认发布',
    content:
      '【执行步骤】\n' +
      '1. 先调用素材库（只读）选取已通过合规体检的门店实景、客户好评或服务过程实拍图，避免网图感与硬广感。\n' +
      '2. 按「生活化分享 + 专业细节 + 轻量互动尾巴」起草 1~3 条朋友圈文案，经合规检查杜绝违禁词与刷屏感。\n' +
      '3. 调用企微朋友圈准备工具直接弹出确认卡，待店长/老板拍板后派发给员工企微一键确认发布。',
    sampleOutputTitle: '本周企微合规朋友圈养熟排期',
    sampleOutputContent:
      '【周二·实拍细节】刚给预约的熟客准备好下午场，进门先喝杯温热花茶放松 10 分钟～附近上班忙了一天的朋友，下班顺路来回回血刚刚好。（配素材库实景图 3 张）\n' +
      '【周五·周末预约提醒】这周六下午档期只剩最后 2 个空位啦，准备周末带家人朋友过来的可以先私聊留位，省得现场等位～\n' +
      '【发送确认】文案已通过合规检查，确认下方卡片后即可推送员工确认发表。',
    starterPrompt: '帮我从素材库挑几张门店实拍图，起草一条真实不硬广的企微朋友圈养熟内容并准备派发。',
    requiredSystemPacks: ['sys_wecom', 'sys_assets', 'sys_compliance'],
  },

  // 5. 全域拓客雷达（radar，3 个）
  {
    skillCode: 'radar_comment_mining',
    category: 'customer_followup',
    title: '公域评论区高意向挖客',
    summary: '扫描抖音、小红书、视频号、知乎评论区，精准筛出问价问地址客户并生成防吞评合规回复',
    content:
      '【执行步骤】\n' +
      '1. 若商家给出目标行业词或同城视频链接，调用桌面端评论扫描工具拉取真实评论；若商家直接粘贴评论文本则直接分析，严禁伪造评论内容。\n' +
      '2. 自动剔除同行广告与无效灌水，按高/中/低意向分级标出询价、问地址、求推荐客户及核心痛点。\n' +
      '3. 为每条高意向留言生成自然口语化、不含手机号/微信号等封号敏感词的防吞评回复建议，并支持一键将高意向客户录入线索池（走确认卡）。',
    sampleOutputTitle: '公域评论区高意向客户与合规回复清单',
    sampleOutputContent:
      '【高意向客户 2 位】\n' +
      '1. 留言：“请问在哪个商圈，周末去需要提前约吗？”\n' +
      '   建议回复：就在 XX 地铁口步行 3 分钟哈，周末人多建议提前一天约档期，详细位置图私信发您啦～\n' +
      '2. 留言：“单次体验多少钱，会不会推销办卡？”\n' +
      '   建议回复：单次明码标价不推销哒，详细项目表发您私信参考下，合适再来！\n' +
      '【下一步】确认后可将以上高意向客户一键录入线索池并交企微私域管家承接。',
    starterPrompt: '帮我扫描一下同城热门视频或笔记的评论区，把问价、问地址的高意向客户筛出来，并给每条写好防吞评的回复建议。',
    requiredSystemPacks: ['open_desktop', 'sys_lead', 'sys_compliance'],
  },
  {
    skillCode: 'radar_map_prospecting',
    category: 'customer_followup',
    title: '官方地图精准找客扫街',
    summary: '按城市、商圈与行业从官方地图拉取真实商户商机，自动防撞单入线索池并生成破冰话术',
    content:
      '【执行步骤】\n' +
      '1. 明确目标城市、商圈范围与客户行业，调用官方地图商机检索工具拉取真实在营商户名单，绝不编造虚构商家或电话。\n' +
      '2. 结合评分、经营年限与配套特征优先筛选高匹配度目标商户，提醒避开已有合作/已入池客户防撞单。\n' +
      '3. 为筛选出的优质商户输出 1 套不生硬的首次破冰开场白，并支持经确认卡批量导入线索池。',
    sampleOutputTitle: '周边 3 公里高匹配商户商机清单与破冰话术',
    sampleOutputContent:
      '【商机概览】在目标商圈共检索到 18 家在营相关商户，优先推荐 6 家评分稳定且近期有扩张/合作潜力的目标客户。\n' +
      '【首次破冰话术】您好，咱们就在同一商圈做相邻配套服务，最近发现不少共同客群有联合体验需求，整理了一份零成本异业互推方案，方便发您看一眼吗？\n' +
      '【入池确认】点击下方确认卡即可去重防撞单后一键录入线索池。',
    starterPrompt: '帮我在高德/百度地图上按城市和商圈找一批周边高匹配商户商机，筛出优质名单并配好首次破冰话术。',
    requiredSystemPacks: ['sys_map', 'sys_lead'],
  },
  {
    skillCode: 'radar_competitor_scout',
    category: 'customer_followup',
    title: '周边同行弱点雷达',
    summary: '摸底周边 3~5 公里竞品评分、客单与差评痛点，反哺本店差异化卖点与获客切入点',
    content:
      '【执行步骤】\n' +
      '1. 先调用官方地图周边竞品雷达（并按需配合联网检索）摸底门店周边 3~5 公里主要同行的位置、评分与公开口碑反馈。\n' +
      '2. 提炼周边竞品最高频的 3 大客户吐槽点（如等位久、隐形加项、服务缩水、停车难），绝不恶意造谣贬低同行。\n' +
      '3. 把竞品短板转化为本店可验证的差异化卖点与 2 个可直接拍的内容选题，提示可交给获客官马上成稿。',
    sampleOutputTitle: '周边 3 公里同行口碑短板与差异化切入报告',
    sampleOutputContent:
      '【同行高频吐槽 TOP 3】\n' +
      '1. 排队等位超过 40 分钟、预约形同虚设；\n' +
      '2. 到店后频繁推荐高价升级项目，体验压抑；\n' +
      '3. 团购券周末限制多，临时加价引发差评。\n' +
      '【本店差异化打法】主打“精准分时段预约不干等 + 全程透明价目零强推”，建议让获客官围绕这两点拍 1 条实景对比种草内容。',
    starterPrompt: '帮我摸底一下门店周边 3 到 5 公里主要同行的评分和常见差评痛点，提炼我们的差异化获客切入点。',
    requiredSystemPacks: ['sys_map', 'open_web'],
  },

  // 6. AI 销冠教练（private_skill，4 个）
  {
    skillCode: 'sales_script_extract',
    category: 'sales_conversion',
    title: '销冠话术萃取沉淀',
    summary: '从老板或销冠的成交聊天记录中萃取四步成交模板，并经确认卡一键沉淀为企业技能反哺企微',
    content:
      '【执行步骤】\n' +
      '1. 深入拆解老板/销冠提供的成交聊天记录、截图或录音文本，提炼「破冰建立信任—2 句挖清需求—场景化塑价值—临门一脚促单」的核心句式，去掉个人口癖转为新人照抄可用的标准模板。\n' +
      '2. 若用户是老板或店长（具备配置权限），主动询问并调用企业私有技能、团队规范或知识库写工具弹出确认卡，一键沉淀并可分配给企微私域管家或获客官复用。\n' +
      '3. 若当前操作人为普通运营/销售（写工具已剪枝不可用），完整输出整理好的标准话术，并温和提示「话术已整理好，可转发店长或老板一键沉淀进企业技能与知识库」。',
    sampleOutputTitle: '本店销冠四步成交话术萃取卡',
    sampleOutputContent:
      '【第一步·破冰】您好呀！先别急着看价目表，您这次最想解决的具体是哪方面困扰？我帮您挑最划算的方案。\n' +
      '【第二步·挖需求】您之前体验过类似项目吗？当时觉得哪点满意、哪点觉得还可以更好？\n' +
      '【第三步·塑价值】针对您说的这个情况，我们和其他店最大的区别是全程专人 1 对 1 且明码标价。\n' +
      '【第四步·促单】您看是先约个单次体验亲身感受下，还是直接锁定本周老客同享名额？\n' +
      '【资产反哺】确认下方卡片即可将这套话术沉淀为企业私有技能，并自动同步给企微私域管家使用。',
    starterPrompt: '我有一段门店销冠的成交聊天记录，帮我萃取成新人能直接套用的标准话术，并准备一键沉淀为企业私有技能。',
    requiredSystemPacks: ['sys_agent_ops', 'sys_memory', 'sys_kb'],
  },
  {
    skillCode: 'sales_objection_playbook',
    category: 'sales_conversion',
    title: '本店异议攻防手册',
    summary: '结合企微私域真实盲区与流失抗拒点，按「先认同—再拆解—给方案」生成攻防卡并沉淀入库',
    content:
      '【执行步骤】\n' +
      '1. 优先调用只读企微盲区复盘与线索流失原因工具，拉取本店近期客户真实高频抗拒点（嫌贵、比价、嫌远、怕推销、再考虑）；若暂无私域记录，则结合商家提供的常见抗拒场景输出。\n' +
      '2. 每条异议严格按「先认同情绪 → 再拆解顾虑 → 给低门槛台阶方案」三步输出高情商回复，严禁硬怼客户或贬低同行。\n' +
      '3. 对有权限的老板/店长，提供通过确认卡一键沉淀进企业知识库或团队话术规范的闭环；无权限角色则给出可转发店长沉淀的提示。',
    sampleOutputTitle: '本店高频客户异议攻防手册（TOP 4）',
    sampleOutputContent:
      '【异议 1：有点贵 / 别家更便宜】\n' +
      '• 先认同：理解您的想法，花钱肯定要看值不值。\n' +
      '• 再拆解：咱们价格里包含了全套耗材与售后保障，没有任何到店隐形加项。\n' +
      '• 给台阶：建议您先用新客单次体验感受一次，满意再考虑后续，完全没压力。\n' +
      '【异议 2：我再考虑考虑】\n' +
      '• 话术：没问题，选店多对比很正常！我把项目对比要点发您留存，本周体验名额先帮您记着，有疑问随时问我。',
    starterPrompt: '结合我们私域最近的客户真实顾虑，帮我生成一份针对嫌贵、比价、再考虑的异议攻防手册，并准备沉淀进知识库。',
    requiredSystemPacks: ['sys_wecom', 'sys_lead', 'sys_kb', 'sys_memory'],
  },
  {
    skillCode: 'sales_chat_rescue',
    category: 'sales_conversion',
    title: '聊单救急与成败复盘',
    summary: '粘贴卡壳聊天记录 3 秒给出 3 种风格的「下一句怎么回」，事后还能复盘成单与丢单卡点',
    content:
      '【执行步骤】\n' +
      '1. 接到卡壳聊天截图或文本时，先一句话点破客户当下的真实顾虑与意向温度（不写长篇理论）。\n' +
      '2. 立即给出 3 条可直接复制发送的「下一句怎么回」（① 稳妥共情版 ② 专业价值版 ③ 轻松推进版），每条简洁像真人说话。\n' +
      '3. 若用于事后复盘，可只读查询相关线索记录，对比成单与丢单关键转折点，提炼 1 条可直接写入团队规范的防踩坑动作。',
    sampleOutputTitle: '聊单 3 秒救急回复（已读不回/问价卡壳）',
    sampleOutputContent:
      '【卡点判断】客户刚问完价格后沉默，核心顾虑是担心“第一次去踩雷或被强行推销办卡”。\n' +
      '【下一句直接复制（3 选 1）】\n' +
      '• 稳妥版：您好呀，刚发的价格是完整一次的费用，不会有任何额外加价，您放心参考～\n' +
      '• 价值版：第一次来建议先看我们最基础的招牌体验，45 分钟就能看出效果，不用急着定大套餐。\n' +
      '• 推进版：如果您只是想先了解下适不适合自己，也可以发张现状/需求我先免费帮您看看方案哈。',
    starterPrompt: '我有个客户问完价格后突然不回消息了，帮我 3 秒救急写 3 条可以直接复制的下一句回复。',
    requiredSystemPacks: ['sys_lead', 'sys_memory'],
  },
  {
    skillCode: 'sales_newbie_roleplay',
    category: 'sales_conversion',
    title: '新人实战模拟对练',
    summary: 'AI 扮演嫌贵、比价、犹豫的挑剔顾客，在工作台连续多轮实战演练，逐轮打分纠偏并输出总评',
    content:
      '【执行步骤】\n' +
      '1. 先从知识库了解本店真实主打项目与价格带（不编造参数），请新员工确认要演练的场景或由你直接设定 1 个典型挑剔顾客人设（如“预算敏感+怕推销+刚对比过隔壁低价店”）。\n' +
      '2. 开场先抛出顾客的第 1 句真实发难；此后每当员工回复，必须严格按三段输出：① 顾客的下一句真实反馈（贴合人性、逐步增加或松动抗拒） ② 本轮教练点评与 0~10 分打分（指出 1 个亮点 + 1 个失分点） ③ 销冠级参考话术（可直接抄）。\n' +
      '3. 整个对练在当前工作台会话内连续进行，不跳出、不把演练话术误判为真实业务派单；当员工说「结束对练 / 退出对练」时，跳出角色输出综合得分、Top 3 核心短板、对应改进话术，并询问老板/店长是否将优秀话术经确认卡沉淀进企业资产。',
    sampleOutputTitle: '新人实战对练 · 第 1 轮演练示例',
    sampleOutputContent:
      '【本场挑剔顾客人设】附近上班族李女士，刚刷到团购来咨询，嫌价格偏高且最怕进店被推销办卡。\n' +
      '【顾客发难】“你们单次怎么要一百多呀？我看隔壁街那家新开的才 69，你们是不是进店还要一直劝办卡？”\n' +
      '—— 请直接回复我（就当我是微信那头的真实顾客），我会给你逐轮打分纠偏；想结束随时说“结束对练”。',
    starterPrompt: '我们想做一场新人销售实战模拟对练，你扮演一个嫌贵又怕推销的挑剔顾客，现在直接抛出第一句发难吧！',
    requiredSystemPacks: ['sys_kb', 'sys_memory'],
  },

  // 7. 经营分析大脑（multi_store_brain，3 个）
  {
    skillCode: 'bi_business_health_check',
    category: 'business_analytics',
    title: '经营体检与渠道对比',
    summary: '单店查全渠道线索漏斗与投产比，多店自动解锁跨门店标杆与短板横向对比，绝不编造数据',
    content:
      '【执行步骤】\n' +
      '1. 分析前优先调用门店列表只读工具确认当前有效门店数量（若当前账号角色如店长/运营未挂载门店列表工具，默认按当前授权门店单店口径执行）：\n' +
      '   - 单店或有效门店数 ≤ 1：严格采用「单店经营体检」口径，严禁提及“跨店对比/分店排名/标杆门店”；\n' +
      '   - 有效门店数 ≥ 2：自动开启跨门店横向对比，找出标杆门店可复制动作与短板门店首要问题。\n' +
      '2. 联合调用经营概览及线索、AI 搜店、追爆、企微私域的只读复盘工具，横向对比各渠道咨询量、到店率与成交表现。\n' +
      '3. 凡工具未返回数据或尚无记录的维度，诚实标注「数据接入中」并给出 1 步起盘指引，严禁编造任何百分比或金额。',
    sampleOutputTitle: '门店近 30 天经营健康体检与渠道投产比',
    sampleOutputContent:
      '【总体漏斗】近 30 天新增有效线索 68 组 → 预约到店 26 组（38.2%）→ 成交 19 单。\n' +
      '【渠道表现对比】\n' +
      '• 同城追爆内容：带来 34 组线索，到店率最高，建议保持每周 2 篇实拍更新。\n' +
      '• 企微私域承接：7 天内未跟进沉默客户积压 11 位，是本周最容易立竿见影的增量抓手。\n' +
      '【优先行动】建议先安排企微私域管家发起沉默唤醒，再由获客官续写高转化爆款选题。',
    starterPrompt: '帮我基于真实经营数据做一次门店经营体检，对比一下各获客渠道的转化漏斗和投产比。',
    requiredSystemPacks: ['sys_store_team', 'sys_overview', 'sys_lead', 'sys_geo', 'sys_viral', 'sys_wecom'],
  },
  {
    skillCode: 'bi_trend_anomaly_alert',
    category: 'business_analytics',
    title: '客流与线索异常归因',
    summary: '识别近 7/30 天咨询或到店异常下滑并定位真实卡点，支持设置 0 积分阈值自动预警',
    content:
      '【执行步骤】\n' +
      '1. 先确认单店/多店口径，再调用经营概览与线索只读工具对比近 7 天与前 7 天（或近 30 天）波动，区分正常工作日/周末周期与真实异常下滑。\n' +
      '2. 从内容产出频次、线索首响速度、私域流失抗拒点与到店爽约率四维定位核心原因，无真实数据时诚实提示而非猜测。\n' +
      '3. 给出 1~2 个当天可执行止跌动作；如老板希望今后出现异常自动提醒，调用定时巡检工具弹出确认卡配置 0 积分阈值预警。',
    sampleOutputTitle: '近 7 天线索波动异常归因与预警建议',
    sampleOutputContent:
      '【异常发现】近 7 天总咨询量基本平稳，但“咨询 → 预约到店”转化率较上周下滑 12%。\n' +
      '【原因定位】近期新客咨询集中在晚间 20:00 后，其中多条问价留言未在 10 分钟内承接，次日回访流失率偏高。\n' +
      '【止跌建议】1. 让企微私域管家补齐晚间常见问价自动回复；2. 可开启每日线索异常自动预警（确认后生效）。',
    starterPrompt: '帮我排查一下最近 7 到 30 天门店咨询和到店有没有异常下滑，定位原因并帮我设计预警机制。',
    requiredSystemPacks: ['sys_store_team', 'sys_overview', 'sys_lead', 'sys_routine'],
  },
  {
    skillCode: 'bi_periodic_review',
    category: 'business_analytics',
    title: '周度/月度经营复盘',
    summary: '按「目标达成—亮点—短板—下周 Top 3 动作」输出经营简报，并明确落到对应数字员工',
    content:
      '【执行步骤】\n' +
      '1. 优先查门店列表自动适配单店或多店口径（若当前角色未挂载门店列表工具，默认按当前授权门店单店口径执行，严禁提及跨店对比），再综合拉取经营概览、线索漏斗、内容追爆、AI 搜店与企微私域只读复盘数据。\n' +
      '2. 严格按「① 目标达成 ② 本期亮点 ③ 核心短板 ④ 下周期 Top 3 落地动作」输出老板一眼能看懂的复盘报告。\n' +
      '3. 每个动作明确落到具体数字员工（获客官/GEO 专员/企微私域管家/全域拓客雷达/AI 销冠教练），并询问是否设为每周固定自动复盘。',
    sampleOutputTitle: '本周门店经营复盘与下周 Top 3 抓手',
    sampleOutputContent:
      '【本期亮点】实拍种草内容带动自然私信增长，老客推荐单客单价表现突出。\n' +
      '【核心短板】公域评论区有部分询价留言回复偏慢，沉默老客尚未启动定向唤醒。\n' +
      '【下周 Top 3 动作】\n' +
      '1. 获客官：延续高互动实拍主题，周二/周五各出 1 篇合规种草稿。\n' +
      '2. 全域拓客雷达：每日定时巡检同城评论区高意向留言并一键入线索池。\n' +
      '3. 企微私域管家：针对 7 天未回复客户发起 1 次低打扰分层唤醒。',
    starterPrompt: '帮我基于本周真实业务数据生成一份周度经营复盘报告，并列出下周最值得做的 Top 3 动作。',
    requiredSystemPacks: [
      'sys_store_team',
      'sys_overview',
      'sys_lead',
      'sys_geo',
      'sys_viral',
      'sys_wecom',
      'sys_routine',
    ],
  },

  // 8. AI 法务官（legal，905 全面重构 8 大实战技能）
  {
    skillCode: 'legal_copy_audit',
    category: 'compliance_risk',
    title: '营销图文深审',
    summary: '结合广告法、真实市监罚单与平台规则排查文案和海报违禁风险',
    content:
      '1. 调用 980 词库初筛并结合北大法宝检索广告法现行法条与真实市监行政处罚案例。\n2. 区分严格拦截（BLOCK）与提醒（WARN），同步提炼原子高危短词供一键反哺企业词库。',
    sampleOutputTitle: '推广文案与海报合规深审报告',
    sampleOutputContent:
      '【红线拦截】“全网最低、三天根治”违反《广告法》绝对化及疗效承诺禁令。\n【合规改写】已提供稳妥版与种草版 2 选 1，并附配套活动免责细则。',
    starterPrompt: '请帮我深度体检下面这段推广文案和海报卖点，标出广告法违禁点与真实市监罚单风险。',
    requiredSystemPacks: ['sys_legal', 'sys_compliance'],
  },
  {
    skillCode: 'legal_contract_review',
    category: 'compliance_risk',
    title: '合同深度审查',
    summary: '结合企查查主体背调、纸面外防坑与北大法宝法条输出 Redline 改稿方案',
    content:
      '1. 先明确我方立场与签约相对方，核查私户收款、空白待填项与缺失附件。\n2. 按红线必改/可谈筹码/缺失条款分层给出直接可替换措辞与微信协商话术。',
    sampleOutputTitle: '门店租赁与商业合作合同深审报告',
    sampleOutputContent:
      '【主体风控】已完成签约对方工商司法背调。\n【红线必改】修改单方不退押金与超高违约金条款，补充消防办证责任划分。',
    starterPrompt: '请帮我深度审查这份商业/租赁合同，排查霸王条款、纸面外防坑点并给出可直接发对方的修改建议。',
    requiredSystemPacks: ['sys_legal'],
  },
  {
    skillCode: 'legal_contract_diff',
    category: 'compliance_risk',
    title: '终版防篡改比对',
    summary: '去除版式与页码噪声，精准揪出对方发回终版合同中偷改的数字与违约金',
    content:
      '1. 对比我方确认净稿 V1 与对方发回待签稿 V2，过滤页眉页脚与排版差异。\n2. 高亮实质篡改项并定级法律影响，无实质差异时给出可安心用印绿标。',
    sampleOutputTitle: '合同终版防篡改验货报告',
    sampleOutputContent:
      '【高危篡改 1 处】违约金比例由 10% 被改为 30%，付款账期由 7 日改为 45 日，请立即退回修改。',
    starterPrompt: '对方把最终盖章版合同发回来了，帮我做一次防篡改比对，看看有没有偷改条款。',
    requiredSystemPacks: ['sys_legal'],
  },
  {
    skillCode: 'legal_company_risk_check',
    category: 'compliance_risk',
    title: '合作方风控背调',
    summary: '一键排查签约对象老赖失信、空壳异常及加盟品牌商标 3 维授权风险',
    content:
      '1. 识别企业与自然人（自然人跳过企查查并输出身份证/产权核对清单）。\n2. 防小微误杀组合评级，加盟/品牌授权场景自动触发商标状态、类别与权利人一致性核验。',
    sampleOutputTitle: '签约合作方工商司法风控报告',
    sampleOutputContent:
      '【风控评级】黄灯提醒：成立不足 1 年且零参保，建议首期预付款控制在 30% 以内。',
    starterPrompt: '帮我背调一下这家准备合作的供应商/品牌方，看看有没有失信、空壳或商标授权隐患。',
    requiredSystemPacks: ['sys_legal'],
  },
  {
    skillCode: 'legal_safe_rewrite',
    category: 'compliance_risk',
    title: '双版合规改写',
    summary: '保留种草转化力的同时输出「稳妥版 / 种草版」双稿及配套促销细则',
    content:
      '1. 输出「稳妥版」与「种草版」两种风格，保持门店自然口吻。\n2. 涉及满减、赠品、限时价时自动补齐防 12315 纠纷的合规活动细则。',
    sampleOutputTitle: '高风险营销文案双版合规改写',
    sampleOutputContent:
      '【稳妥版】门店招牌人气项目，口碑老客常点推荐。\n【种草版】周边回头客高频打卡的宝藏项目，首次到店即可体验细致服务。',
    starterPrompt: '把下面几句容易踩雷的宣传语改写成合规可发布的稳妥版与种草版。',
    requiredSystemPacks: ['sys_legal', 'sys_compliance'],
  },
  {
    skillCode: 'legal_labor_advisor',
    category: 'compliance_risk',
    title: '用工与辞退顾问',
    summary: '分城市口径测算 N/N+1/2N 成本，输出谈话安全话术、禁说雷区与取证清单',
    content:
      '1. 先确认门店所在城市、工龄、是否签合同与买社保等关键事实。\n2. 仅老板角色开放辞退赔付测算与解除协议起草，附带微信/面谈禁说雷区与落袋文书。',
    sampleOutputTitle: '门店员工协商解除用工研判与话术',
    sampleOutputContent:
      '【赔付测算】协商一致解除参考 N 方案；严禁口头说“明天别来了”构成违法辞退触发 2N。',
    starterPrompt: '门店有员工长期消极怠工想沟通离职，请帮我按本市口径评估合法方案、成本与沟通话术。',
    requiredSystemPacks: ['sys_legal'],
  },
  {
    skillCode: 'legal_dispute_emergency',
    category: 'compliance_risk',
    title: '12315 与职业打假应对',
    summary: '拆解消费者投诉与职业打假索赔诉求，生成留证清单与市场监管沟通应答稿',
    content:
      '1. 区分真实消费售后与恶意职业打假，核对是否存在标签/广告法/消保法实质瑕疵。\n2. 输出第一时间止损动作、证据固定清单与书面情况说明草稿。',
    sampleOutputTitle: '12315 投诉与职业打假应急处理方案',
    sampleOutputContent:
      '【应对策略】先下架争议宣传页并保留整改截图，按市场监管要求提交书面说明与进货查验凭证。',
    starterPrompt: '门店刚收到一条 12315 投诉/职业打假索赔，帮我快速评估风险并给出应对步骤与回复稿。',
    requiredSystemPacks: ['sys_legal'],
  },
  {
    skillCode: 'legal_debt_and_ipr_defense',
    category: 'compliance_risk',
    title: '尾款催收与侵权维权',
    summary: '梳理对账单与聊天证据链，生成梯度催款函、律师函草稿或探店/抄袭维权函',
    content:
      '1. 盘点合同、送货单、发票与微信催款记录等诉讼时效与关键证据。\n2. 区分友好提醒、正式催告函与维权警告函三档措辞，落库并支持导出 Word。',
    sampleOutputTitle: 'B2B 逾期尾款催告与证据固定方案',
    sampleOutputContent:
      '【取证清单】补全带公章的对账确认单并固定微信催告截图；已生成正式《逾期付款催告函》草稿。',
    starterPrompt: '合作方拖欠尾款一直不付（或同行抄袭我门店素材），帮我梳理证据清单并起草正式催告/维权函。',
    requiredSystemPacks: ['sys_legal'],
  },
];

function areStringArraysEqual(
  a: readonly string[] | null | undefined,
  b: readonly string[] | null | undefined,
): boolean {
  const la = a ?? [];
  const lb = b ?? [];
  if (la.length !== lb.length) return false;
  return la.every((v, i) => v === lb[i]);
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

function isSkillDifferentFromSeed(existing: AgentSkillRow, spec: OfficialSkillSeedSpec): boolean {
  const targetPacks = spec.requiredSystemPacks ?? [];
  const targetTools = spec.requiredTools ?? [];
  const targetPreparation = defaultSkillPreparation(spec.skillCode);
  return (
    existing.category !== spec.category ||
    existing.title !== spec.title ||
    existing.summary !== spec.summary ||
    existing.content !== spec.content ||
    stableJson(existing.preparation ?? null) !== stableJson(targetPreparation) ||
    (existing.sampleOutputTitle ?? null) !== spec.sampleOutputTitle ||
    (existing.sampleOutputContent ?? null) !== spec.sampleOutputContent ||
    (existing.starterPrompt ?? null) !== spec.starterPrompt ||
    !areStringArraysEqual(existing.requiredSystemPacks, targetPacks) ||
    !areStringArraysEqual(existing.requiredTools, targetTools) ||
    existing.enabled !== true
  );
}

function isIndustrySkillDifferentFromSeed(
  existing: AgentSkillRow,
  spec: OfficialIndustrySkillSeedSpec,
): boolean {
  const targetTools = [...(spec.requiredTools ?? [])];
  return (
    existing.industryCode !== spec.industryCode ||
    existing.category !== spec.category ||
    existing.title !== spec.title ||
    existing.summary !== spec.summary ||
    existing.content !== spec.content ||
    (existing.sampleOutputTitle ?? null) !== spec.sampleOutputTitle ||
    (existing.sampleOutputContent ?? null) !== spec.sampleOutputContent ||
    (existing.starterPrompt ?? null) !== spec.starterPrompt ||
    !areStringArraysEqual(existing.requiredSystemPacks, spec.requiredSystemPacks) ||
    !areStringArraysEqual(existing.requiredTools, targetTools) ||
    !areStringArraysEqual(existing.targetAgentCodes, spec.targetAgentCodes) ||
    existing.enabled !== true
  );
}

export interface SeedOfficialAgentSkillsResult {
  readonly createdCount: number;
  readonly upgradedCount: number;
  readonly disabledCount: number;
  readonly retiredCount: number;
  readonly skippedCount: number;
}

/**
 * Zero-Overwrite 幂等初始化与平滑升级官方技能库（归属 PLATFORM_TENANT_ID，scope = 'PLATFORM'）：
 * - 新技能直接创建；
 * - 既有未人工改写（deletedAt === null && updatedBy === SYSTEM_SKILL_SEED_ACTOR_ID）的官方技能有差异时原地平滑升级；
 * - 隐藏员工技能（live_host/voice_outbound）若仍为纯系统种子且启用态，平滑停用；
 * - 退役/被替换旧占位技能若仍为纯系统种子，平滑软删；
 * - 已被管理端人工改写或人工软删的技能 100% 跳过不覆盖。
 */
export async function seedOfficialAgentSkills(
  db: LingShuDb,
): Promise<SeedOfficialAgentSkillsResult> {
  let createdCount = 0;
  let upgradedCount = 0;
  let disabledCount = 0;
  let retiredCount = 0;
  let skippedCount = 0;

  await withTenantTransaction(db, PLATFORM_TENANT_ID, async (tx) => {
    const existing = await agentSkillRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
      scope: 'PLATFORM',
      includeDeleted: true,
    });
    // 活跃行优先建索引，防止历史软删行覆盖当前活跃行导致无法平滑升级
    const existingByCode = new Map<string, (typeof existing)[number]>();
    for (const s of existing) {
      const prev = existingByCode.get(s.skillCode);
      if (!prev || (prev.deletedAt !== null && s.deletedAt === null)) {
        existingByCode.set(s.skillCode, s);
      }
    }

    // 1. 29 个启用态官方技能：创建或 Zero-Overwrite 平滑升级
    for (const spec of OFFICIAL_AGENT_SKILL_SEEDS) {
      const row = existingByCode.get(spec.skillCode);
      if (!row) {
        await agentSkillRepository.create(tx, PLATFORM_TENANT_ID, {
          id: IdFactory.agentSkill(),
          skillCode: spec.skillCode,
          scope: 'PLATFORM',
          category: spec.category,
          title: spec.title,
          summary: spec.summary,
          content: spec.content,
          preparation: defaultSkillPreparation(spec.skillCode),
          sampleOutputTitle: spec.sampleOutputTitle,
          sampleOutputContent: spec.sampleOutputContent,
          starterPrompt: spec.starterPrompt,
          requiredConnectors: [],
          requiredTools: [...(spec.requiredTools ?? [])],
          requiredSystemPacks: [...(spec.requiredSystemPacks ?? [])],
          locked: false,
          enabled: true,
          actorUserId: SYSTEM_SKILL_SEED_ACTOR_ID,
        });
        createdCount += 1;
        continue;
      }

      // 已被管理端人工软删或人工改写，严禁覆盖
      if (row.deletedAt !== null || row.updatedBy !== SYSTEM_SKILL_SEED_ACTOR_ID) {
        skippedCount += 1;
        continue;
      }

      if (!isSkillDifferentFromSeed(row, spec)) {
        skippedCount += 1;
        continue;
      }

      await agentSkillRepository.update(tx, PLATFORM_TENANT_ID, row.id as AgentSkillId, {
        category: spec.category,
        title: spec.title,
        summary: spec.summary,
        content: spec.content,
        preparation: defaultSkillPreparation(spec.skillCode),
        sampleOutputTitle: spec.sampleOutputTitle,
        sampleOutputContent: spec.sampleOutputContent,
        starterPrompt: spec.starterPrompt,
        requiredTools: [...(spec.requiredTools ?? [])],
        requiredSystemPacks: [...(spec.requiredSystemPacks ?? [])],
        enabled: true,
        actorUserId: SYSTEM_SKILL_SEED_ACTOR_ID,
      });
      upgradedCount += 1;
    }

    // 2. 隐藏员工（live_host / voice_outbound）技能：纯系统种子且仍在启用态时平滑停用
    for (const hiddenCode of HIDDEN_OFFICIAL_SKILL_CODES) {
      const row = existingByCode.get(hiddenCode);
      if (!row || row.deletedAt !== null || row.updatedBy !== SYSTEM_SKILL_SEED_ACTOR_ID) {
        continue;
      }
      if (row.enabled) {
        await agentSkillRepository.update(tx, PLATFORM_TENANT_ID, row.id as AgentSkillId, {
          enabled: false,
          actorUserId: SYSTEM_SKILL_SEED_ACTOR_ID,
        });
        disabledCount += 1;
      }
    }

    // 3. 退役及旧占位技能：纯系统种子平滑软删
    for (const retiredCode of RETIRED_OFFICIAL_SKILL_CODES) {
      const row = existingByCode.get(retiredCode);
      if (!row || row.deletedAt !== null || row.updatedBy !== SYSTEM_SKILL_SEED_ACTOR_ID) {
        continue;
      }
      await agentSkillRepository.softDelete(tx, PLATFORM_TENANT_ID, row.id as AgentSkillId, SYSTEM_SKILL_SEED_ACTOR_ID);
      retiredCount += 1;
    }

    // 4. 24 个八大一级行业精选技能（scope = 'INDUSTRY'）：Zero-Overwrite 创建或平滑升级
    const existingIndustry = await agentSkillRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
      scope: 'INDUSTRY',
      includeDeleted: true,
    });
    // 行业技能按 industryCode:skillCode 复合键索引且活跃行优先
    const existingIndustryByKey = new Map<string, (typeof existingIndustry)[number]>();
    for (const s of existingIndustry) {
      const key = `${s.industryCode ?? ''}:${s.skillCode}`;
      const prev = existingIndustryByKey.get(key);
      if (!prev || (prev.deletedAt !== null && s.deletedAt === null)) {
        existingIndustryByKey.set(key, s);
      }
    }

    for (const spec of OFFICIAL_INDUSTRY_SKILL_SEEDS) {
      const row = existingIndustryByKey.get(`${spec.industryCode}:${spec.skillCode}`);
      if (!row) {
        await agentSkillRepository.create(tx, PLATFORM_TENANT_ID, {
          id: IdFactory.agentSkill(),
          skillCode: spec.skillCode,
          scope: 'INDUSTRY',
          category: spec.category,
          industryCode: spec.industryCode,
          title: spec.title,
          summary: spec.summary,
          content: spec.content,
          sampleOutputTitle: spec.sampleOutputTitle,
          sampleOutputContent: spec.sampleOutputContent,
          starterPrompt: spec.starterPrompt,
          requiredConnectors: [],
          requiredTools: [...(spec.requiredTools ?? [])],
          requiredSystemPacks: [...spec.requiredSystemPacks],
          targetAgentCodes: [...spec.targetAgentCodes],
          locked: false,
          enabled: true,
          actorUserId: SYSTEM_SKILL_SEED_ACTOR_ID,
        });
        createdCount += 1;
        continue;
      }

      if (row.deletedAt !== null || row.updatedBy !== SYSTEM_SKILL_SEED_ACTOR_ID) {
        skippedCount += 1;
        continue;
      }

      if (!isIndustrySkillDifferentFromSeed(row, spec)) {
        skippedCount += 1;
        continue;
      }

      await agentSkillRepository.update(tx, PLATFORM_TENANT_ID, row.id as AgentSkillId, {
        category: spec.category,
        title: spec.title,
        summary: spec.summary,
        content: spec.content,
        sampleOutputTitle: spec.sampleOutputTitle,
        sampleOutputContent: spec.sampleOutputContent,
        starterPrompt: spec.starterPrompt,
        requiredTools: [...(spec.requiredTools ?? [])],
        requiredSystemPacks: [...spec.requiredSystemPacks],
        targetAgentCodes: [...spec.targetAgentCodes],
        enabled: true,
        actorUserId: SYSTEM_SKILL_SEED_ACTOR_ID,
      });
      upgradedCount += 1;
    }
  });

  return { createdCount, upgradedCount, disabledCount, retiredCount, skippedCount };
}
