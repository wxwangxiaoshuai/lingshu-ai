import type { LegalCompanyRiskLevel } from '@lingshu/shared';

export interface CompanyRiskEvaluationInput {
  readonly regStatus: string;
  readonly establishedMonths: number;
  readonly paidInCapitalYuan: number;
  readonly insuredCount: number | null;
  readonly inAbnormalList: boolean;
  readonly isDishonestExecutor: boolean;
  readonly isHighConsumptionLimited: boolean;
  readonly majorExecutionAmountYuan: number;
  readonly equityFrozenOrPledged: boolean;
  readonly recentLegalRepChanges6m: number;
  readonly trademarkCheck?: {
    readonly checked: boolean;
    readonly status: 'REGISTERED' | 'PENDING' | 'REJECTED' | 'INVALID' | 'NOT_FOUND';
    readonly classMatched: boolean;
    readonly holderMatchesCounterparty: boolean;
  };
}

export interface CompanyRiskEvaluationOutput {
  readonly riskLevel: Exclude<LegalCompanyRiskLevel, 'UNVERIFIED'>;
  readonly triggers: string[];
  readonly suggestedTerms: string[];
  readonly autoClauseAdvices: string[];
}

/**
 * 905 企查查防小微误杀组合风控引擎 + 加盟商标 3 维核验（纯函数，零 I/O）：
 * - 红灯一票否决：吊销/注销、失信被执行人（老赖）、限制高消费、大额被执行（≥50 万）；
 * - 黄灯提醒：仅当实缴为 0 且叠加（成立不足 1 年 / 0 参保 / 经营异常）才判空壳组合特征，
 *   绝不单因“实缴资本为 0”误杀存续多年的正常小微企业或个体户；
 * - 加盟/品牌授权场景按需触发商标 3 维核验（法律状态、核定类别、权利人一致性）。
 */
export function evaluateCompanyRisk(
  input: CompanyRiskEvaluationInput,
): CompanyRiskEvaluationOutput {
  const triggers: string[] = [];
  const autoClauseAdvices: string[] = [];
  const suggestedTerms: string[] = [];

  if (/吊销|注销|撤销/.test(input.regStatus)) {
    triggers.push(`企业登记状态异常（${input.regStatus}），不具备合法履约主体资格`);
  }
  if (input.isDishonestExecutor) {
    triggers.push('已被列入失信被执行人（老赖）名单');
  }
  if (input.isHighConsumptionLimited) {
    triggers.push('企业或法定代表人存在限制高消费记录');
  }
  if (input.majorExecutionAmountYuan >= 500_000) {
    triggers.push(`存在大额被执行标的（约 ¥${Math.round(input.majorExecutionAmountYuan).toLocaleString('zh-CN')}）`);
  }

  if (triggers.length > 0) {
    autoClauseAdvices.push('建议暂缓大额预付款，并要求法定代表人/实控人签署个人连带保证责任条款');
    autoClauseAdvices.push('明确要求全额公对公账户结算并凭合规发票付款，严禁向个人私户打款');
    suggestedTerms.push('严禁提前支付大额预付款或加盟费，建议改为分阶段验收后付款');
    suggestedTerms.push('追加法定代表人/实际控制人个人连带担保责任条款');
    return { riskLevel: 'RED', triggers, suggestedTerms, autoClauseAdvices };
  }

  // 防小微误杀：单独实缴为 0 不触发黄灯，必须与空壳高危特征组合出现
  const isShellCombo =
    input.paidInCapitalYuan === 0 &&
    (input.establishedMonths < 12 || input.insuredCount === 0 || input.inAbnormalList);
  if (isShellCombo) {
    triggers.push('实缴资本为 0 且叠加成立不足 1 年 / 零参保 / 经营异常等空壳组合特征');
  }
  if (input.equityFrozenOrPledged) {
    triggers.push('存在股权冻结或高比例质押记录');
  }
  if (input.recentLegalRepChanges6m >= 2) {
    triggers.push(`近 6 个月频繁变更法定代表人（${input.recentLegalRepChanges6m} 次）`);
  }

  if (input.trademarkCheck?.checked) {
    if (input.trademarkCheck.status !== 'REGISTERED') {
      triggers.push('授权品牌商标尚未核准注册或已失效，存在被驳回或侵权风险');
    }
    if (!input.trademarkCheck.classMatched) {
      triggers.push('商标核定服务/商品类别与当前实际经营行业不匹配');
    }
    if (!input.trademarkCheck.holderMatchesCounterparty) {
      triggers.push('商标权利人与签约公司主体不一致，存在无权转授权风险');
      autoClauseAdvices.push('须在合同附件补充商标权利人出具的正式《品牌独占/转授权书》及公章原件核验');
    }
  }

  if (triggers.length > 0) {
    suggestedTerms.push('首期预付款比例建议控制在 30% 以内，尾款验收合格后结算');
    suggestedTerms.push('约定违约退出与保证金无条件退还时限（如 7 个工作日内）');
    return { riskLevel: 'YELLOW', triggers, suggestedTerms, autoClauseAdvices };
  }

  suggestedTerms.push('主体工商与司法状态正常，按常规分期节点与公对公发票条款签约即可');
  return { riskLevel: 'GREEN', triggers, suggestedTerms, autoClauseAdvices };
}
