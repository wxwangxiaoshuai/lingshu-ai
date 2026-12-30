import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  LEGAL_COPY,
  LEGAL_PRESET_PLAYBOOKS,
  renderPresetPlaybookRuleText,
  validateTemplateHardRules,
  type StoreId,
  type UserId,
} from '@lingshu/shared';
import {
  buildAutoNodesForLedger,
  buildStructuredDocxBuffer,
  computeLedgerStatus,
  findLegalTemplateByCode,
  LEGAL_TEMPLATE_REGISTRY,
  listLegalTemplateMetas,
  renderTemplateClausesDeterministic,
  resolveAlertTier,
  resolveLegalAlertRecipients,
} from './index.js';
import { getLocalComplaintFallback } from '../wecom/domain/complaint-first-aid.js';

describe('Feature 903：纯领域核心逻辑（零 I/O）', () => {
  it('15 套高频模板矩阵：完整覆盖 5 大类且按租户行业智能置顶推荐', () => {
    expect(LEGAL_TEMPLATE_REGISTRY).toHaveLength(15);

    const catering = listLegalTemplateMetas({ industry: '本地餐饮' });
    expect(catering).toHaveLength(15);
    expect(catering[0]?.recommended).toBe(true);
    const shopLease = catering.find((t) => t.code === 'tpl_shop_lease');
    expect(shopLease?.recommended).toBe(true);

    const b2b = listLegalTemplateMetas({ industry: 'B2B 企业服务' });
    const b2bService = b2b.find((t) => t.code === 'tpl_b2b_service');
    expect(b2bService?.recommended).toBe(true);
  });

  it('确定性法定硬红线校验：精准拦截《劳动合同法》第 19 条试用期超上限、日期倒挂与免租期超总租期', () => {
    // 1 年期（12 个月）劳动合同试用期最多 2 个月，填 3 个月必须 BLOCK
    const laborIssues = validateTemplateHardRules('tpl_fulltime_labor', {
      contractTermMonths: 12,
      probationMonths: 3,
    });
    expect(laborIssues.some((i) => i.severity === 'BLOCK' && i.field === 'probationMonths')).toBe(true);

    // 2 个月期限合同不得约定试用期
    const shortLaborIssues = validateTemplateHardRules('tpl_fulltime_labor', {
      contractTermMonths: 2,
      probationMonths: 1,
    });
    expect(shortLaborIssues.some((i) => i.severity === 'BLOCK' && i.message.includes('不满 3 个月'))).toBe(true);

    // 日期倒挂阻断
    const dateIssues = validateTemplateHardRules('tpl_shop_lease', {
      startDate: '2026-06-01',
      endDate: '2026-05-01',
    });
    expect(dateIssues.some((i) => i.severity === 'BLOCK' && i.field === 'endDate')).toBe(true);

    // 免租期超过总租期阻断
    const rentFreeIssues = validateTemplateHardRules('tpl_shop_lease', {
      startDate: '2026-01-01',
      endDate: '2026-01-10',
      rentFreeDays: 30,
    });
    expect(rentFreeIssues.some((i) => i.severity === 'BLOCK' && i.field === 'rentFreeDays')).toBe(true);

    // 违约金超过 30% 返回 WARN 强预警不阻断
    const penaltyIssues = validateTemplateHardRules('tpl_channel_agency', {
      penaltyPercent: 50,
    });
    expect(penaltyIssues.some((i) => i.severity === 'WARN' && i.field === 'penaltyPercent')).toBe(true);
    expect(penaltyIssues.some((i) => i.severity === 'BLOCK')).toBe(false);
  });

  it('0 积分标准填表渲染与结构化 .docx 内存导出（零磁盘残留）', async () => {
    const tpl = findLegalTemplateByCode('tpl_shop_lease')!;
    const clauses = renderTemplateClausesDeterministic(tpl, {
      stance: '承租方（门店）',
      partyA: '上海商业广场有限公司',
      partyB: '畅营家静安旗舰店',
      address: '静安区南京西路 88 号',
      startDate: '2026-01-01',
      endDate: '2028-12-31',
      rentFreeDays: 45,
      monthlyRentYuan: '28,000 元/月，押二付三',
    });
    expect(clauses.length).toBeGreaterThanOrEqual(4);
    expect(clauses[0]?.body).toContain('上海商业广场有限公司');
    expect(clauses[1]?.body).toContain('45 天');

    const buf = await buildStructuredDocxBuffer({
      title: '商铺房屋租赁合同（畅营家静安旗舰店）',
      clauses,
      disclaimer: LEGAL_COPY.DISCLAIMER_INLINE,
    });
    const zip = await JSZip.loadAsync(buf);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('商铺房屋租赁合同');
    expect(xml).toContain('签字盖章栏');
    expect(xml).toContain('不构成执业律师正式法律意见');
  });

  it('合同履约台账状态机、自动节点生成与 946 按人/多门店精准隔离路由', () => {
    const nodes = buildAutoNodesForLedger({
      expiryDate: '2027-01-10',
      autoRenew: true,
      autoRenewNoticeDays: 30,
      existingNodes: [],
    });
    expect(nodes).toHaveLength(2);
    expect(nodes.find((n) => n.nodeType === 'AUTO_RENEW_NOTICE')?.dueDate).toBe('2026-12-11');

    expect(
      computeLedgerStatus({
        expiryDate: '2027-01-10',
        nodes: [{ status: 'PENDING', dueDate: '2027-01-05' }],
        todayCn: '2026-12-30',
      }),
    ).toBe('EXPIRING_SOON');
    expect(
      computeLedgerStatus({
        expiryDate: null,
        nodes: [],
        todayCn: '2026-12-30',
      }),
    ).toBe('PENDING_DATE');

    expect(resolveAlertTier(5)).toBe('D7');
    expect(resolveAlertTier(14)).toBe('D15');
    expect(resolveAlertTier(28)).toBe('D30');
    expect(resolveAlertTier(31)).toBeNull();

    const m1 = 'st_m1' as StoreId;
    const m2 = 'st_m2' as StoreId;
    const users = [
      { userId: 'usr_owner' as UserId, role: 'tenant_owner' as const, storeId: null, status: 'ACTIVE' as const },
      { userId: 'usr_mgr_m1' as UserId, role: 'store_manager' as const, storeId: m1, status: 'ACTIVE' as const },
      { userId: 'usr_mgr_m1_off' as UserId, role: 'store_manager' as const, storeId: m1, status: 'DISABLED' as const },
      { userId: 'usr_mgr_m2' as UserId, role: 'store_manager' as const, storeId: m2, status: 'ACTIVE' as const },
      { userId: 'usr_op_m1' as UserId, role: 'store_operator' as const, storeId: m1, status: 'ACTIVE' as const },
    ];

    // 总部级合同（storeId = null）严格仅投老板，绝不投给任何店长或运营
    expect(resolveLegalAlertRecipients(users, null)).toEqual(['usr_owner']);
    // 门店 M1 合同投老板 + M1 ACTIVE 店长（排除停用店长、M2 店长与运营）
    expect(resolveLegalAlertRecipients(users, m1)).toEqual(['usr_owner', 'usr_mgr_m1']);
  });

  it('8 条预置企业法务底线与 927 客诉急救 4 场景本地确定性防线', () => {
    expect(LEGAL_PRESET_PLAYBOOKS).toHaveLength(8);
    const paymentDef = LEGAL_PRESET_PLAYBOOKS.find((p) => p.presetCode === 'pb_payment_term')!;
    expect(renderPresetPlaybookRuleText(paymentDef, '15天')).toContain('15天');

    const fallback = getLocalComplaintFallback('THREAT_12315');
    expect(fallback.forbiddenPhrases.length).toBeGreaterThanOrEqual(2);
    expect(fallback.safeScripts).toHaveLength(2);
    expect(fallback.safeScripts.every((s) => s.compliancePassed)).toBe(true);
  });
});
