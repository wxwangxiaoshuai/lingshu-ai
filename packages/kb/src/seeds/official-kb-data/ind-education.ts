import { OFFICIAL_KB_IDS, type KbDocumentId } from '@lingshu/shared';
import type { OfficialKbSeedSpec } from '../official-kb-types.js';

/** 行业官方知识包 4：教育培训（覆盖 vocational_exam / youth_quality / language_abroad） */
export const IND_EDUCATION_KB: OfficialKbSeedSpec = {
  id: OFFICIAL_KB_IDS.IND_EDUCATION,
  name: '教育培训合规招生与续费裂变知识包',
  description: '覆盖教培广告合规高压线、职业考证/少儿素质/语言留学三赛道资料包钩子与买单词、招生续费日历及家长高频异议问答。',
  icon: 'graduation-cap',
  industry: 'education',
  bizScope: 'general',
  documents: [
    {
      id: 'kbdoc_off_edu_01' as KbDocumentId,
      title: '教培行业广告合规高压线与安全替代表述',
      audience: 'internal_ops',
      subIndustry: 'all',
      content: `# 教培行业广告合规高压线与安全替代表述

## 一、必须严守的四大广告红线
1. **严禁承诺通过率与保就业**：绝对禁止写「包过、不过全退、提分 30+、保录取、100% 拿证、高薪包就业」，改为「系统备考规划、阶段模考测评、全程督学答疑、历年真题精讲」。
2. **严禁利用受益者/名师做虚假保证**：不得虚构「名校命题组专家」「押题命中率 95%」或用学员/家长形象做保证性效果承诺。
3. **严禁制造教育焦虑**：禁止出现「不学就落后、输在起跑线、考不上就没出路」等贩卖焦虑文案。
4. **收费与退费合规**：严禁虚构高额原价制造大额折扣假象；课包时长、单价、师资与退费约定须在签约前透明公示。`,
    },
    {
      id: 'kbdoc_off_edu_02' as KbDocumentId,
      title: '职业考证（vocational_exam）资料包钩子与买单词',
      audience: 'internal_ops',
      subIndustry: 'vocational_exam',
      content: `# 职业考证资料包钩子与买单词

## 一、核心买单词母库
- 2026 【证书名】报名条件与考试时间、零基础备考【证书名】怎么规划、在职备考每天学 1 小时来得及吗、【城市】靠谱考证培训班怎么挑。

## 二、高转化引流资料包设计
- 用「最新考纲变化对照表 + 高频错题集 + 30 天在职打卡计划表」替代直接卖课，评论/私信领取后通过 1 对 1 基础测评自然衔接体验课。`,
    },
    {
      id: 'kbdoc_off_edu_03' as KbDocumentId,
      title: '少儿素质（youth_quality）买单词与家长信任建立',
      audience: 'internal_ops',
      subIndustry: 'youth_quality',
      content: `# 少儿素质买单词与家长信任建立

## 一、核心买单词母库
- 【商圈】少儿编程/美术/口才/体能体验课推荐、几岁开始学【兴趣班】合适、怎么判断孩子有没有兴趣、周末素质课怎么排不累。

## 二、让家长放心的 3 个核心动作
- 试听课后 2 小时内发「孩子课堂高光实拍 + 3 点具体能力观察反馈」（不泛泛夸聪明），把成长变化看得见。`,
    },
    {
      id: 'kbdoc_off_edu_04' as KbDocumentId,
      title: '语言留学（language_abroad）买单词与试听关单要点',
      audience: 'internal_ops',
      subIndustry: 'language_abroad',
      content: `# 语言留学买单词与试听关单要点

## 一、核心买单词母库
- 【城市】雅思托福口语提分规划、成人零基础英语口语怎么坚持、留学申请时间线避坑、小语种考级备考攻略。

## 二、高客单破冰逻辑
- 首次沟通先做 15 分钟水平诊断，输出一份个性化学习路径与时间表，用专业规划感替代销售催单。`,
    },
    {
      id: 'kbdoc_off_edu_05' as KbDocumentId,
      title: '教培全年招生、考季冲刺与期中续费日历',
      audience: 'internal_ops',
      subIndustry: 'all',
      content: `# 教培全年招生、考季冲刺与期中续费日历

- **1-2 月**：寒假集训营 + 春季班早鸟续费；
- **3-5 月**：春季期中成果展示（公开课/作品展）带动老带新 + 职业考证报名季引流；
- **6-8 月**：暑假衔接班黄金招生期（提前 45 天启动体验课邀约）；
- **9-11 月**：秋季新学年入学测评 + 秋季期中续费锁单；
- **12 月**：年度成长报告外化 + 寒假班老客优先选班。`,
    },
  ],
  qaSet: {
    id: 'kbdoc_off_edu_qa' as KbDocumentId,
    title: '教育培训试听与报名高频家长/学员异议问答（对外客）',
    audience: 'customer_facing',
    subIndustry: 'all',
    items: [
      {
        question: '零基础能跟得上吗？学完能保证一定通过或提分吗？',
        similarQuestions: ['没基础能学吗', '包过吗', '能提多少分'],
        answer: '零基础可以系统学习，我们会先做基础评估再匹配对应班型。学习效果因个人投入和基础而异，我们不做「包过」类夸大承诺，但会通过分阶段教学、课后答疑和定期测评扎实帮您稳步提升。',
      },
      {
        question: '可以先预约一节试听课或水平测评吗？收不收费？',
        similarQuestions: ['有体验课吗', '试听要钱吗'],
        answer: '支持先预约体验课或一对一基础测评，让学员和家长先亲身感受老师风格与课堂氛围再决定。具体体验安排您告诉我意向科目和方便时段，我马上帮您登记。',
      },
      {
        question: '学费怎么算？中途如果不想学了可以退费吗？',
        similarQuestions: ['一节课多少钱', '退费怎么算', '有没有分期'],
        answer: '不同班型与课时套餐价格以校区公示价目表为准，报名签约前会将总费用、课时明细与规范退费协议逐条向您说明清楚，透明安心。',
      },
      {
        question: '平时上班或孩子学校作业多，没时间按时上课怎么办？',
        similarQuestions: ['请假能补课吗', '时间冲突怎么办'],
        answer: '非常理解大家的时间安排！我们支持灵活协调班次或按校区规则安排补课与课后复习资料，您告诉我平时方便的时间段，我帮您匹配最合适的班型。',
      },
      {
        question: '带课老师稳定吗？师资背景怎么样？',
        similarQuestions: ['会经常换老师吗', '老师有经验吗'],
        answer: '我们非常重视师资稳定性与教学教研。每位授课老师均经过严格筛选与教研培训，试听时就是为您匹配对应级别的老师亲自授课，您满意后再定班。',
      },
      {
        question: '孩子怕坐不住或者学一半没兴趣怎么办？',
        similarQuestions: ['孩子坐不住', '怕三分钟热度'],
        answer: '这很正常，尤其是刚接触新领域时。我们课堂采用互动引导式教学，先保护兴趣再循序渐进建立成就感，建议先约一节体验课观察孩子的真实课堂反应。',
      },
      {
        question: '线上课和线下小班课有什么区别？推荐哪种？',
        similarQuestions: ['网课好还是面授好', '小班几个人'],
        answer: '线下小班互动氛围强、老师能面对面即时纠偏；线上课则省去通勤、时间更灵活。您可以告诉我所在位置和学习习惯，我帮您对比最省心的方案。',
      },
      {
        question: '除了学费，还有教材费、资料费或考试费吗？',
        similarQuestions: ['还要额外买书吗', '有没有隐形收费'],
        answer: '课程是否包含配套讲义资料会在报名清单中提前写明；若涉及官方第三方考试报名费等外部费用，也会在咨询阶段如实告知，绝无隐形加价。',
      },
      {
        question: '学完每个阶段怎么知道有没有进步？',
        similarQuestions: ['怎么看学习效果', '有反馈吗'],
        answer: '我们会建立阶段性学习档案，通过课后点评、阶段测评或作品展示让您清晰看到每一步的进步和下一阶段的重点提升方向。',
      },
      {
        question: '老学员推荐朋友一起报名有优惠吗？',
        similarQuestions: ['两人拼团便宜吗', '老带新福利'],
        answer: '感谢您的信任！同行拼班或老学员推荐的当期福利以校区公示政策为准，您告诉我大概几人同行和意向课程，我立刻帮您核实最新名额和优惠。',
      },
    ],
  },
};
