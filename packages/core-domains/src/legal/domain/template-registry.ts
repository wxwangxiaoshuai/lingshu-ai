import {
  LEGAL_TEMPLATE_CATEGORY_LABELS,
  type LegalContractType,
  type LegalTemplateCategory,
  type LegalTemplateMetaDto,
  type TemplateClauseBlock,
  type TemplateFieldDef,
} from '@lingshu/shared';

interface StaticTemplateDef {
  readonly code: string;
  readonly category: LegalTemplateCategory;
  readonly contractType: LegalContractType;
  readonly name: string;
  readonly pitfallSummary: string;
  readonly estimatedMinutes: number;
  readonly recommendedKeywords: readonly string[];
  readonly mandatoryHighlights: readonly string[];
  readonly fields: readonly TemplateFieldDef[];
  readonly baseClauses: readonly TemplateClauseBlock[];
}

const F_PARTY_A: TemplateFieldDef = {
  key: 'partyA',
  label: '甲方名称（我方或出租/发包方）',
  type: 'text',
  required: true,
  placeholder: '请输入公司全称或门店主体名称',
};
const F_PARTY_B: TemplateFieldDef = {
  key: 'partyB',
  label: '乙方名称（相对方）',
  type: 'text',
  required: true,
  placeholder: '请输入对方公司全称或个人姓名',
};
const F_START: TemplateFieldDef = {
  key: 'startDate',
  label: '开始/生效日期',
  type: 'date',
  required: true,
};
const F_END: TemplateFieldDef = {
  key: 'endDate',
  label: '结束/到期日期',
  type: 'date',
  required: false,
};
const F_CITY: TemplateFieldDef = {
  key: 'jurisdictionCity',
  label: '争议管辖城市',
  type: 'text',
  required: true,
  placeholder: '如：上海市静安区',
  defaultValue: '我方主要经营地',
};
const F_PENALTY: TemplateFieldDef = {
  key: 'penaltyPercent',
  label: '违约金比例（%）',
  type: 'number',
  required: false,
  placeholder: '建议 10–20',
  defaultValue: '20',
  unit: '%',
};

