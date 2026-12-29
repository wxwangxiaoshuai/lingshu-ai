import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import type { StoreId, TenantId, TraceId, UserId, VerifiedLegalCitation } from '@lingshu/shared';
import {
  assertLegalRecordAccess,
  buildPreSignChecklist,
  computeCancelledPoints,
  computeContractSemanticDiff,
  computeQccStageCapPoints,
  detectOffPaperPitfalls,
  evaluateCompanyRisk,
  exportContractDocxBuffer,
  isLikelyNaturalPerson,
  sanitizeFindingCitations,
} from './index.js';

describe('905 法务纯领域核心算法（零 I/O）', () => {
  it('正文/法源分离：过滤虚构与已废止法条、清除残句、无有效法条强制断言降级为实务谈判建议', () => {
    const registry = new Map<string, VerifiedLegalCitation>([
      [
        'law_1',
        {
          key: 'law_1',
          kind: 'law',
          badgeLabel: '法:1',
          title: '中华人民共和国民法典第五百八十五条',
          effectiveStatus: 'EFFECTIVE',
          excerpt: '约定的违约金过分高于造成的损失的，人民法院或者仲裁机构可以根据当事人的请求予以适当减少。',
        },
      ],
      [
        'law_repealed',
        {
          key: 'law_repealed',
          kind: 'law',
          badgeLabel: '法:2',
          title: '旧合同法（已废止）',
          effectiveStatus: 'REPEALED',
          excerpt: '已废止条文',
        },
      ],
    ]);

    const res1 = sanitizeFindingCitations(
      {
        clauseId: 'cl_1',
        severity: 'REDLINE',
        title: '违约金过高',
        explanation: '约定的违约金显著高于实际损失 [法:99]，建议下调至 15% 封顶。',
        citationKeys: ['law_1', 'law_repealed', 'law_fake'],
        assertsStatutoryRule: true,
        originalText: '违约金50%',
        suggestedText: '违约金不超过15%',
        negotiationScript: '建议下调至15%',
      },
      registry,
    );
    expect(res1.explanation).not.toContain('[法:99]');
    expect(res1.citationKeys).toEqual(['law_1']);
    expect(res1.evidenceLevel).toBe('STATUTORY_VERIFIED');

    const res2 = sanitizeFindingCitations(
      {
        clauseId: 'cl_2',
        severity: 'NEGOTIABLE',
        title: '账期过长',
        explanation: '账期超过 60 天对小微现金流压力较大。',
        citationKeys: ['law_repealed', 'law_fake'],
        assertsStatutoryRule: true,
        originalText: '账期60天',
        suggestedText: '账期15天',
        negotiationScript: '希望能缩短到15天',
      },
      registry,
    );
    expect(res2.citationKeys).toEqual([]);
    expect(res2.evidenceLevel).toBe('PRACTICE_SUGGESTION');
  });

  it('企查查风控评级：老赖红灯一票否决、正常小微实缴0防误杀、空壳组合黄灯、加盟商标3维核验', () => {
    const red = evaluateCompanyRisk({
      regStatus: '存续',
      establishedMonths: 36,
      paidInCapitalYuan: 500_000,
      insuredCount: 10,
      inAbnormalList: false,
      isDishonestExecutor: true,
      isHighConsumptionLimited: false,
      majorExecutionAmountYuan: 0,
      equityFrozenOrPledged: false,
      recentLegalRepChanges6m: 0,
    });
    expect(red.riskLevel).toBe('RED');
    expect(red.autoClauseAdvices.length).toBeGreaterThan(0);

    // 存续 5 年、无异常但实缴资本为 0 的正常小微 → 判 GREEN 防误杀
    const greenSmallBiz = evaluateCompanyRisk({
      regStatus: '存续',
      establishedMonths: 60,
      paidInCapitalYuan: 0,
      insuredCount: 5,
      inAbnormalList: false,
      isDishonestExecutor: false,
      isHighConsumptionLimited: false,
      majorExecutionAmountYuan: 0,
      equityFrozenOrPledged: false,
      recentLegalRepChanges6m: 0,
    });
    expect(greenSmallBiz.riskLevel).toBe('GREEN');

    // 加盟商标权利人与签约主体不一致 → 判 YELLOW 并注入授权链建议
    const franchise = evaluateCompanyRisk({
      regStatus: '存续',
      establishedMonths: 36,
      paidInCapitalYuan: 100_000,
      insuredCount: 12,
      inAbnormalList: false,
      isDishonestExecutor: false,
      isHighConsumptionLimited: false,
      majorExecutionAmountYuan: 0,
      equityFrozenOrPledged: false,
      recentLegalRepChanges6m: 0,
      trademarkCheck: {
        checked: true,
        status: 'PENDING',
        classMatched: false,
        holderMatchesCounterparty: false,
      },
    });
    expect(franchise.riskLevel).toBe('YELLOW');
    expect(franchise.autoClauseAdvices.some((a) => a.includes('授权书'))).toBe(true);
  });

  it('自然人识别与纸面外三大防坑（企业私户告警、自然人本人收款不误报）', () => {
    expect(isLikelyNaturalPerson('张三')).toBe(true);
    expect(isLikelyNaturalPerson('北京星河餐饮有限公司')).toBe(false);
    expect(isLikelyNaturalPerson('朝阳区老王烧烤店')).toBe(false);

    const corpPitfalls = detectOffPaperPitfalls({
      fullText: '合同日期：____年__月__日。详见附件一《消防合格证》。收款户名：王五。',
      counterpartyName: '北京星河商业管理有限公司',
      isNaturalPerson: false,
    });
    expect(corpPitfalls.map((p) => p.category)).toEqual(
      expect.arrayContaining(['BLANK_FIELD', 'MISSING_ATTACHMENT', 'PRIVATE_ACCOUNT']),
    );

    const naturalPitfalls = detectOffPaperPitfalls({
      fullText: '出租方：张三。收款人：张三。租金每月 8000 元。',
      counterpartyName: '张三',
      isNaturalPerson: true,
    });
    expect(naturalPitfalls.some((p) => p.category === 'PRIVATE_ACCOUNT')).toBe(false);

    const checklist = buildPreSignChecklist({
      contractType: 'LEASE',
      offPaperPitfalls: corpPitfalls,
      companyRiskLevel: 'RED',
    });
    expect(checklist).toHaveLength(3);
  });

  it('取消审查折后阶段实耗结算：严格受 heldPoints 封顶，不击穿套餐折扣', () => {
    // 假设 PRO 享 8 折：heldPoints = 24，qccStagePoints = 8
    const qccCap = computeQccStageCapPoints(24);
    expect(qccCap).toBe(8);
    expect(computeCancelledPoints({ isTrialFree: false, billingStage: 'NONE', heldPoints: 24, qccStagePoints: qccCap })).toBe(0);
    expect(computeCancelledPoints({ isTrialFree: false, billingStage: 'QCC_DONE', heldPoints: 24, qccStagePoints: qccCap })).toBe(8);
    expect(computeCancelledPoints({ isTrialFree: false, billingStage: 'REVIEW_STARTED', heldPoints: 24, qccStagePoints: qccCap })).toBe(24);
    expect(computeCancelledPoints({ isTrialFree: true, billingStage: 'REVIEW_STARTED', heldPoints: 0, qccStagePoints: 0 })).toBe(0);
  });

  it('防篡改语义比对：版式去噪实质一致判绿标，篡改违约金判高危', () => {
    const same = computeContractSemanticDiff(
      ['第 1 页 共 2 页', '第一条 租金每月 10000 元。'],
      ['Page 1 of 2', '第一条   租金每月 10000 元。'],
    );
    expect(same.isSubstantivelySame).toBe(true);
    expect(same.highRiskCount).toBe(0);

    const tampered = computeContractSemanticDiff(
      ['第一条 违约金为合同总额的 10%。'],
      ['第一条 违约金为合同总额的 30%。'],
    );
    expect(tampered.isSubstantivelySame).toBe(false);
    expect(tampered.highRiskCount).toBe(1);
    expect(tampered.diffItems[0]?.severity).toBe('HIGH');
  });

  it('三角色 × 多门店 IDOR 行级防越权守卫', () => {
    const storeA = 'st_a' as StoreId;
    const storeB = 'st_b' as StoreId;
    const ownerCtx = { role: 'tenant_owner' as const, userId: 'usr_owner' as UserId, storeId: storeA };
    const mgrACtx = { role: 'store_manager' as const, userId: 'usr_mgr_a' as UserId, storeId: storeA };
    const opCtx = { role: 'store_operator' as const, userId: 'usr_op' as UserId, storeId: storeA };

    // 老板全放行
    expect(() => assertLegalRecordAccess(ownerCtx, { storeId: storeB, createdBy: 'usr_other' }, 'DELETE')).not.toThrow();
    // 店长可读写本门店他人记录，但禁止删除他人记录
    expect(() => assertLegalRecordAccess(mgrACtx, { storeId: storeA, createdBy: 'usr_other' }, 'READ')).not.toThrow();
    expect(() => assertLegalRecordAccess(mgrACtx, { storeId: storeA, createdBy: 'usr_other' }, 'DELETE')).toThrow();
    expect(() => assertLegalRecordAccess(mgrACtx, { storeId: storeA, createdBy: 'usr_mgr_a' }, 'DELETE')).not.toThrow();
    // 店长跨门店访问拦截
    expect(() => assertLegalRecordAccess(mgrACtx, { storeId: storeB, createdBy: 'usr_mgr_b' }, 'READ')).toThrow();
    // 运营访问合同拦截
    expect(() => assertLegalRecordAccess(opCtx, { storeId: storeA, createdBy: 'usr_op' }, 'READ')).toThrow();
  });

  it('OOXML 双版内存导出：原位修订注入 <w:del>/<w:ins> 且未匹配锚点降级文末汇总', async () => {
    const zip = new JSZip();
    zip.file(
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    );
    zip.file(
      'word/document.xml',
      '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>押金概不退还</w:t></w:r></w:p><w:sectPr/></w:body></w:document>',
    );
    const sourceBuffer = await zip.generateAsync({ type: 'nodebuffer' });

    const redlineRes = await exportContractDocxBuffer({
      title: '商铺租赁合同',
      sourceFormat: 'DOCX',
      sourceBuffer,
      mode: 'DOCX_REDLINE',
      acceptedFindings: [
        {
          findingId: 'f1',
          title: '押金退还',
          originalText: '押金概不退还',
          finalText: '租期届满后7日内无息退还押金',
          explanation: '不退押金属于霸王条款',
          severity: 'REDLINE',
        },
        {
          findingId: 'f2',
          title: '跨段落复杂条款',
          originalText: '不存在的锚点文本',
          finalText: '补充条款内容',
          explanation: '测试锚点降级',
          severity: 'MISSING',
        },
      ],
      preSignChecklist: ['步骤1', '步骤2', '步骤3'],
      disclaimer: '非执业律师免责声明',
    });

    expect(redlineRes.degradedAnchorsCount).toBe(1);
    const outZip = await JSZip.loadAsync(redlineRes.buffer);
    const outXml = await outZip.file('word/document.xml')!.async('string');
    expect(outXml).toContain('<w:del');
    expect(outXml).toContain('<w:ins');
    expect(outXml).toContain('补充修订汇总表');
    expect(outXml).toContain('非执业律师免责声明');
  });
});
