import { OFFICIAL_KB_IDS, type KbDocumentId } from '@lingshu/shared';
import type { OfficialKbSeedSpec } from '../official-kb-types.js';

/** 行业官方知识包 6：文旅休闲（覆盖 hotel_homestay / scenic_camping / sports_fitness） */
export const IND_CULTURE_TOURISM_KB: OfficialKbSeedSpec = {
  id: OFFICIAL_KB_IDS.IND_CULTURE_TOURISM,
  name: '文旅休闲种草引流与淡季填谷知识包',
  description: '覆盖住宿退改与健身预付卡合规红线、民宿酒店/景区露营/运动健身三赛道买单词、淡季填谷日历及高频异议问答。',
  icon: 'compass',
  industry: 'culture_tourism',
  bizScope: 'general',
  documents: [
    {
      id: 'kbdoc_off_ct_01' as KbDocumentId,
      title: '住宿退改政策、景区宣传与运动健身预付卡合规红线',
      audience: 'internal_ops',
      subIndustry: 'all',
      content: `# 住宿退改政策、景区宣传与运动健身预付卡合规红线

## 一、核心合规红线
- **实景一致防照骗投诉**：民宿/酒店房型面积、床型、窗景、是否含早与停车政策须如实标注；严禁拿网图或过度拉宽镜头误导顾客。
- **退改规则首屏明示**：节假日阶梯退改、不可免费取消的时点必须在下单前清晰告知，禁止事后临时扣全款。
- **运动健身合规**：严禁写「7 天瘦 10 斤、包瘦身、治颈椎腰椎病」等医疗/夸大承诺；年卡与私教课须写清有效期、请假停卡与退费规则。`,
    },
    {
      id: 'kbdoc_off_ct_02' as KbDocumentId,
      title: '民宿酒店（hotel_homestay）氛围种草与 OTA 转直订',
      audience: 'internal_ops',
      subIndustry: 'hotel_homestay',
      content: `# 民宿酒店氛围种草与 OTA 转直订

## 一、核心买单词母库
- 【目的地】周末亲子民宿推荐、【景区周边】干净高颜值酒店、可带宠物/带私汤民宿、适合团建包栋的民宿。

## 二、OTA 高佣客转企微直订路径
- 客人入住办理时加管家企微，第一时间发「本地人不踩雷美食地图 + 景点错峰攻略」建立高好感；离店后赠送「老客及亲友直订专属礼遇（免费升级房型/延迟退房/欢迎果盘）」，将复购与转介绍沉淀为 0 佣金直订。`,
    },
    {
      id: 'kbdoc_off_ct_03' as KbDocumentId,
      title: '景区露营（scenic_camping）买单词与在地攻略模板',
      audience: 'internal_ops',
      subIndustry: 'scenic_camping',
      content: `# 景区露营买单词与在地攻略模板

## 一、核心买单词母库
- 【城市周边】1 小时车程露营地、拎包入住轻奢营地、适合带娃放电的周末去处、公司户外团建草坪场地。

## 二、高收藏攻略写法
- 按「交通耗时 + 停车与卫生间条件 + 必拍机位 + 一天轻松行程表 + 穿搭/防晒贴士」组织，真实解决出游决策焦虑。`,
    },
    {
      id: 'kbdoc_off_ct_04' as KbDocumentId,
      title: '运动健身（sports_fitness）买单词与体验转化',
      audience: 'internal_ops',
      subIndustry: 'sports_fitness',
      content: `# 运动健身买单词与体验转化

## 一、核心买单词母库
- 【商圈】不推销的健身房/普拉提馆、零基础体态改善体验课、上班族午休/下班团课、按次付费月付健身工作室。

## 二、降低办卡恐惧的核心卖点
- 主推「月付/小次卡体验 + 首次免费体测评估 + 无硬性推销承诺」，用一次愉快的专业体验赢得续卡。`,
    },
    {
      id: 'kbdoc_off_ct_05' as KbDocumentId,
      title: '周末波峰 vs 工作日淡季填谷与四季出游日历',
      audience: 'internal_ops',
      subIndustry: 'all',
      content: `# 周末波峰 vs 工作日淡季填谷与四季出游日历

- **工作日填谷 3 招**：面向周边企业推「周二至周四团建包场/会议度假套餐」、面向银发/自由职业推「错峰连住 2 晚礼遇」、健身场馆推「白天错峰次卡」。
- **四季高转化节点**：春季赏花踏青（3-5 月）、暑期避暑戏水亲子游（6-8 月）、秋日露营红叶与中秋国庆（9-11 月）、冬季温泉滑雪与企业年会（12-2 月）。`,
    },
  ],
  qaSet: {
    id: 'kbdoc_off_ct_qa' as KbDocumentId,
    title: '文旅住宿与运动休闲高频游客咨询标准问答（对外客）',
    audience: 'customer_facing',
    subIndustry: 'all',
    items: [
      {
        question: '直接找你们预订和在美团/携程等平台订有什么区别？',
        similarQuestions: ['直订更便宜吗', '和OTA比有什么优势'],
        answer: '直接联系我们预订价格公开透明，且通常能为您优先协调更心仪的房型/时段，老客直订还能享受专属管家服务与灵活礼遇，具体以当期公示政策为准。',
      },
      {
        question: '预订后如果行程有变，可以免费退改吗？',
        similarQuestions: ['怎么取消订单', '下雨能改期吗'],
        answer: '具体免费退改时限以您预订房型/活动当期公示规则为准。若遇天气等特殊情况需要调整日期，提前联系管家，我们在规则允许范围内尽量为您协调改期。',
      },
      {
        question: '适合带老人、小孩或者宠物一起来吗？',
        similarQuestions: ['宠物友好吗', '有儿童玩的地方吗'],
        answer: '您告诉我同行人员构成（如儿童年龄或宠物品种体型），我马上为您核对对应的适老设施、亲子项目或宠物入住须知，提前帮您做好准备。',
      },
      {
        question: '交通方便吗？自驾有免费停车场和充电桩吗？',
        similarQuestions: ['怎么去', '好停车吗', '电车能充电吗'],
        answer: '您告诉我出发位置和交通方式，我把最顺路的导航定位、免费停车信息以及附近充电桩情况直接发给您。',
      },
      {
        question: '房间或场地实际和照片一样吗？卫生条件怎么样？',
        similarQuestions: ['是不是照骗', '干净吗'],
        answer: '我们所有展示图均为实景拍摄，严格落实一客一换与规范布草消杀，您也可以告诉我关注的房型，我发近期手机实拍小视频给您参考。',
      },
      {
        question: '附近有什么好吃好玩的？你们提供早餐或晚餐吗？',
        similarQuestions: ['含早餐吗', '周边攻略'],
        answer: '餐饮包含情况以套餐明细为准；预订确认后管家会把整理好的「本地人私藏美食与错峰游玩攻略」发给您，让您少走弯路。',
      },
      {
        question: '公司团建或大家庭聚会可以包栋/包场吗？',
        similarQuestions: ['20人团建怎么安排', '可以做会议和烧烤吗'],
        answer: '非常欢迎！您告诉我大概人数、日期、预算以及是否需要会议/餐饮/拓展配套，我马上为您定制一份省心的包场方案。',
      },
      {
        question: '健身/运动体验课需要自己带装备吗？零基础能跟上吗？',
        similarQuestions: ['新手能练吗', '要带运动鞋吗'],
        answer: '零基础完全可以！教练会根据您的体能和目标控制强度。一般穿舒适透气运动服和运动鞋即可，店内基础器械与饮水都为您备好了。',
      },
      {
        question: '办理入住和退房时间是几点？可以寄存行李吗？',
        similarQuestions: ['能提前入住吗', '延迟退房怎么算'],
        answer: '常规入住与退房时间以门店公示为准；提前到达或退房后均可免费寄存行李，如当日房态允许也会尽量为您协调提前入住或延时退房。',
      },
      {
        question: '周末还有空房/空档期吗？怎么锁定？',
        similarQuestions: ['这周六有房吗', '怎么预约场次'],
        answer: '周末与节假日档期较紧张，您把具体日期、人数和心仪房型/课程发我，我立刻为您查实时余位并帮您预留。',
      },
    ],
  },
};