/** PRD §8.2 完整 5 大类 × 15 套中国中小企业高频实战合同与经营文书静态 Registry */
export const LEGAL_TEMPLATE_REGISTRY: readonly StaticTemplateDef[] = [
  // 一、开店场地与扩张（3 套）
  {
    code: 'tpl_shop_lease',
    category: 'EXPANSION',
    contractType: 'LEASE',
    name: '商铺/门店房屋租赁合同',
    pitfallSummary: '锁定消防办证不过无责解约、免租装修期、转租权与押金退还时限',
    estimatedMinutes: 3,
    recommendedKeywords: ['餐饮', '美业', '零售', '教培', '文旅', '生活服务', '门店'],
    mandatoryHighlights: ['消防/办证不过无责解约', '免租装修期保护', '合法转租权', '押金 7 日退还'],
    fields: [
      { key: 'stance', label: '我方立场', type: 'select', required: true, defaultValue: '承租方（门店）', options: [{ value: '承租方（门店）', label: '承租方（门店）' }, { value: '出租方（房东）', label: '出租方（房东）' }] },
      F_PARTY_A,
      F_PARTY_B,
      { key: 'address', label: '商铺地址与面积', type: 'text', required: true, placeholder: '如：XX路88号1层，建筑面积120㎡' },
      F_START,
      F_END,
      { key: 'rentFreeDays', label: '免租装修期（天）', type: 'number', required: false, defaultValue: '30', unit: '天' },
      { key: 'monthlyRentYuan', label: '月租金及押付方式', type: 'text', required: true, placeholder: '如：18,000 元/月，押二付三' },
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 租赁标的与用途', body: '甲方（{{partyA}}）将位于 {{address}} 的房屋出租给乙方（{{partyB}}）用于合法商业经营，当前起草立场为：{{stance}}。' },
      { clauseId: 'c2', heading: '第二条 租期与免租装修期', body: '租赁期限自 {{startDate}} 起至 {{endDate}} 止；其中免租装修期为 {{rentFreeDays}} 天，免租期内乙方仅承担实际发生的水电物业费。' },
      { clauseId: 'c3', heading: '第三条 租金、押金与退还', body: '租金标准与支付方式：{{monthlyRentYuan}}。租赁期满或依约解除后，甲方须在 7 个工作日内无息全额退还押金。' },
      { clauseId: 'c4', heading: '第四条 消防办证无责解约与转租权', body: '若因房屋产权瑕疵、消防主体不合格或规划性质导致乙方无法办理营业执照/食品经营/卫生等证照，乙方有权书面无责解约并要求全额退还已付租金及押金。提前 30 日书面通知甲方后，乙方享有合法转租权。' },
      { clauseId: 'c5', heading: '第五条 争议解决', body: '本合同履行争议优先协商，协商不成由租赁房屋所在地人民法院管辖。' },
    ],
  },
  {
    code: 'tpl_store_renovation',
    category: 'EXPANSION',
    contractType: 'SERVICE',
    name: '门店装饰装修施工合同',
    pitfallSummary: '闭口总价防恶意增项、延期按日扣款、隐蔽工程验收与质保金',
    estimatedMinutes: 3,
    recommendedKeywords: ['餐饮', '美业', '零售', '教培', '文旅', '家居'],
    mandatoryHighlights: ['闭口包干防恶意增项', '工期延期按日扣违约金', '隐蔽工程签字验收', '5–10% 质保金'],
    fields: [
      F_PARTY_A,
      F_PARTY_B,
      { key: 'address', label: '施工门店地址', type: 'text', required: true, placeholder: '请输入门店详细地址' },
      { key: 'totalAmountYuan', label: '闭口工程总价（元）', type: 'number', required: true, placeholder: '如：180000' },
      F_START,
      F_END,
      { key: 'warrantyPercent', label: '质保金比例（%）', type: 'number', required: true, defaultValue: '10', unit: '%' },
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 工程概况与闭口包干', body: '甲方（{{partyA}}）委托乙方（{{partyB}}）对位于 {{address}} 的门店进行装饰装修，本合同采用闭口总价包干，含税总价人民币 {{totalAmountYuan}} 元。未经甲方书面签字确认的增项，甲方有权拒绝付款。' },
      { clauseId: 'c2', heading: '第二条 工期与延期责任', body: '计划开工日期 {{startDate}}，竣工交付日期 {{endDate}}。每逾期一日，乙方按工程总价千分之三支付违约金；逾期超 15 日甲方有权解约。' },
      { clauseId: 'c3', heading: '第三条 隐蔽工程与质保金', body: '水电防水等隐蔽工程须经甲方书面验收签字后方可封板。双方预留合同总价 {{warrantyPercent}}% 作为质保金，自竣工验收合格满 12 个月无质量问题后 7 个工作日内无息支付。' },
    ],
  },
  {
    code: 'tpl_single_franchise',
    category: 'EXPANSION',
    contractType: 'FRANCHISE',
    name: '品牌单店加盟/特许经营合同',
    pitfallSummary: '明确冷静期退费边界、特许经营信息披露与商标停用清理期',
    estimatedMinutes: 3,
    recommendedKeywords: ['餐饮', '美业', '零售', '教培', '加盟'],
    mandatoryHighlights: ['冷静期单方解约退费', '特许经营信息披露义务', '物料采购透明边界', '解约商标清理期'],
    fields: [
      { key: 'stance', label: '我方立场', type: 'select', required: true, defaultValue: '加盟商', options: [{ value: '加盟商', label: '加盟商' }, { value: '品牌方', label: '品牌方' }] },
      F_PARTY_A,
      F_PARTY_B,
      { key: 'brandName', label: '授权品牌名称', type: 'text', required: true, placeholder: '请输入注册商标/品牌名' },
      { key: 'region', label: '授权区域与门店地址', type: 'text', required: true, placeholder: '如：杭州市西湖区半径 2 公里独家保护' },
      { key: 'franchiseFeeYuan', label: '加盟费与保证金（元）', type: 'text', required: true, placeholder: '如：加盟费 50,000 元，保证金 20,000 元' },
      F_START,
      F_END,
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 品牌授权与区域保护', body: '甲方（{{partyA}}）授权乙方（{{partyB}}）在 {{region}} 经营「{{brandName}}」品牌门店（立场：{{stance}}），期限自 {{startDate}} 至 {{endDate}}。' },
      { clauseId: 'c2', heading: '第二条 费用与冷静期退费', body: '费用约定：{{franchiseFeeYuan}}。依据《商业特许经营管理条例》，自签约之日起 7 日冷静期内且未实际使用品牌资源的，乙方可书面单方解除并获全额退费。' },
      { clauseId: 'c3', heading: '第三条 商标核验与解约清理', body: '甲方保证对「{{brandName}}」享有合法有效注册商标权并履行完整信息披露义务。合同终止后 15 日内乙方须拆除全部品牌门头与标识，结清后退还保证金。' },
    ],
  },

  // 二、人员用工与管理（4 套）
  {
    code: 'tpl_fulltime_labor',
    category: 'HR',
    contractType: 'LABOR',
    name: '标准全职劳动合同',
    pitfallSummary: '严守劳动合同法试用期红线、明确量化录用条件与多门店合理调动',
    estimatedMinutes: 2,
    recommendedKeywords: ['全行业', '餐饮', '美业', '零售', '教培', '企业服务'],
    mandatoryHighlights: ['试用期法定红线自动校验', '试用期量化录用条件', '同城多门店合理调动', '规章制度签收确认'],
    fields: [
      F_PARTY_A,
      { key: 'employeeName', label: '员工姓名', type: 'text', required: true, placeholder: '请输入员工身份证姓名' },
      { key: 'position', label: '工作岗位', type: 'text', required: true, placeholder: '如：店长 / 美容师 / 客户经理' },
      { key: 'workLocation', label: '工作地点', type: 'text', required: true, placeholder: '如：深圳市南山区全部直营门店' },
      F_START,
      { key: 'contractTermMonths', label: '合同总期限（月）', type: 'number', required: true, defaultValue: '36', unit: '个月' },
      { key: 'probationMonths', label: '试用期（月）', type: 'number', required: true, defaultValue: '2', unit: '个月' },
      { key: 'salaryDesc', label: '薪酬结构（底薪+提成）', type: 'text', required: true, placeholder: '如：底薪 6,000 元/月 + 门店绩效提成' },
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 合同期限与试用期', body: '用人单位（{{partyA}}）聘用 {{employeeName}} 担任 {{position}}，自 {{startDate}} 起，合同期限 {{contractTermMonths}} 个月，其中试用期 {{probationMonths}} 个月（严格遵守《劳动合同法》第 19 条上限）。' },
      { clauseId: 'c2', heading: '第二条 工作地点与合理调动', body: '工作地点为 {{workLocation}}。因经营需要，甲方可在同城合理通勤范围内调整乙方工作门店，薪资标准不低于原约定。' },
      { clauseId: 'c3', heading: '第三条 薪酬与录用条件', body: '薪酬结构：{{salaryDesc}}。乙方确认已阅读并签收甲方《员工手册》及岗位量化录用条件，试用期考核不合格的甲方可依法解除。' },
    ],
  },
  {
    code: 'tpl_parttime_flex',
    category: 'HR',
    contractType: 'LABOR',
    name: '兼职/小时工/灵活用工协议',
    pitfallSummary: '界定非全日制/劳务边界、按周期结算并明确商业险与安全责任',
    estimatedMinutes: 2,
    recommendedKeywords: ['餐饮', '零售', '教培', '文旅'],
    mandatoryHighlights: ['明确非全日制/劳务性质', '≤15 日按期结算薪酬', '意外险与安全责任划分'],
    fields: [
      F_PARTY_A,
      F_PARTY_B,
      { key: 'workMode', label: '用工模式', type: 'select', required: true, defaultValue: '非全日制用工', options: [{ value: '非全日制用工', label: '非全日制用工（日≤4h，周≤24h）' }, { value: '独立劳务合作', label: '独立劳务合作' }] },
      { key: 'position', label: '兼职岗位', type: 'text', required: true, placeholder: '如：高峰期服务员 / 助教' },
      { key: 'hourlyRateYuan', label: '计薪标准', type: 'text', required: true, placeholder: '如：28 元/小时' },
      { key: 'settlementCycle', label: '结算周期', type: 'text', required: true, defaultValue: '每 15 日结算一次' },
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 用工性质与岗位', body: '甲方（{{partyA}}）与乙方（{{partyB}}）按「{{workMode}}」建立合作，乙方承担 {{position}} 工作，双方确认工作时间弹性安排，不构成全日制劳动关系。' },
      { clauseId: 'c2', heading: '第二条 计酬与结算周期', body: '报酬标准为 {{hourlyRateYuan}}，结算周期为 {{settlementCycle}}，经排班考勤核对后打入乙方本人实名账户。' },
      { clauseId: 'c3', heading: '第三条 安全与意外保障', body: '甲方为乙方提供必要岗位安全培训及雇主责任/意外商业保险，乙方应严格遵守门店操作规程。' },
    ],
  },
  {
    code: 'tpl_nda_noncompete',
    category: 'HR',
    contractType: 'LABOR',
    name: '员工保密与竞业限制协议',
    pitfallSummary: '防止核心员工带走企微客户与配方报价，明确交接清单与竞业补偿',
    estimatedMinutes: 2,
    recommendedKeywords: ['美业', '教培', '企业服务', '餐饮'],
    mandatoryHighlights: ['严禁私加/带走企微客户', '离职交接清单约束', '竞业补偿与违约金平衡'],
    fields: [
      F_PARTY_A,
      F_PARTY_B,
      { key: 'position', label: '员工岗位', type: 'text', required: true, placeholder: '如：资深技师 / 销售主管' },
      { key: 'secretScope', label: '核心保密范围', type: 'text', required: true, defaultValue: '企微客户通讯录、价格体系、核心配方与经营数据' },
      { key: 'nonCompeteMonths', label: '竞业限制月数（0表示不启）', type: 'number', required: true, defaultValue: '6', unit: '个月' },
      F_PENALTY,
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 保密范围与客户归属', body: '乙方（{{partyB}}，岗位：{{position}}）在甲方（{{partyA}}）任职及离职后，须严格保守 {{secretScope}}。企业微信客户资源归甲方所有，离职时须完整交接，严禁导出、转移或私下招揽。' },
      { clauseId: 'c2', heading: '第二条 竞业限制与经济补偿', body: '若约定竞业限制期限为 {{nonCompeteMonths}} 个月（大于 0 时生效），甲方须按月依法向乙方支付不低于离职前 12 个月平均工资 30% 的竞业补偿金；甲方亦可书面通知免除竞业义务。' },
      { clauseId: 'c3', heading: '第三条 违约责任', body: '乙方违反保密或客户禁挖义务的，须立即停止侵害并赔偿甲方全部实际损失（参考违约金基准 {{penaltyPercent}}%）。' },
    ],
  },
  {
    code: 'tpl_labor_termination',
    category: 'HR',
    contractType: 'LABOR',
    name: '协商解除劳动合同协议书',
    pitfallSummary: '一次性结清工资加班费年假提成，彻底阻断离职后二次仲裁风险',
    estimatedMinutes: 2,
    recommendedKeywords: ['全行业', '餐饮', '美业', '零售', '教培', '企业服务'],
    mandatoryHighlights: ['一次性结清全部劳动权益', '明确再无劳动争议', '工作交接与社保停缴衔接'],
    fields: [
      F_PARTY_A,
      F_PARTY_B,
      { key: 'terminationDate', label: '劳动关系解除日期', type: 'date', required: true },
      { key: 'compensationYuan', label: '一次性经济补偿金（元）', type: 'number', required: true, placeholder: '如：12000' },
      { key: 'payDate', label: '补偿金最晚支付日期', type: 'date', required: true },
      { key: 'socialLastMonth', label: '社保公积金最后缴纳月', type: 'text', required: true, placeholder: '如：2026年12月' },
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 协商一致解除', body: '甲方（{{partyA}}）与乙方（{{partyB}}）经平等友好协商，一致同意于 {{terminationDate}} 正式解除双方劳动合同。' },
      { clauseId: 'c2', heading: '第二条 经济补偿与结清', body: '乙方办妥离职交接后，甲方于 {{payDate}} 前向乙方一次性支付经济补偿金人民币 {{compensationYuan}} 元，并正常缴纳社保公积金至 {{socialLastMonth}}。' },
      { clauseId: 'c3', heading: '第三条 权利义务一次性了结', body: '双方确认，上述款项结清后，双方在职期间的工资、加班费、绩效提成、未休年假工资及经济补偿均已全部结清，双方再无任何劳动争议或潜在纠纷。' },
    ],
  },

  // 三、采购供应与获客（4 套）
  {
    code: 'tpl_supply_framework',
    category: 'SUPPLY_GROWTH',
    contractType: 'SUPPLY',
    name: '供应商采购/供货框架合同',
    pitfallSummary: '锁定食安假货十倍赔付兜底、先票后款与送货单签收对账机制',
    estimatedMinutes: 3,
    recommendedKeywords: ['餐饮', '零售', '商贸', '批发'],
    mandatoryHighlights: ['假货/食安十倍赔付兜底', '先票后款与固定账期', '送货单签收对账'],
    fields: [
      F_PARTY_A,
      F_PARTY_B,
      { key: 'goodsCategory', label: '采购货物品类', type: 'text', required: true, placeholder: '如：生鲜食材 / 包装耗材 / 护理产品' },
      { key: 'paymentTermDays', label: '月结账期（天）', type: 'number', required: true, defaultValue: '30', unit: '天' },
      { key: 'inspectionDays', label: '到货验收异议期（天）', type: 'number', required: true, defaultValue: '3', unit: '天' },
      F_START,
      F_END,
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 供货品类与期限', body: '甲方（{{partyA}}）向乙方（{{partyB}}）采购 {{goodsCategory}}，框架合作期限自 {{startDate}} 至 {{endDate}}，具体数量与单价以双方确认的采购订单/送货单为准。' },
      { clauseId: 'c2', heading: '第二条 验收、对账与先票后款', body: '货物送达门店后 {{inspectionDays}} 日内甲方提出外观数量异议；隐蔽质量瑕疵不受此限。双方按月对账，乙方开具等额合规增值税发票后 {{paymentTermDays}} 日内甲方完成对公付款。' },
      { clauseId: 'c3', heading: '第三条 质量与食安连带兜底', body: '乙方保证所供商品符合国家强制标准与食品安全规范，严禁假冒伪劣或临期篡改。因乙方商品质量引发监管处罚或消费者十倍索赔的，乙方须全额承担赔偿及商誉损失。' },
    ],
  },
  {
    code: 'tpl_kol_promotion',
    category: 'SUPPLY_GROWTH',
    contractType: 'SERVICE',
    name: '达人探店/短视频推广合作协议',
    pitfallSummary: '锁定脚本终审权、12个月肖像素材二次投放授权与刷量扣款',
    estimatedMinutes: 2,
    recommendedKeywords: ['餐饮', '美业', '文旅', '零售', '教培', '营销'],
    mandatoryHighlights: ['脚本/成片发布前终审权', '肖像与素材二次投放授权', '禁止刷量与广告法合规'],
    fields: [
      F_PARTY_A,
      F_PARTY_B,
      { key: 'platform', label: '发布平台与内容形式', type: 'text', required: true, placeholder: '如：抖音 1 条 60 秒探店短视频 + 挂 POI 团购' },
      { key: 'publishDate', label: '约定上线排期日期', type: 'date', required: true },
      { key: 'feeYuan', label: '合作费用（元）', type: 'number', required: true, placeholder: '如：3000' },
      { key: 'licenseMonths', label: '素材二次投放授权期（月）', type: 'number', required: true, defaultValue: '12', unit: '个月' },
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 推广交付与终审权', body: '甲方（{{partyA}}）委托乙方达人（{{partyB}}）在 {{platform}} 发布推广内容，排期为 {{publishDate}}，合作费用人民币 {{feeYuan}} 元。视频/图文成片须经甲方书面终审确认并遵守《广告法》后方可发布。' },
      { clauseId: 'c2', heading: '第二条 肖像与素材二次投放授权', body: '乙方授权甲方在成片上线起 {{licenseMonths}} 个月内，享有作品及出镜肖像在抖音巨量千川/小红书聚光等信息流投流及门店自有渠道的二次剪辑宣传使用权（合规入库留痕）。' },
      { clauseId: 'c3', heading: '第三条 真实数据与反刷量', body: '乙方严禁任何机刷点赞、评论或虚假流量行为，违者甲方有权拒付全部费用并追回已付款项。' },
    ],
  },
  {
    code: 'tpl_b2b_service',
    category: 'SUPPLY_GROWTH',
    contractType: 'SERVICE',
    name: 'B2B 服务/外包/委托开发合同',
    pitfallSummary: '需求变更书面计价、验收逾期默认规则、知识产权归属与尾款加速',
    estimatedMinutes: 3,
    recommendedKeywords: ['企业服务', '家居', '商贸', 'B2B', '软件', '全行业'],
    mandatoryHighlights: ['需求变更书面另行计价', '验收逾期默认通过', '付清全款后知产转移'],
    fields: [
      { key: 'stance', label: '我方立场', type: 'select', required: true, defaultValue: '服务提供方', options: [{ value: '服务提供方', label: '服务提供方（收款方）' }, { value: '委托采购方', label: '委托采购方（付款方）' }] },
      F_PARTY_A,
      F_PARTY_B,
      { key: 'serviceScope', label: '核心服务内容与交付物', type: 'textarea', required: true, placeholder: '请简述交付清单与核心验收标准' },
      { key: 'totalAmountYuan', label: '含税合同总额（元）', type: 'number', required: true, placeholder: '如：50000' },
      F_START,
      F_END,
      F_CITY,
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 服务内容与期限', body: '甲方（{{partyA}}）委托乙方（{{partyB}}）提供以下服务（起草立场：{{stance}}）：{{serviceScope}}。服务期限自 {{startDate}} 至 {{endDate}}。' },
      { clauseId: 'c2', heading: '第二条 费用、变更与验收', body: '合同总额人民币 {{totalAmountYuan}} 元。超出约定清单的新增需求须双方书面确认工期与费用。交付后 5 个工作日内未提出书面合理异议的视为验收合格。' },
      { clauseId: 'c3', heading: '第三条 知识产权与争议管辖', body: '项目定制成果知识产权自甲方付清全部合同款项之日起归甲方所有。争议由 {{jurisdictionCity}} 人民法院管辖。' },
    ],
  },
  {
    code: 'tpl_channel_agency',
    category: 'SUPPLY_GROWTH',
    contractType: 'FRANCHISE',
    name: '区域经销/渠道代理合作协议',
    pitfallSummary: '严禁低价串货、明确先款后货/授信封顶与解约清货期',
    estimatedMinutes: 3,
    recommendedKeywords: ['零售', '商贸', '企业服务', '批发'],
    mandatoryHighlights: ['低价/跨区串货罚则', '先款后货与授信封顶', '解约库存清货期'],
    fields: [
      F_PARTY_A,
      F_PARTY_B,
      { key: 'agencyRegion', label: '授权经销区域', type: 'text', required: true, placeholder: '如：江苏省苏州市区' },
      { key: 'discountDesc', label: '拿货折扣与年度任务量', type: 'text', required: true, placeholder: '如：供货价 6 折，年度目标 50 万元' },
      F_START,
      F_END,
      F_PENALTY,
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 授权区域与任务', body: '甲方（{{partyA}}）授权乙方（{{partyB}}）在 {{agencyRegion}} 经销甲方产品，期限 {{startDate}} 至 {{endDate}}，政策：{{discountDesc}}。' },
      { clauseId: 'c2', heading: '第二条 结算与反串货红线', body: '原则采用先款后货。乙方严禁跨授权区域低价倾销或网络乱价串货，查实一次须支付违约金（按当批货值 {{penaltyPercent}}% 或扣除保证金），屡犯甲方有权单方取消代理权。' },
      { clauseId: 'c3', heading: '第三条 解约清货期', body: '合同终止后，乙方享有 60 日合法库存清货期，期满后须停止一切甲方授权名义的推广活动。' },
    ],
  },

  // 四、消保与客诉化解（2 套）
  {
    code: 'tpl_prepaid_card',
    category: 'CONSUMER',
    contractType: 'SERVICE',
    name: '会员预付卡/储值服务协议',
    pitfallSummary: '严守最高法预付式消费司法解释：7天冷静期退卡、透明折算、零霸王条款',
    estimatedMinutes: 2,
    recommendedKeywords: ['美业', '教培', '文旅', '健身', '餐饮', '生活服务'],
    mandatoryHighlights: ['7 天无理由退卡冷静期', '透明退费核算公式', '彻底去除“概不退换/最终解释权”'],
    fields: [
      { key: 'storeName', label: '门店主体名称', type: 'text', required: true, placeholder: '请输入营业执照门店名称' },
      { key: 'cardName', label: '卡种名称与储值金额', type: 'text', required: true, placeholder: '如：年度美肤次卡（实付 3,000 元，含 10 次）' },
      { key: 'validPeriod', label: '卡项有效期', type: 'text', required: true, defaultValue: '自开卡之日起 12 个月（可合理免费延期 1 次）' },
      { key: 'refundFormula', label: '中途退费核算方式', type: 'text', required: true, defaultValue: '未消费部分按实付折后单价扣除已消费项目后原路退还' },
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 储值明细与有效期', body: '本协议由 {{storeName}} 与储值会员共同确认。卡种及实付金额：{{cardName}}；有效期：{{validPeriod}}。' },
      { clauseId: 'c2', heading: '第二条 七日无理由冷静期', body: '依据最高人民法院预付式消费司法解释，自付款之日起 7 日内且尚未实际消费的，会员有权申请全额无条件退卡，门店于 5 个工作日内原路退回。' },
      { clauseId: 'c3', heading: '第三条 透明退费与消保承诺', body: '冷静期后确因迁居、健康等原因退卡的，按以下公平透明方式结算：{{refundFormula}}。门店承诺绝不使用“概不退换”“最终解释权归本店所有”等无效格式条款。' },
    ],
  },
  {
    code: 'tpl_complaint_settlement',
    category: 'CONSUMER',
    contractType: 'OTHER',
    name: '客诉一次性调解/退费和解协议',
    pitfallSummary: '明确友好补偿不构成质量/违法自认，签字收款一次性了结并撤诉',
    estimatedMinutes: 2,
    recommendedKeywords: ['全行业', '餐饮', '美业', '零售', '教培', '文旅'],
    mandatoryHighlights: ['友好补偿不构成违法或质量自认', '一次性了结全部纠纷', '撤回 12315 投诉与不实网暴约束'],
    fields: [
      { key: 'storeName', label: '门店主体名称', type: 'text', required: true, placeholder: '请输入门店名称' },
      { key: 'customerName', label: '顾客姓名/称呼', type: 'text', required: true, placeholder: '请输入顾客真实姓名' },
      { key: 'incidentSummary', label: '消费时间与争议事由', type: 'textarea', required: true, placeholder: '请客观简述消费日期与退费沟通事由（避免自认违法词）' },
      { key: 'settlementAmountYuan', label: '友好退费/关怀补偿总额（元）', type: 'number', required: true, placeholder: '如：500' },
      { key: 'paymentMethod', label: '支付方式与时间', type: 'text', required: true, defaultValue: '签字当日通过原支付渠道/微信转账支付' },
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 和解背景与无自认声明', body: '就顾客 {{customerName}} 在 {{storeName}} 的消费沟通事宜（{{incidentSummary}}），本着客户关怀与友好协商原则达成和解。双方明确确认：本协议项下退费或关怀方案仅系门店提升客户满意度的友好让步，绝不构成门店存在任何商品质量缺陷、服务违约或违法违规的承认。' },
      { clauseId: 'c2', heading: '第二条 支付金额与一次性了结', body: '门店按「{{paymentMethod}}」向顾客支付人民币 {{settlementAmountYuan}} 元。顾客收款后，双方就本次消费及衍生的全部退款、赔偿事宜一次性彻底了结，互不再主张任何权利。' },
      { clauseId: 'c3', heading: '第三条 撤回投诉与保密承诺', body: '顾客收款后 24 小时内配合撤回相关 12315/平台投诉，不再就此事在网络公开发表不实贬损言论，否则须退还本协议项下关怀补偿款。' },
    ],
  },

  // 五、催收与合伙治理（2 套）
  {
    code: 'tpl_debt_repayment',
    category: 'FINANCE_EQUITY',
    contractType: 'OTHER',
    name: '欠款对账确认函与分期还款协议',
    pitfallSummary: '锁定无争议本金、中断3年诉讼时效、一期逾期全部加速到期',
    estimatedMinutes: 2,
    recommendedKeywords: ['企业服务', '商贸', '家居', 'B2B', '批发'],
    mandatoryHighlights: ['锁定无争议欠款本金', '有效中断 3 年诉讼时效', '一期逾期全部加速到期', '己方所在地法院管辖'],
    fields: [
      F_PARTY_A,
      F_PARTY_B,
      { key: 'debtAmountYuan', label: '确认无争议欠款总额（元）', type: 'number', required: true, placeholder: '如：85000' },
      { key: 'debtReason', label: '欠款对应业务事由', type: 'text', required: true, placeholder: '如：2026年1-6月货款/服务尾款' },
      { key: 'repaymentPlan', label: '分期还款日期与金额', type: 'textarea', required: true, placeholder: '如：2027-01-15 前付 40,000 元，2027-02-15 前付清余款 45,000 元' },
      F_CITY,
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 欠款本金确认（中断诉讼时效）', body: '债务方（{{partyB}}）与债权方（{{partyA}}）共同对账确认：截至本协议签署日，债务方就「{{debtReason}}」尚欠债权方无争议本金人民币 {{debtAmountYuan}} 元。本函签署构成债务方对全部欠款的明确承认。' },
      { clauseId: 'c2', heading: '第二条 分期还款计划与加速到期', body: '还款计划：{{repaymentPlan}}。若债务方任一期逾期超过 3 个工作日，全部剩余未还本金立即自动加速到期，债权方有权一并追索并按日万分之五计收逾期违约金及维权律师费。' },
      { clauseId: 'c3', heading: '第三条 管辖法院', body: '因本协议引发的诉讼，双方一致约定由 {{jurisdictionCity}} 人民法院管辖。' },
    ],
  },
  {
    code: 'tpl_store_partnership',
    category: 'FINANCE_EQUITY',
    contractType: 'PARTNERSHIP',
    name: '门店小股东/合伙人合作协议',
    pitfallSummary: '实缴出资约束、退伙折价机制、同业竞争禁止与亏损补足清算',
    estimatedMinutes: 3,
    recommendedKeywords: ['餐饮', '美业', '零售', '文旅', '合伙'],
    mandatoryHighlights: ['实缴出资违约稀释', '中途退伙折价退出机制', '同业竞争禁止', '盈亏共担与散伙清算'],
    fields: [
      { key: 'storeName', label: '合伙门店名称', type: 'text', required: true, placeholder: '请输入门店名称' },
      F_PARTY_A,
      F_PARTY_B,
      { key: 'capitalPlan', label: '各方实缴出资与持股比例', type: 'textarea', required: true, placeholder: '如：甲方实缴 30 万占 60%，乙方实缴 20 万占 40%' },
      { key: 'profitCycle', label: '分红核算周期', type: 'text', required: true, defaultValue: '按季度核算净利润，预留 20% 经营备用金后按实缴比例分配' },
      F_START,
    ],
    baseClauses: [
      { clauseId: 'c1', heading: '第一条 出资实缴与分工', body: '甲方（{{partyA}}）与乙方（{{partyB}}）自 {{startDate}} 起共同合作经营「{{storeName}}」。出资与占比：{{capitalPlan}}。未按期足额实缴出资的，按实际出资比例同比例稀释分红权。' },
      { clauseId: 'c2', heading: '第二条 财务透明与分红亏损', body: '分红机制：{{profitCycle}}。门店产生经营亏损时，各方按持股比例共同承担并按需补足流动资金。' },
      { clauseId: 'c3', heading: '第三条 退伙折价与同业禁止', body: '合作未满 12 个月单方要求退伙的，按经审计净资产 80% 折价结算且不得带走门店品牌、客户或核心团队；合作期间及退出后 12 个月内不得在门店周边 3 公里内经营同业竞争项目。' },
    ],
  },
];

