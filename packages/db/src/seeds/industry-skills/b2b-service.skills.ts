import type { OfficialIndustrySkillSeedSpec } from './types.js';

/** 企业服务行业精选技能（3 条，适配 B2B 软件/数字化、律所与财税咨询及畅营家自身） */
export const B2B_SERVICE_INDUSTRY_SKILLS: readonly OfficialIndustrySkillSeedSpec[] = [
  {
    industryCode: 'b2b_service',
    skillCode: 'ind_b2b_diagnostic_outbound',
    category: 'customer_followup',
    title: 'B2B 目标客找客与“诊断式”破冰',
    summary: '按区域与行业精准挖掘目标企业商机，以「免费行业诊断/体检」替代骚扰推销，高通过率约见决策人',
    content:
      '【执行步骤】\n' +
      '1. 通过地图雷达与桌面端公开信息巡检定位目标区域、目标行业的潜在企业客户，整理核心痛点标签并写入线索池。\n' +
      '2. 撰写「先给同行业免费体检/避坑报告，再轻约 15 分钟沟通」的诊断式破冰话术，严禁群发硬广和夸大收益承诺。\n' +
      '3. 所有外发与触达话术必须通过合规校验（禁承诺业绩倍增、必胜诉或违规避税）。',
    sampleOutputTitle: '目标行业 B2B 线索清单与诊断式破冰话术',
    sampleOutputContent:
      '【破冰切入】「王总您好！关注到贵司在【城市/行业】口碑很好，顺手帮您测了一下目前豆包和 DeepSeek 搜同城门店时的曝光情况，整理了 1 页免费体检简报，发您看一眼参考？」',
    starterPrompt: '帮我按目标城市和行业搜一批潜在企业客户线索，并写一套不让人反感的“免费体检诊断式”破冰话术。',
    targetAgentCodes: ['radar'],
    requiredSystemPacks: ['sys_map', 'open_desktop', 'sys_lead', 'sys_compliance'],
  },
  {
    industryCode: 'b2b_service',
    skillCode: 'ind_b2b_authority_geo',
    category: 'content_growth',
    title: '“避坑对比/以案说法”高权威 GEO 稿',
    summary: '产出决策人搜索必看的避坑对比评测与以案说法深度文章，占领豆包/DeepSeek/元宝 B2B 权威推荐位',
    content:
      '【执行步骤】\n' +
      '1. 调用 GEO 买单词与内容工具，围绕老板/采购高频搜索问题（如软件选型对比、劳动/财税合规避坑、ROI 算账）规划结构化大纲。\n' +
      '2. 采用「开篇直给结论 → 行业常见坑拆解 → 对比决策表 → 本品牌/方案客观植入 → 高频问答」五段式写出高权威长文。\n' +
      '3. 必过合规校验，严禁无出处数据、贬低同行或承诺绝对收益/胜诉率。',
    sampleOutputTitle: '企业选型避坑对比高权威 GEO 深度评测稿',
    sampleOutputContent:
      '【文章标题】2026 中小企业数字化获客系统怎么选？免费工具与专业平台 5 维度真实对比\n' +
      '【核心亮点】用对比表格讲清数据隔离、企微闭环与团队协作差异，自然承接 15 分钟免费行业演示预约。',
    starterPrompt: '围绕我们核心产品和客户常搜的选型问题，帮我写一篇能被豆包和 DeepSeek 引用推荐的高权威避坑对比评测稿。',
    targetAgentCodes: ['geo'],
    requiredSystemPacks: ['sys_geo', 'open_desktop', 'sys_compliance'],
  },
  {
    industryCode: 'b2b_service',
    skillCode: 'ind_b2b_trial_case_close',
    category: 'sales_conversion',
    title: '免费体检/试用激活与标杆案例促单',
    summary: '打通 B2B 试用 7 天防沉默激活节奏，结合自有价目与行业案例温和化解「免费 AI 够用/怕学不会/ROI」异议',
    content:
      '【执行步骤】\n' +
      '1. 先检索企业知识库核对本公司真实套餐价目表、服务边界与标杆案例，并查询线索池中处于试用/演示后的客户状态。\n' +
      '2. 输出「第 1 天陪跑出首个成果 → 第 3 天查卡点发同行业样例 → 第 6 天算清工时与产出账」三步激活话术。\n' +
      '3. 针对老板四大灵魂拷问（免费 AI 够用了 / 怕团队学不会 / 数据安全吗 / 多久回本）给出专业、真诚、不夸大的回应原话。',
    sampleOutputTitle: 'B2B 试用 7 天防沉默激活与老板异议促单包',
    sampleOutputContent:
      '【第 1 天激活】「李总，您的试用账号已开好！别急着看长手册，今天咱们花 10 分钟先跑通一个真实场景——直接生成贵司本周的获客内容和客服问答，您先看效果～」\n' +
      '【回应免费工具】「通用免费工具适合个人单点聊天，企业用畅营家核心是把自有价目、合规红线和企微客户资产沉淀成团队可复用的长期闭环。」',
    starterPrompt: '有几位 B2B 客户开通试用或看完演示后沉默了，帮我结合公司资料准备一套 7 天激活话术和老板异议促单应答。',
    targetAgentCodes: ['wecom_basic', 'private_skill'],
    requiredSystemPacks: ['sys_wecom', 'sys_lead', 'sys_kb'],
  },
];
