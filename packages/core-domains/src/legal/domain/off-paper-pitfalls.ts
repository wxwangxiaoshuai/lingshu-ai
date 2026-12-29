import type {
  LegalCompanyRiskLevel,
  LegalContractType,
  LegalOffPaperPitfall,
} from '@lingshu/shared';

/**
 * 905 纸面外三大防坑纯规则检出器（3 秒快扫与深度审查共享）：
 * 1. 空白待填项（连续下划线 / 空括号）；
 * 2. 提及未附带的关键附件（如“见附件一”“详见《消防合格证》”等）；
 * 3. 私户/异名收款预警（签约方为企业法人时收款人指向个人姓名或不同公司名触发 HIGH 预警；
 *    签约方为自然人且收款人为签约本人时不误报）。
 */
export function detectOffPaperPitfalls(input: {
  readonly fullText: string;
  readonly counterpartyName?: string | null;
  readonly isNaturalPerson?: boolean;
}): LegalOffPaperPitfall[] {
  const pitfalls: LegalOffPaperPitfall[] = [];
  const text = input.fullText;

  // 1. 空白待填项检测
  const blankMatches = text.match(/_{3,}|（\s{2,}）|\(\s{2,}\)/g);
  if (blankMatches && blankMatches.length > 0) {
    pitfalls.push({
      id: 'pitfall_blank_fields',
      category: 'BLANK_FIELD',
      severity: 'MEDIUM',
      title: `检测到 ${blankMatches.length} 处空白待填项`,
      detail: '合同正文存在未填写的空白下划线或空括号，签字前请逐项填齐或斜线划掉（防止对方事后补填）。',
    });
  }

  // 2. 提及关键附件检测
  const attachmentMatches = Array.from(
    new Set(
      (text.match(/(?:见|详见|附带|附后|作为本合同)?(?:附件[一二三四五六七八九十\d]+|《[^《》]{2,20}(?:合格证|清单|授权书|明细表|协议|执照)》)/g) ?? []),
    ),
  ).slice(0, 5);
  if (attachmentMatches.length > 0) {
    pitfalls.push({
      id: 'pitfall_missing_attachments',
      category: 'MISSING_ATTACHMENT',
      severity: 'MEDIUM',
      title: `合同提及 ${attachmentMatches.length} 项附件/证照需随文核对`,
      detail: `正文提及：${attachmentMatches.join('、')}。签约时务必确认上述附件已真实附带并加盖骑缝章。`,
    });
  }

  // 3. 收款账户私户/异名预警检测
  const payeeMatch = text.match(/(?:收款(?:人|户名|账户名)|户\s*名|开户名)[：:]\s*([^\n，,。;；\s]{2,30})/);
  const payeeName = payeeMatch?.[1]?.trim();
  const counterparty = (input.counterpartyName ?? '').trim();
  if (payeeName && counterparty) {
    const isSame = payeeName === counterparty || counterparty.includes(payeeName) || payeeName.includes(counterparty);
    if (!isSame) {
      const isPersonalPayee = /^[\u4e00-\u9fa5·]{2,4}$/.test(payeeName);
      if (!input.isNaturalPerson || !isSame) {
        pitfalls.push({
          id: 'pitfall_private_account',
          category: 'PRIVATE_ACCOUNT',
          severity: 'HIGH',
          title: isPersonalPayee ? '私户收款高危预警' : '异名账户收款预警',
          detail: `合同约定的收款户名「${payeeName}」与签约相对方「${counterparty}」不一致${
            isPersonalPayee ? '（疑似个人私户）' : ''
          }，存在资金挪用及无法开票/拒认收款风险，请改为公对公结算或要求出具盖章《代收款授权书》。`,
        });
      }
    }
  }

  return pitfalls;
}

/** 动态生成《签字盖章前 3 步防坑自查》（随导出确认弹窗与 Word 末尾附带） */
export function buildPreSignChecklist(input: {
  readonly contractType: LegalContractType;
  readonly offPaperPitfalls: readonly LegalOffPaperPitfall[];
  readonly companyRiskLevel?: LegalCompanyRiskLevel;
  readonly isNaturalPerson?: boolean;
}): string[] {
  const items: string[] = [];

  if (input.offPaperPitfalls.some((p) => p.category === 'PRIVATE_ACCOUNT')) {
    items.push('核对打款账户：严禁向个人私户或异名账户付款，须核对公对公账户或取得加盖公章的《代收款授权书》。');
  } else if (input.companyRiskLevel === 'RED') {
    items.push('高危主体二次确认：对方企业存在失信/高危风险，签字前务必落实实控人连带担保并控制预付款比例。');
  } else if (input.isNaturalPerson) {
    items.push('自然人身份与产权核验：核对对方身份证原件及房产/授权原件，确认收款卡户名与签约人一致。');
  } else {
    items.push('核对用印与骑缝章：确认对方加盖公章或合同专用章（核对名称与合同抬头一字不差），多页合同务必加盖骑缝章。');
  }

  if (input.offPaperPitfalls.some((p) => p.category === 'BLANK_FIELD')) {
    items.push('清零全部空白项：将合同内所有日期、金额及空白下划线填齐，无内容处斜线划去并双方签字确认。');
  } else {
    items.push('终版防篡改核验：对方打印或发回盖章版后，务必用「防篡改比对」验货确认无偷改数字或违约金后再落笔。');
  }

  if (input.contractType === 'LEASE') {
    items.push('留存交房与证照凭证：拍照留存房屋现状、水电表底数及房东产权/消防合格证明复印件。');
  } else if (input.contractType === 'FRANCHISE' || input.contractType === 'BRAND_LICENSE') {
    items.push('核验商标授权原件：留存品牌商标注册证及完整授权链复印件，并核对特许经营备案信息。');
  } else {
    items.push('保留书面沟通记录：将最终确认稿、附件清单与对方确认微信/邮件截屏归档留存，便于后续举证。');
  }

  return items.slice(0, 3);
}