/** 按租户一级行业字符串判断是否属于本行业高频推荐模板 */
export function isTemplateRecommendedForIndustry(
  def: StaticTemplateDef,
  industry: string | null | undefined,
): boolean {
  const norm = (industry ?? '').trim();
  if (!norm) return def.recommendedKeywords.includes('全行业');
  return def.recommendedKeywords.some(
    (kw) => kw === '全行业' || norm.includes(kw) || kw.includes(norm),
  );
}

/** 列出全部 15 套模板并按本行业推荐置顶排序 */
export function listLegalTemplateMetas(opts?: {
  readonly industry?: string | null;
  readonly category?: LegalTemplateCategory;
  readonly keyword?: string;
}): LegalTemplateMetaDto[] {
  const kw = opts?.keyword?.trim().toLowerCase() ?? '';
  const items = LEGAL_TEMPLATE_REGISTRY.filter((t) => {
    if (opts?.category && t.category !== opts.category) return false;
    if (kw) {
      const hay = `${t.name} ${t.pitfallSummary} ${t.mandatoryHighlights.join(' ')}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  }).map((t): LegalTemplateMetaDto => ({
    code: t.code,
    category: t.category,
    categoryLabel: LEGAL_TEMPLATE_CATEGORY_LABELS[t.category],
    contractType: t.contractType,
    name: t.name,
    pitfallSummary: t.pitfallSummary,
    estimatedMinutes: t.estimatedMinutes,
    questionCount: t.fields.length,
    recommended: isTemplateRecommendedForIndustry(t, opts?.industry),
    mandatoryHighlights: t.mandatoryHighlights,
    fields: t.fields,
    baseClauses: t.baseClauses,
  }));

  return items.sort((a, b) => Number(b.recommended) - Number(a.recommended));
}

export function findLegalTemplateByCode(code: string): StaticTemplateDef | null {
  return LEGAL_TEMPLATE_REGISTRY.find((t) => t.code === code) ?? null;
}

/** 确定性 0 积分变量插值渲染条款（保留未填占位符便于用户预览核对） */
export function renderTemplateClausesDeterministic(
  def: StaticTemplateDef,
  variables: Record<string, string | number | boolean | null | undefined>,
): TemplateClauseBlock[] {
  return def.baseClauses.map((clause) => {
    let body = clause.body;
    for (const field of def.fields) {
      const rawVal = variables[field.key];
      const strVal =
        rawVal !== undefined && rawVal !== null && String(rawVal).trim() !== ''
          ? String(rawVal).trim()
          : field.defaultValue ?? `【待填：${field.label}】`;
      body = body.replaceAll(`{{${field.key}}}`, strVal);
    }
    return {
      clauseId: clause.clauseId,
      heading: clause.heading,
      body,
    };
  });
}
