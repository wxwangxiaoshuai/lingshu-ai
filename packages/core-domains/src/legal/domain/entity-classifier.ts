import type { LegalContractType } from '@lingshu/shared';

const ORG_SUFFIX_RE =
  /(公司|企业|集团|工厂|加工厂|制造厂|工作室|事务所|中心|店|门店|商行|经营部|合作社|合伙|研究院|学院|学校|医院|银行|协会|基金会|委员会|部|社|厂|馆|院|局|厅|署|站|队)$/;

const CHINESE_PERSON_NAME_RE = /^[\u4e00-\u9fa5·]{2,4}$/;

/**
 * 识别签约相对方是否为自然人（纯函数）：
 * - 命中 2~4 字纯中文姓名且不含常见企业/商户组织后缀时，判为自然人；
 * - 自然人直接跳过企查查，避免误报“未查到企业”并浪费付费配额。
 */
export function isLikelyNaturalPerson(name: string | null | undefined): boolean {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return false;
  if (ORG_SUFFIX_RE.test(trimmed)) return false;
  return CHINESE_PERSON_NAME_RE.test(trimmed);
}

/** 自然人签约核对清单（跳过企查查后自动输出） */
export const NATURAL_PERSON_CHECKLIST: readonly string[] = [
  '核验签约自然人身份证原件并留存签字复印件（注明“仅供本合同签约使用”）',
  '涉及房屋/设备出租时，核验不动产权证或有效转租授权书原件',
  '确认收款银行卡户名与签约自然人身份证姓名完全一致，严禁向第三方私户打款',
];

/** 按合同类型返回默认 3 秒快扫勾选的审查重点清单 */
export function getDefaultChecklistByContractType(contractType: LegalContractType): string[] {
  switch (contractType) {
    case 'LEASE':
      return ['租金递增与免租期', '押金退还条件', '消防与营业执照办证责任', '提前解约与装修残值补偿'];
    case 'FRANCHISE':
    case 'BRAND_LICENSE':
      return ['商标权属与合法转授权链', '区域独家保护范围', '加盟费/保证金退还条件', '物料强制采购与违约金上限'];
    case 'SUPPLY':
      return ['交货验收与质保退换标准', '账期与开票前置条件', '逾期交货违约金', '食品安全/产品责任追偿'];
    case 'LABOR':
      return ['试用期时长与工资比例', '加班费与社保缴纳基数', '岗位调动与解除条件', '保密及竞业限制补偿'];
    case 'SERVICE':
      return ['交付里程碑与验收标准', '知识产权归属', '违约责任上限', '保密与数据安全条款'];
    case 'PARTNERSHIP':
      return ['出资方式与股权比例', '利润分配与亏损承担', '退出机制与股权回购定价', '重大事项表决权'];
    default:
      return ['权利义务对等性', '付款节点与发票要求', '违约金与解约条件', '争议管辖法院'];
  }
}

/** 基于合同文本启发式推断合同类型（3 秒快扫 0 LLM 兜底） */
export function inferContractTypeFromText(text: string): LegalContractType {
  const sample = text.slice(0, 3000);
  if (/房屋租赁|商铺租赁|承租方|出租方|租金/.test(sample)) return 'LEASE';
  if (/特许经营|加盟合同|加盟费|品牌授权/.test(sample)) return 'FRANCHISE';
  if (/劳动合同|试用期|社保|竞业限制|甲方聘用/.test(sample)) return 'LABOR';
  if (/采购合同|供货协议|交货验收|货款/.test(sample)) return 'SUPPLY';
  if (/合伙协议|股权转让|出资比例|股东/.test(sample)) return 'PARTNERSHIP';
  if (/服务合同|委托开发|代运营|技术服务/.test(sample)) return 'SERVICE';
  return 'OTHER';
}
