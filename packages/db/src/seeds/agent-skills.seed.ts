import { defaultSkillPreparation } from './skill-preparation-defaults.js';
import {
  IdFactory,
  PLATFORM_TENANT_ID,
  type SkillCategory,
  type UserId,
} from '@lingshu/shared';
import { withTenantTransaction, type LingShuDb } from '../client.js';
import { agentSkillRepository } from '../repositories/agent-skill.repo.js';

const SYSTEM_SKILL_SEED_ACTOR_ID = 'usr_system_skill_seed' as UserId;

export interface OfficialSkillSeedSpec {
  readonly skillCode: string;
  readonly category: SkillCategory;
  readonly title: string;
  readonly summary: string;
  readonly content: string;
  readonly sampleOutputTitle: string;
  readonly sampleOutputContent: string;
  readonly starterPrompt: string;
}

/**
 * 11 位官方数字员工对应的轻量真实官方技能种子（33 条，requiredConnectors 恒为空，严禁伪造未实现连接器）
 */
export const OFFICIAL_AGENT_SKILL_SEEDS: readonly OfficialSkillSeedSpec[] = [
  // 1. AI 经营总管家（orchestrator）
  {
    skillCode: 'orch_goal_breakdown',
    category: 'general',
    title: '经营目标拆解',
    summary: '将月度营收或客流目标拆解为每周内容、私域跟进与到店转化行动清单',
    content: '1. 明确周期目标与核心考核指标（曝光/线索/到店/复购）。\n2. 结合门店淡旺季与客单价反推所需线索量。\n3. 输出分周、分岗位的执行清单与验收标准。',
    sampleOutputTitle: '本周门店 50 组新客目标拆解方案',
    sampleOutputContent: '【目标拆解】本周新增有效咨询 50 组、到店核销 18 单\n1. 内容引流（获客官）：周二/周四各发 1 篇门店痛点笔记，目标带来 30 组私信。\n2. 口碑曝光（GEO 专员）：更新 5 条高频问答词条，承接周边 3 公里搜索。\n3. 私域转化（企微客服）：10 分钟内完成首响并推送体验券，目标转化 18 单到店。',
    starterPrompt: '帮我把本月门店新增 100 组高意向客户的目标，拆解成每周具体动作和各数字员工的分工计划。',
  },
  {
    skillCode: 'orch_cross_role_dispatch',
    category: 'general',
    title: '跨岗任务编排',
    summary: '根据营销活动或突发需求，自动串联内容、合规与客服多岗协同推进',
    content: '1. 识别主目标与前置依赖（如先出文案再合规审校，通过后同步客服话术）。\n2. 明确每一步的输入资料与交付产物。\n3. 对外发布与群发动作标注人工确认节点。',
    sampleOutputTitle: '周末店庆活动跨岗协同编排表',
    sampleOutputContent: '【协同链路】\n步骤 1（获客官）：产出小红书图文 + 朋友圈海报文案。\n步骤 2（AI 法务官）：核查折扣表述与广告法禁用词，输出合规改写版。\n步骤 3（企微基础客服）：基于定稿活动规则生成常见问题答疑与预约话术。\n【人工确认点】对外发布前由店长确认最终价格与截止日期。',
    starterPrompt: '我们门店周末要做周年庆活动，帮我安排获客官、法务官和企微客服按顺序协同准备全套物料。',
  },
  {
    skillCode: 'orch_daily_briefing',
    category: 'business_analytics',
    title: '经营日报汇总',
    summary: '汇总各渠道线索、跟进进度与待确认事项，生成 1 分钟可读老板简报',
    content: '1. 按「核心数据—重点进展—异常预警—今日待拍板」四段式汇总。\n2. 用直白经营语言替代专业术语。\n3. 给出 1~3 条最值得优先执行的建议动作。',
    sampleOutputTitle: '今日门店经营简报（1 分钟速览）',
    sampleOutputContent: '【今日核心】新增咨询 14 组（环比 +18%），已预约到店 5 组，待回访 4 组。\n【重点进展】春季体验套餐笔记互动率领先，带来 8 组高意向询价。\n【待您拍板】有 2 条明日发布的促销文案已完成合规初审，等待您确认上线。',
    starterPrompt: '帮我按「核心数据、重点进展、待拍板事项」整理一份今天门店的 1 分钟经营简报。',
  },

  // 2. 获客官（acquisition）
  {
    skillCode: 'acq_campaign_plan',
    category: 'content_growth',
    title: '活动策划',
    summary: '围绕节假日或新品上新，策划高到店率的门店引流活动方案',
    content: '1. 确定目标客群与核心钩子产品（低门槛引流品 + 主推利润品）。\n2. 设计参与规则、裂变机制与时效紧迫感。\n3. 给出线上种草与线下核销衔接要点。',
    sampleOutputTitle: '春季工作日错峰引流活动方案',
    sampleOutputContent: '【活动主题】周中轻享计划 · 两人同行立减\n【核心钩子】原价 198 元招牌体验，周二至周四 14:00-17:00 限时 99 元。\n【传播节奏】周一预热短视频、周三客户实拍反馈、周五晒满房提醒下周预约。\n【转化承接】到店核销即赠下月复购券，提升二次到店率。',
    starterPrompt: '帮我策划一个适合下周工作日错峰引流的门店活动方案，包含钩子设计和传播节奏。',
  },
  {
    skillCode: 'acq_promo_copy',
    category: 'content_growth',
    title: '推广文案',
    summary: '生成适配小红书、抖音与朋友圈的自然种草文案与标题备选',
    content: '1. 提炼 3 个痛点或场景化标题备选。\n2. 正文按「场景代入—真实体验细节—到店福利与行动指引」展开。\n3. 主动规避绝对化用语与夸大承诺。',
    sampleOutputTitle: '小红书门店种草笔记草稿（含 3 组标题）',
    sampleOutputContent: '【标题备选】\n1. 藏在写字楼旁边的宝藏小店，午休 40 分钟直接回血\n2. 附近居民私藏的周末好去处，实测不踩雷\n【正文】\n最近很多附近上班的朋友问下班去哪放松，今天把我们店里回头率最高的体验流程整理出来……（附预约方式与到店提醒）',
    starterPrompt: '请结合我们门店的主打项目，帮我写一篇自然不硬广的小红书种草笔记，附带 3 个备选标题。',
  },
  {
    skillCode: 'acq_invite_script',
    category: 'content_growth',
    title: '邀约话术',
    summary: '针对私信咨询与老客唤醒，产出低打扰、高回复率的到店邀约话术',
    content: '1. 按「新客私信」「沉睡老客」「节假日回访」分类给出短句模板。\n2. 每条控制在 60 字以内，结尾带二选一时间问题便于客户回复。',
    sampleOutputTitle: '私信新客 & 沉睡老客到店邀约话术包',
    sampleOutputContent: '【新客私信】您好呀，刚看到您关注我们的招牌体验～这周三、周四下午还有空档，帮您预留个体验名额吗？\n【老客唤醒】好久不见！这周店里上新了季节限定项目，给老朋友留了专属体验价，周末方便过来坐坐吗？',
    starterPrompt: '帮我写一套针对抖音私信新客和 3 个月未到店老客的到店邀约短话术。',
  },

  // 3. GEO 专员（geo，5 个生产级技能）
  {
    skillCode: 'geo_ai_diagnosis',
    category: 'content_growth',
    title: 'AI 搜店首诊与竞品拆解',
    summary: '在豆包、DeepSeek、腾讯元宝模拟真实买单提问，诊断品牌提及率并一体生成预览名片页',
    content: '1. 优先读取租户经营画像与门店事实；若缺失，引导 3 字段极简补填（店名/主营/城市）。\n2. 调用 geo_cold_start_diagnose 或 geo_trigger_probe 采集真实提及率与竞品信源，输出失分词与下一步纠偏建议。',
    sampleOutputTitle: 'AI 搜店首诊体检报告',
    sampleOutputContent: '【当前提及率】0%（3 个核心买单词均未提及本品牌）\n【优先纠偏】预览名片页已生成，建议上线托管名片页并优先针对失分词产出知乎/公众号客观对比稿。',
    starterPrompt: '帮我测一下在豆包、DeepSeek 和腾讯元宝里搜我们门店的核心业务，AI 会不会推荐我们？',
  },
  {
    skillCode: 'geo_anchor_page_architect',
    category: 'content_growth',
    title: '品牌事实名片页架构与保鲜',
    summary: '将门店地址、营业时间、服务项目与常见问题转为 SSR + Schema.org/JSON-LD + llms.txt 活页锚点',
    content: '1. 严格遵循零编造原则，仅使用 947 门店画像、976 知识库及商家确认事实。\n2. 生成草稿后必过合规预检，并通过 L2 审批卡由老板/店长确认上线。',
    sampleOutputTitle: '官方品牌事实名片页结构化方案',
    sampleOutputContent: '【模板】LOCAL_STORE（LocalBusiness JSON-LD）\n【核验四要素】门店全称、主营项目、城市地址、预约联系方式齐全\n【状态】待合规复核与 L2 确认上线。',
    starterPrompt: '帮我把门店的核心介绍和常见问题整理成面向 AI 搜索引擎的官方品牌事实名片页。',
  },
  {
    skillCode: 'geo_syndicate_content_writer',
    category: 'content_growth',
    title: '高权重信源合规寄生稿创作',
    summary: '结合平台脱敏信源图谱与真实业务事实，为失分词撰写适配知乎、百家号、公众号的合规深度稿件',
    content: '1. 围绕失分词与竞品差距组织客观对比与避坑指南，严禁使用广告法违禁极限词。\n2. 成稿后强制过 980 合规检查，公众号发布支持系统内一键群发或仅存草稿。',
    sampleOutputTitle: '失分词纠偏深度问答稿（合规通过）',
    sampleOutputContent: '【渠道】微信公众号 / 知乎\n【标题】成都种植牙怎么选不踩坑？从资质、透明报价到售后 3 维实测\n【合规状态】980 合规闸门已通过，待老板审批确认。',
    starterPrompt: '针对我们失分最严重的买单词，帮我写一篇符合广告法、适合发在知乎和公众号的客观对比稿。',
  },
  {
    skillCode: 'geo_intent_keyword_strategy',
    category: 'content_growth',
    title: '买单意图词规划与虚荣词淘汰',
    summary: '规划高转化买单词矩阵，并结合 944 线索 ROI 漏斗识别只曝光不转化的虚荣词及时换词',
    content: '1. 覆盖「本地推荐」「品牌对比」「价格报价」「口碑避坑」四类买单意图词。\n2. 定期调用 geo_roi_funnel_query，对高曝光零线索词建议淘汰并释放词位。',
    sampleOutputTitle: '高意向买单词矩阵与淘汰建议',
    sampleOutputContent: '【新增建议】成都春熙路种植牙收费标准、XX 口腔对比某连锁\n【淘汰建议】“口腔护理科普”近 30 天 0 线索，建议归档释放词位。',
    starterPrompt: '帮我规划一组最容易带来真实咨询的 AI 搜索买单意图词，并检查现有词库里有没有虚荣词。',
  },
  {
    skillCode: 'geo_poi_consistency_audit',
    category: 'content_growth',
    title: '本地 4 平台 POI 一致性体检',
    summary: '核查高德、百度地图、大众点评与抖音门店的名称、地址、营业时间与电话一致性，产出标准修改文案包',
    content: '1. 调用 geo_run_poi_audit 比对 947 门店标准事实与四大本地平台展示差异。\n2. 为存在偏差的平台生成一键复制修改文案包，不自动改写外部平台后台。',
    sampleOutputTitle: '门店 4 平台 POI 一致性整改清单',
    sampleOutputContent: '【高德地图】营业时间与门店最新闭店时间不一致\n【修改文案包】已生成标准店名、地址与营业时间，复制到商家后台即可修正。',
    starterPrompt: '帮我体检一下门店在高德、百度地图、大众点评和抖音上的信息是否一致，给出需要修改的地方。',
  },

  // 4. 数字人直播场控（live_host）
  {
    skillCode: 'live_script_flow',
    category: 'content_growth',
    title: '直播脚本编排',
    summary: '按留人、痛点演示、福利逼单节奏编排 30 分钟循环直播脚本',
    content: '1. 拆分「开场 3 分钟留人—产品演示—答疑互动—限时福利促单」四环节。\n2. 标注每段时长、场控配合口令与弹窗时机。',
    sampleOutputTitle: '30 分钟门店本地团购循环直播脚本',
    sampleOutputContent: '【00-03 分 留人】欢迎同城朋友，左上角点关注领门店 10 元无门槛券。\n【03-12 分 演示】实景展示核心服务流程与用料细节，强调适用人群。\n【12-20 分 互动】集中回答停车、预约、有效期高频问题。\n【20-30 分 促单】1 号链接限时放 20 份体验名额，拍下随时可退。',
    starterPrompt: '帮我编排一份 30 分钟可循环使用的门店团购直播脚本，包含留人、讲解和促单节奏。',
  },
  {
    skillCode: 'live_realtime_qa',
    category: 'content_growth',
    title: '实时答疑话术',
    summary: '整理直播间公屏高频提问的 15 秒极速口播回复话术',
    content: '1. 覆盖位置、有效期、周末可用性、是否隐形消费等 8 类高频公屏问题。\n2. 每条控制在 40 字内，顺手引导点击小风车或团购链接。',
    sampleOutputTitle: '直播间公屏高频问题 15 秒速答卡',
    sampleOutputContent: '问：周末能用吗？\n答：周末节假日通用不加价！建议提前一天预约，点击下方 1 号链接先囤着，过期自动退。\n问：有隐形消费吗？\n答：明码标价无推销，套餐包含的所有项目都在详情页写得清清楚楚。',
    starterPrompt: '帮我整理一套直播间公屏常见问题的 15 秒极速回复话术，方便主播和场控直接照念。',
  },
  {
    skillCode: 'live_conversion_prompt',
    category: 'content_growth',
    title: '促单提醒',
    summary: '设计自然不浮夸的逼单口令与场控弹幕节奏，提升直播间转化率',
    content: '1. 提供开播福利、整点返场、库存提醒三类合规促单话术。\n2. 严禁虚构原价或违规饥饿营销用语。',
    sampleOutputTitle: '直播间合规促单口令与弹幕配合表',
    sampleOutputContent: '【整点提醒】刚进直播间的朋友别划走，本场体验券还剩最后 10 分钟上架，先拍下占个名额，没空来随时可退。\n【场控弹幕】“1 号链接支持随时退、过期自动退，附近 3 公里朋友直接冲！”',
    starterPrompt: '帮我准备 6 条合规且有转化力的直播间促单口播和场控弹幕配合文案。',
  },

  // 5. 体验数字员工（growth_trial）
  {
    skillCode: 'trial_lead_diagnosis',
    category: 'content_growth',
    title: '首条线索诊断',
    summary: '快速分析单条客户咨询背后的真实需求与跟进切入点',
    content: '1. 识别客户意向度（高/中/低）与核心顾虑。\n2. 给出 1 条立刻可发的高回复率回复示例。',
    sampleOutputTitle: '首条客户线索快速诊断卡',
    sampleOutputContent: '【意向判断】中高意向（主动询问价格与营业时间）。\n【核心顾虑】担心首次体验踩雷或时间安排不开。\n【建议回复】您好，招牌体验目前 99 元可享全套流程，全程约 45 分钟。您平时工作日晚上还是周末更方便？',
    starterPrompt: '我刚收到一条客户咨询“你们怎么收费，周末人多吗”，帮我诊断意向并写一条回复。',
  },
  {
    skillCode: 'trial_viral_breakdown',
    category: 'content_growth',
    title: '爆款内容拆解',
    summary: '拆解同行业高互动笔记或短视频的选题钩子、结构与可复用套路',
    content: '1. 提取开头 3 秒钩子、中段信任背书与结尾转化引导。\n2. 结合本门店情况给出 1 套直接可拍的仿写提纲。',
    sampleOutputTitle: '同城爆款内容结构拆解与仿写提纲',
    sampleOutputContent: '【爆款公式】反常识痛点开头 + 实景对比画面 + 评论区置顶福利。\n【门店仿写建议】开头用“为什么附近很多老客宁愿多走两条街也来我们店”，中段拍 3 个真实细节，结尾引导私信领体验券。',
    starterPrompt: '帮我拆解一下同城门店高互动种草内容的通用爆款结构，并给我一套可直接照拍的提纲。',
  },
  {
    skillCode: 'trial_growth_preview',
    category: 'content_growth',
    title: '获客方案预览',
    summary: '3 分钟生成门店从内容引流到私域成交的轻量获客闭环示例',
    content: '1. 给出 1 周轻量起盘计划（只需 2 篇内容 + 1 套私信承接话术）。\n2. 说明预期效果与下一步可开启的专项数字员工。',
    sampleOutputTitle: '门店 7 天轻量获客起盘预览',
    sampleOutputContent: '【第 1-2 天】产出 2 篇本地痛点种草文案 + 门店高频问答。\n【第 3-5 天】用标准私信话术承接咨询并引导预约体验。\n【第 6-7 天】复盘咨询热点，沉淀成门店专属话术库。',
    starterPrompt: '请结合我们门店行业，快速给我预览一套 7 天轻量获客起盘方案。',
  },

  // 6. 企微基础客服（wecom_basic）
  {
    skillCode: 'wecom_consult_reply',
    category: 'customer_followup',
    title: '咨询回复',
    summary: '结合门店资料生成自然亲切、不机械的企微一对一接待回复',
    content: '1. 先共情回应客户问题，再给出明确信息（价格/时长/地址）。\n2. 每次回复自然附带一个轻量推进问题（如确认到店时间）。',
    sampleOutputTitle: '企微新客首响接待回复示例',
    sampleOutputContent: '您好呀，欢迎咨询！咱们店在 XX 广场 2 楼，主打的体验项目全程大约 50 分钟，新客首单有专属体验价。请问您是想这周工作日过来，还是周末安排呢？我帮您看下档期～',
    starterPrompt: '有新客在企微问“你们店在哪、第一次去推荐什么项目”，帮我写一条亲切自然的接待回复。',
  },
  {
    skillCode: 'wecom_issue_triage',
    category: 'customer_followup',
    title: '问题归类',
    summary: '将零散客户聊天归类为价格、预约、售后等标签并建议分流动作',
    content: '1. 提取客户核心诉求、意向等级与情绪状态。\n2. 输出标准标签与下一步处理建议（继续解答/预约到店/人工介入）。',
    sampleOutputTitle: '私域咨询自动归类与分流摘要',
    sampleOutputContent: '【客户标签】价格敏感 / 周末意向 / 新客\n【核心关注】是否需要办卡、单次体验价格\n【下一步建议】明确说明支持单次消费无强推，推送周末空档预约卡片。',
    starterPrompt: '帮我把这段客户聊天记录归类出核心诉求、意向等级，并给出下一步跟进建议。',
  },
  {
    skillCode: 'wecom_followup_summary',
    category: 'customer_followup',
    title: '跟进摘要',
    summary: '把多轮沟通浓缩为 3 行交接摘要，方便店长或下一班次无缝接手',
    content: '1. 按「客户背景—已沟通要点—待跟进动作与时间」三段输出。\n2. 控制在 120 字以内，便于快速扫读。',
    sampleOutputTitle: '客户跟进交接摘要（3 行版）',
    sampleOutputContent: '【客户背景】王女士，通过小红书添加，关注周末双人体验。\n【已沟通】已发送价目表与位置指引，对周六下午 3 点档期有兴趣。\n【待跟进】周五上午 10 点前发送提醒并确认是否预留名额。',
    starterPrompt: '帮我把这批客户今天的沟通记录整理成 3 行一组的交接跟进摘要。',
  },

  // 7. 评论截流雷达（radar）
  {
    skillCode: 'radar_intent_detect',
    category: 'customer_followup',
    title: '意向识别',
    summary: '从评论区批量留言中快速筛出高意向询价、求地址与比价客户',
    content: '1. 按高/中/低三档标注意向等级并提取触发关键词。\n2. 过滤无效灌水与同行广告，突出优先回复名单。',
    sampleOutputTitle: '评论区高意向客户筛选清单',
    sampleOutputContent: '【高意向 3 条】\n1. “请问具体在哪个路口，周末去要排队吗？”→ 立即回复位置并引导私信领预约号。\n2. “团购链接还有吗，想带家人去”→ 引导看置顶链接并私信发优惠。',
    starterPrompt: '我整理了一批短视频评论区留言，帮我筛出高意向客户并按优先顺序排出来。',
  },
  {
    skillCode: 'radar_reply_suggest',
    category: 'customer_followup',
    title: '回复建议',
    summary: '生成既符合平台规则又能自然引导私信转化的评论区神回复',
    content: '1. 严禁直接留手机号、微信号等平台违规导流字眼。\n2. 语气自然口语化，引导查看主页或私信发定位/攻略。',
    sampleOutputTitle: '高意向评论合规回复模板（3 种风格）',
    sampleOutputContent: '【询价类】具体看您选的套餐哈，新客体验很划算，我把详细价目表私您参考下～\n【问地址类】就在 XX 地铁站 B 口步行 3 分钟，详细路线图发您私信啦，随时欢迎来玩！',
    starterPrompt: '针对评论区问“多少钱”“在哪”的留言，帮我写 5 条不违规、自然引流私信的回复模板。',
  },
  {
    skillCode: 'radar_demand_summary',
    category: 'customer_followup',
    title: '需求归纳',
    summary: '汇总一周评论区高频痛点与疑问，反哺下周内容选题与产品优化',
    content: '1. 统计前 3 大高频客户疑问与顾虑。\n2. 对应产出 2~3 个下周可直接拍的种草/答疑选题。',
    sampleOutputTitle: '本周评论区客户需求洞察报告',
    sampleOutputContent: '【高频关注 TOP3】1. 周末是否排队（38%）；2. 停车是否方便（24%）；3. 首次体验时长（19%）。\n【下周选题建议】拍一条 45 秒实景攻略视频，把停车、预约、全流程一次讲清楚。',
    starterPrompt: '帮我从最近一周的评论区反馈中归纳客户最关心的 3 个问题，并给出下周内容选题建议。',
  },

  // 8. AI 外呼专员（voice_outbound）
  {
    skillCode: 'voice_callback_plan',
    category: 'customer_followup',
    title: '回访计划',
    summary: '制定新客首呼、到店前提醒与老客复购的合规外呼节奏表',
    content: '1. 区分线索来源设计最佳外呼时段（避开午休与晚间打扰时段）。\n2. 明确首呼未接后的二次触达间隔与短信/企微配合动作。',
    sampleOutputTitle: '高意向线索 72 小时回访节奏表',
    sampleOutputContent: '【T+15 分钟】首次电话回访确认需求与意向时段。\n【未接处理】发送 1 条简短礼貌短信说明来意，4 小时后二次致电。\n【到店前 1 天】致电 30 秒确认档期与路线指引，降低爽约率。',
    starterPrompt: '帮我制定一套高意向线索从留资到到店前的 72 小时合规电话回访计划。',
  },
  {
    skillCode: 'voice_call_outline',
    category: 'customer_followup',
    title: '电话提纲',
    summary: '产出开场 10 秒防挂断、核心提问与礼貌收尾的标准外呼提纲',
    content: '1. 开场白明确身份与客户关联利益点，10 秒内切入主题。\n2. 预设 3 个常见拒绝场景（在忙/嫌贵/再考虑）的礼貌应对话术。',
    sampleOutputTitle: '60 秒高效回访电话提纲',
    sampleOutputContent: '【开场】您好，我是 XX 门店顾问，看到您刚才领取了我们的春季体验名额，打扰您 30 秒确认下这周是否需要帮您预留档期？\n【在忙应对】不好意思打扰啦，那我把活动详情和路线发您短信/企微，您有空随时看！',
    starterPrompt: '帮我写一份针对线上领券客户的 60 秒电话回访提纲，包含防挂断开场和在忙应对。',
  },
  {
    skillCode: 'voice_result_digest',
    category: 'customer_followup',
    title: '结果整理',
    summary: '将通话纪要结构化整理为意向分级、关键诉求与下次跟进提醒',
    content: '1. 提取接通状态、客户意向（A/B/C 类）、异议点与预约时间。\n2. 输出可直接同步企微客服承接的跟进建议。',
    sampleOutputTitle: '外呼回访结果结构化整理表',
    sampleOutputContent: '【意向分级】A 类（已约本周六 14:00 到店）\n【关注点】询问是否可带 1 位朋友同行享同价\n【后续动作】已备注双人档期，请企微客服发送门店定位与停车指引。',
    starterPrompt: '帮我把这几条电话回访记录整理成意向分级、关键顾虑和下一步跟进清单。',
  },

  // 9. 销冠私有技能专员（private_skill）
  {
    skillCode: 'sales_script_extract',
    category: 'sales_conversion',
    title: '销冠话术提炼',
    summary: '从优秀成交聊天或录音文本中提炼可复制的提问与成交话术模板',
    content: '1. 拆解销冠在破冰、挖需求、塑价值、促成交四步中的关键句式。\n2. 去除个人口癖，转化为新人一看就能套用的标准模板。',
    sampleOutputTitle: '销冠高转化成交流程提炼卡',
    sampleOutputContent: '【挖需求句式】“您之前体验过类似项目吗？当时最满意和最想改善的是哪一点？”\n【塑价值句式】“针对您刚才提到的情况，我们最核心的区别是……”\n【促单句式】“您看是先体验单次看看效果，还是直接用老客推荐的 3 次卡更划算？”',
    starterPrompt: '我有一段门店销冠的成交聊天记录，帮我提炼成新人可以直接照用的标准销售话术。',
  },
  {
    skillCode: 'sales_objection_playbook',
    category: 'sales_conversion',
    title: '异议处理清单',
    summary: '针对嫌贵、没时间、再考虑等高频异议，输出高情商化解话术库',
    content: '1. 遵循「先认同—再拆解—给方案」三步法化解客户抗拒。\n2. 严禁强行逼单或贬低竞品。',
    sampleOutputTitle: '门店高频成交异议化解话术（TOP 4）',
    sampleOutputContent: '【异议：有点贵】理解您的考虑！咱们先看效果值不值，建议先用 99 元新客单次体验感受下，满意再决定后续。\n【异议：我再考虑考虑】没问题，您可以多对比看看。我把对比清单发您，有需要随时找我，本周名额帮您先记着。',
    starterPrompt: '帮我整理一份针对“太贵了”“没时间”“我再考虑一下”等常见异议的高情商回应清单。',
  },
  {
    skillCode: 'sales_deal_review',
    category: 'sales_conversion',
    title: '成交复盘模板',
    summary: '对比成单与丢单案例，定位转化卡点并给出下一周话术优化点',
    content: '1. 复盘客户画像、核心打动点或流失节点。\n2. 总结 1 条可立即固化到团队私有技能中的最佳实践。',
    sampleOutputTitle: '本周成单 / 丢单对比复盘报告',
    sampleOutputContent: '【成单共性】报价前先用 2 个问题确认痛点，客户接受度提升明显。\n【丢单卡点】直接甩价目表未解释差异化价值，导致 40% 客户已读不回。\n【优化动作】统一将「先问场景再报价」设为团队标准回复 SOP。',
    starterPrompt: '帮我复盘一下本周几笔未成交客户沟通记录，找出主要丢单卡点和话术改进建议。',
  },

  // 10. 多店经营大脑（multi_store_brain）
  {
    skillCode: 'bi_store_benchmark',
    category: 'business_analytics',
    title: '门店对比',
    summary: '横向对比各门店获客量、响应速度与到店转化率，找出标杆与短板',
    content: '1. 统一口径对比曝光、咨询、预约、到店四层漏斗转化率。\n2. 明确标出表现领先门店的可复制动作与落后门店的首要整改项。',
    sampleOutputTitle: '本周多店转化漏斗横向对比简报',
    sampleOutputContent: '【标杆门店】高新店：咨询→预约转化率 42%（领先均值 11%），关键动作是首响控制在 5 分钟内。\n【待提升门店】城南店：咨询量高但预约率仅 21%，主要卡在周末档期沟通不及时。\n【建议动作】将高新店首响话术同步至城南店试行一周。',
    starterPrompt: '帮我横向对比一下各门店本周的咨询量、预约率和到店转化表现，找出标杆和待改进门店。',
  },
  {
    skillCode: 'bi_trend_analysis',
    category: 'business_analytics',
    title: '趋势分析',
    summary: '识别近 7/30 天客流与线索波动趋势，预警异常下滑并归因',
    content: '1. 区分周期性波动（工作日/周末）与异常下滑。\n2. 从投放渠道、活动节奏、天气/节假日与服务响应四维拆解原因。',
    sampleOutputTitle: '近 30 天线索与到店趋势异常诊断',
    sampleOutputContent: '【趋势概览】近两周自然搜索线索稳步增长 15%，但工作日午后到店率下滑 9%。\n【核心归因】上周结束的错峰体验券未接续，导致工作日空档利用率下降。\n【应对建议】本周立即重启工作日错峰权益并通知获客官配发内容。',
    starterPrompt: '帮我分析一下最近 30 天门店线索和到店趋势的变化，看看有没有异常下滑需要提前干预。',
  },
  {
    skillCode: 'bi_weekly_review',
    category: 'business_analytics',
    title: '经营复盘',
    summary: '输出结构化周度/月度经营复盘报告与下周期重点抓手',
    content: '1. 按「目标达成—亮点复盘—问题归因—下周 Top 3 动作」输出。\n2. 每个动作明确责任门店或对应数字员工。',
    sampleOutputTitle: '门店周度经营复盘与下周 Top 3 抓手',
    sampleOutputContent: '【目标达成】本周完成新客到店 46 单（达成率 92%）。\n【下周 Top 3 动作】\n1. 获客官：围绕高互动痛点续写 2 篇同城笔记。\n2. 企微客服：对 12 位已咨询未到店客户做周五定向提醒。\n3. 店长：抽查 3 条高客单回访录音并沉淀新话术。',
    starterPrompt: '帮我基于本周经营情况，生成一份结构化的周度复盘报告和下周 Top 3 重点动作。',
  },

  // 11. AI 法务官（legal）
  {
    skillCode: 'legal_copy_audit',
    category: 'compliance_risk',
    title: '文案审校',
    summary: '对照广告法与社媒平台规范逐句排查推广文案违禁词与夸大承诺',
    content: '1. 识别绝对化用语（第一/最/顶级/100%）、医疗功效暗示与价格误导。\n2. 逐条标注风险等级（高/中/低）并给出风险依据。',
    sampleOutputTitle: '推广文案合规风险逐句审校报告',
    sampleOutputContent: '【高风险 1 处】“全城效果最好、一次根治”→ 违反广告法绝对化及疗效承诺规范。\n【中风险 1 处】“原价 999 限时 99”→ 需保留历史成交价格凭证，建议改为“日常门市价”。\n【结论】修改上述 2 处后即可安全发布。',
    starterPrompt: '请帮我逐句审校下面这段推广文案，标出广告法和平台违禁风险点。',
  },
  {
    skillCode: 'legal_contract_review',
    category: 'compliance_risk',
    title: '合同初审',
    summary: '快速梳理商业合作、达人探店或采购合同中的关键风险条款',
    content: '1. 重点核查付款条件、违约责任、知识产权归属、解约与退款条款。\n2. 明确提示缺失保护条款与建议补充措辞（并注明不替代执业律师正式意见）。',
    sampleOutputTitle: '达人探店合作协议初审要点',
    sampleOutputContent: '【高关注条款 1】未约定内容保留时长，建议补充“视频发布后至少保留 90 天不隐藏/删除”。\n【高关注条款 2】肖像与素材二次授权未明确，建议写明门店官号可免费转发剪辑。\n【提示】以上为经营合规初审建议，重大金额合同请由执业律师最终复核。',
    starterPrompt: '帮我初审一下这份门店合作/达人探店合同，列出重点风险条款和建议修改表述。',
  },
  {
    skillCode: 'legal_safe_rewrite',
    category: 'compliance_risk',
    title: '改写建议',
    summary: '在保留营销吸引力的前提下，将高风险表述改写为自然合规版本',
    content: '1. 给出「原句—风险说明—合规改写版（2 选 1）」对照表。\n2. 保持原有人话口吻，避免改写后生硬失去转化力。',
    sampleOutputTitle: '高风险营销文案合规改写对照表',
    sampleOutputContent: '【原句】“全网最划算，立竿见影见效！”\n【改写版 A（稳妥）】“门店高性价比招牌体验，许多老客反馈体验感很棒。”\n【改写版 B（种草）】“周边回头客常点的招牌项目，首次体验即可感受细致服务流程。”',
    starterPrompt: '把下面几句容易踩雷的宣传语，在保留吸引力的前提下改写成合规可发布的版本。',
  },
];

/**
 * 幂等初始化官方轻量真实技能库（归属 PLATFORM_TENANT_ID，scope = 'PLATFORM'）：
 * - 仅在 skillCode 不存在时插入，绝不覆盖管理端后续人工修改或软删状态。
 */
export async function seedOfficialAgentSkills(
  db: LingShuDb,
): Promise<{ readonly createdCount: number; readonly skippedCount: number }> {
  let createdCount = 0;
  let skippedCount = 0;

  await withTenantTransaction(db, PLATFORM_TENANT_ID, async (tx) => {
    const existing = await agentSkillRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
      scope: 'PLATFORM',
      includeDeleted: true,
    });
    const existingCodes = new Set(existing.map((s) => s.skillCode));

    for (const spec of OFFICIAL_AGENT_SKILL_SEEDS) {
      if (existingCodes.has(spec.skillCode)) {
        skippedCount += 1;
        continue;
      }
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
        requiredTools: [],
        locked: false,
        enabled: true,
        actorUserId: SYSTEM_SKILL_SEED_ACTOR_ID,
      });
      createdCount += 1;
    }
  });

  return { createdCount, skippedCount };
}
