import { useEffect, useState } from 'react';
import type {
  CatalogPurchaseChannel,
  CatalogSkuEntity,
  CatalogSkuType,
  PlanCode,
} from '@lingshu/shared';
import { microsToYuanString, yuanStringToMicros } from '@lingshu/shared/money';
import {
  Button,
  Divider,
  FormField,
  InlineCallout,
  Modal,
  SelectInput,
  Switch,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import { PlanAgentsBindingSection } from './PlanAgentsBindingSection';

export interface AdminSkuFormDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingSku: CatalogSkuEntity | null;
  readonly onSaved: () => void;
}

const PLAN_OPTIONS = [
  { value: 'TRIAL', label: '面试体验版' },
  { value: 'LITE', label: '轻量获客组' },
  { value: 'PRO', label: '全能增长小队' },
  { value: 'ENTERPRISE', label: '企业定制版' },
];

const SKU_TYPE_CREATE_OPTIONS = [
  { value: 'PLAN', label: '订阅套餐' },
  { value: 'TRIAL_PACK', label: '面试体验礼包' },
  { value: 'CREDIT_PACK', label: '能量点加油包' },
];

const CHANNEL_OPTIONS = [
  { value: 'SELF_SERVE', label: '自助购买' },
  { value: 'CONTACT_SALES', label: '联系销售（商家端隐藏价格）' },
];

function parseOptionalInt(text: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const n = Number.parseInt(trimmed, 10);
  return Number.isNaN(n) ? undefined : n;
}

/** 管理端新建/编辑商品 SKU 抽屉（FR-08：零浮点元换算、首月特惠、销售渠道与 v2 权益配置） */
export function AdminSkuFormDrawer(props: AdminSkuFormDrawerProps) {
  const isEdit = Boolean(props.editingSku);
  const [skuCode, setSkuCode] = useState('');
  const [skuType, setSkuType] = useState<CatalogSkuType>('PLAN');
  const [planCode, setPlanCode] = useState<PlanCode>('LITE');
  const [purchaseChannel, setPurchaseChannel] = useState<CatalogPurchaseChannel>('SELF_SERVE');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [badgeText, setBadgeText] = useState('');
  const [highlight, setHighlight] = useState(false);
  const [sortOrder, setSortOrder] = useState('100');
  const [basePriceYuan, setBasePriceYuan] = useState('199.00');
  const [firstMonthPromoYuan, setFirstMonthPromoYuan] = useState('');
  const [quarterlyDiscountBps, setQuarterlyDiscountBps] = useState('9000');
  const [yearlyDiscountBps, setYearlyDiscountBps] = useState('8000');
  const [yearlyBonusMonths, setYearlyBonusMonths] = useState('1');
  const [monthlyGrantPoints, setMonthlyGrantPoints] = useState('15000');
  const [grantPoints, setGrantPoints] = useState('');
  const [validDays, setValidDays] = useState('30');
  const [freeStorageGb, setFreeStorageGb] = useState('20');
  const [cloudConcurrencyLimit, setCloudConcurrencyLimit] = useState('3');
  const [creditPackDiscountBps, setCreditPackDiscountBps] = useState('10000');
  const [carryoverRateBps, setCarryoverRateBps] = useState('5000');
  const [allowTempHire, setAllowTempHire] = useState(false);
  const [enabledAgents, setEnabledAgents] = useState<readonly string[]>(['orchestrator']);
  const [tempHireableAgents, setTempHireableAgents] = useState<readonly string[]>([]);
  const [maxDaysSinceReg, setMaxDaysSinceReg] = useState('');
  const [maxPurchasesPerTenant, setMaxPurchasesPerTenant] = useState('');
  const [changeNote, setChangeNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    setError(null);
    const s = props.editingSku;
    if (s) {
      setSkuCode(s.skuCode);
      setSkuType(s.skuType);
      setPlanCode(s.planCode ?? 'LITE');
      setPurchaseChannel(s.purchaseChannel);
      setDisplayName(s.displayName);
      setDescription(s.description);
      setBadgeText(s.badgeText ?? '');
      setHighlight(s.highlight);
      setSortOrder(String(s.sortOrder));
      setBasePriceYuan(microsToYuanString(s.basePriceMicros));
      setFirstMonthPromoYuan(
        s.cycleDiscounts.firstMonthPromoPriceMicros !== undefined
          ? microsToYuanString(s.cycleDiscounts.firstMonthPromoPriceMicros)
          : '',
      );
      setQuarterlyDiscountBps(String(s.cycleDiscounts.quarterlyDiscountBps ?? ''));
      setYearlyDiscountBps(String(s.cycleDiscounts.yearlyDiscountBps ?? ''));
      setYearlyBonusMonths(String(s.cycleDiscounts.yearlyBonusMonths ?? ''));
      setMonthlyGrantPoints(String(s.payload.monthlyGrantPoints ?? ''));
      setGrantPoints(String(s.payload.grantPoints ?? ''));
      setValidDays(String(s.payload.validDays ?? ''));
      setFreeStorageGb(String(s.payload.freeStorageGb ?? ''));
      setCloudConcurrencyLimit(String(s.payload.cloudConcurrencyLimit ?? ''));
      setCreditPackDiscountBps(String(s.payload.creditPackDiscountBps ?? ''));
      setCarryoverRateBps(String(s.payload.carryoverRateBps ?? ''));
      setAllowTempHire(Boolean(s.payload.allowTempHire));
      const rawEnabled = Array.isArray(s.payload.enabledAgents)
        ? s.payload.enabledAgents.filter((x): x is string => typeof x === 'string')
        : ['orchestrator'];
      setEnabledAgents(rawEnabled.includes('orchestrator') ? rawEnabled : ['orchestrator', ...rawEnabled]);
      const rawTemp = Array.isArray(s.payload.tempHireableAgents)
        ? s.payload.tempHireableAgents.filter((x): x is string => typeof x === 'string')
        : [];
      setTempHireableAgents(rawTemp.filter((code) => !rawEnabled.includes(code)));
      setMaxDaysSinceReg(
        s.eligibilityRule?.maxDaysSinceRegistration !== undefined
          ? String(s.eligibilityRule.maxDaysSinceRegistration)
          : '',
      );
      setMaxPurchasesPerTenant(
        s.eligibilityRule?.maxPurchasesPerTenant !== undefined
          ? String(s.eligibilityRule.maxPurchasesPerTenant)
          : '',
      );
      setChangeNote('');
    } else {
      setSkuCode('');
      setSkuType('PLAN');
      setPlanCode('LITE');
      setPurchaseChannel('SELF_SERVE');
      setDisplayName('');
      setDescription('');
      setBadgeText('');
      setHighlight(false);
      setSortOrder('100');
      setBasePriceYuan('199.00');
      setFirstMonthPromoYuan('');
      setQuarterlyDiscountBps('9000');
      setYearlyDiscountBps('8000');
      setYearlyBonusMonths('1');
      setMonthlyGrantPoints('15000');
      setGrantPoints('10000');
      setValidDays('365');
      setFreeStorageGb('20');
      setCloudConcurrencyLimit('3');
      setCreditPackDiscountBps('10000');
      setCarryoverRateBps('5000');
      setAllowTempHire(false);
      setEnabledAgents(['orchestrator']);
      setTempHireableAgents([]);
      setMaxDaysSinceReg('');
      setMaxPurchasesPerTenant('');
      setChangeNote('');
    }
  }, [props.open, props.editingSku]);

  async function handleSave() {
    if (submitting) return;
    setError(null);
    let basePriceMicros: number;
    let firstMonthPromoPriceMicros: number | undefined;
    try {
      basePriceMicros = yuanStringToMicros(basePriceYuan.trim());
      if (firstMonthPromoYuan.trim()) {
        firstMonthPromoPriceMicros = yuanStringToMicros(firstMonthPromoYuan.trim());
      }
    } catch {
      setError('金额格式不正确，请输入合法的人民币数值（如 199 或 9.90）');
      return;
    }

    const cycleDiscounts =
      skuType === 'PLAN'
        ? {
            ...(firstMonthPromoPriceMicros !== undefined ? { firstMonthPromoPriceMicros } : {}),
            ...(parseOptionalInt(quarterlyDiscountBps) !== undefined
              ? { quarterlyDiscountBps: parseOptionalInt(quarterlyDiscountBps) }
              : {}),
            ...(parseOptionalInt(yearlyDiscountBps) !== undefined
              ? { yearlyDiscountBps: parseOptionalInt(yearlyDiscountBps) }
              : {}),
            ...(parseOptionalInt(yearlyBonusMonths) !== undefined
              ? { yearlyBonusMonths: parseOptionalInt(yearlyBonusMonths) }
              : {}),
          }
        : {};

    const payload = {
      ...(props.editingSku?.payload ?? {}),
      ...(skuType === 'PLAN'
        ? {
            monthlyGrantPoints: parseOptionalInt(monthlyGrantPoints),
            freeStorageGb: parseOptionalInt(freeStorageGb),
            cloudConcurrencyLimit: parseOptionalInt(cloudConcurrencyLimit),
            creditPackDiscountBps: parseOptionalInt(creditPackDiscountBps),
            carryoverRateBps: parseOptionalInt(carryoverRateBps),
            allowTempHire,
            enabledAgents: enabledAgents.includes('orchestrator')
              ? [...enabledAgents]
              : ['orchestrator', ...enabledAgents],
            tempHireableAgents: allowTempHire
              ? tempHireableAgents.filter((code) => !enabledAgents.includes(code))
              : [],
          }
        : {
            grantPoints: parseOptionalInt(grantPoints),
            validDays: parseOptionalInt(validDays),
          }),
    };

    const parsedMaxDays = parseOptionalInt(maxDaysSinceReg);
    const parsedMaxPurchases = parseOptionalInt(maxPurchasesPerTenant);
    const eligibilityRule =
      parsedMaxDays !== undefined || parsedMaxPurchases !== undefined
        ? {
            ...(props.editingSku?.eligibilityRule ?? {}),
            ...(parsedMaxDays !== undefined ? { maxDaysSinceRegistration: parsedMaxDays } : {}),
            ...(parsedMaxPurchases !== undefined ? { maxPurchasesPerTenant: parsedMaxPurchases } : {}),
          }
        : null;

    setSubmitting(true);
    try {
      if (isEdit && props.editingSku) {
        await adminBillingApi.updateSku(props.editingSku.skuCode, {
          purchaseChannel,
          displayName: displayName.trim(),
          description: description.trim(),
          badgeText: badgeText.trim() || null,
          highlight,
          sortOrder: parseOptionalInt(sortOrder) ?? 100,
          basePriceMicros,
          cycleDiscounts,
          payload,
          eligibilityRule,
          changeNote: changeNote.trim() || '更新商品配置',
        });
        toast.success(`商品 ${props.editingSku.skuCode} 已更新并归档新版本`);
      } else {
        await adminBillingApi.createSku({
          skuCode: skuCode.trim(),
          skuType,
          planCode: skuType === 'PLAN' || skuType === 'TRIAL_PACK' ? planCode : null,
          purchaseChannel,
          displayName: displayName.trim(),
          description: description.trim(),
          badgeText: badgeText.trim() || null,
          highlight,
          sortOrder: parseOptionalInt(sortOrder) ?? 100,
          status: 'DRAFT',
          basePriceMicros,
          cycleDiscounts,
          payload,
          eligibilityRule,
          changeNote: changeNote.trim() || '新建商品',
        });
        toast.success(`已创建草稿商品 ${skuCode.trim()}`);
      }
      props.onOpenChange(false);
      props.onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存商品失败，请检查表单项');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="xl"
      title={isEdit ? `编辑商品 · ${props.editingSku?.skuCode}` : '新建商品'}
      description="金额按人民币“元”录入并自动零浮点换算；保存后版本号自动 +1"
      footer={
        <div className="admin-ops-end-ops" style={{ marginTop: 0 }}>
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSave()}>
            保存
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="商品编码（skuCode）" id="sku-code">
            {(c) => (
              <TextInput {...c} name="skuCode" autoComplete="off" spellCheck={false} disabled={isEdit} value={skuCode} onChange={(e) => setSkuCode(e.target.value)} placeholder="如 PLAN_PRO…" />
            )}
          </FormField>
          <FormField label="商品分类" id="sku-type">
            {(c) => (
              <SelectInput
                {...c}
                disabled={isEdit}
                value={skuType}
                onValueChange={(v) => setSkuType(v as CatalogSkuType)}
                options={SKU_TYPE_CREATE_OPTIONS}
              />
            )}
          </FormField>
          {skuType === 'PLAN' || skuType === 'TRIAL_PACK' ? (
            <FormField label="关联套餐档位" id="sku-plan">
              {(c) => (
                <SelectInput
                  {...c}
                  disabled={isEdit}
                  value={planCode}
                  onValueChange={(v) => setPlanCode(v as PlanCode)}
                  options={PLAN_OPTIONS}
                />
              )}
            </FormField>
          ) : null}
          <FormField label="销售渠道" id="sku-channel">
            {(c) => (
              <SelectInput
                {...c}
                value={purchaseChannel}
                onValueChange={(v) => setPurchaseChannel(v as CatalogPurchaseChannel)}
                options={CHANNEL_OPTIONS}
              />
            )}
          </FormField>
          <FormField label="展示名称" id="sku-name">
            {(c) => <TextInput {...c} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />}
          </FormField>
          <FormField label={purchaseChannel === 'CONTACT_SALES' ? '内部参考指导月价（元 · 商家不可见）' : '基准价格（元）'} id="sku-price">
            {(c) => <TextInput {...c} value={basePriceYuan} onChange={(e) => setBasePriceYuan(e.target.value)} />}
          </FormField>
          <FormField label="推荐角标（≤8字）" id="sku-badge">
            {(c) => <TextInput {...c} value={badgeText} onChange={(e) => setBadgeText(e.target.value)} placeholder="如 省心主力" />}
          </FormField>
          <FormField label="排序权重" id="sku-sort">
            {(c) => <TextInput {...c} type="number" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} />}
          </FormField>
        </div>

        <FormField label="商品简介" id="sku-desc">
          {(c) => <Textarea {...c} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </FormField>

        <div className="flex items-center justify-between">
          <Text size="label" weight="medium">是否推荐高亮展示</Text>
          <Switch checked={highlight} onCheckedChange={setHighlight} aria-label="是否推荐高亮展示" />
        </div>

        <Divider />

        {skuType === 'PLAN' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label="首月转正特惠价（元，选填）" id="sku-promo">
              {(c) => <TextInput {...c} value={firstMonthPromoYuan} onChange={(e) => setFirstMonthPromoYuan(e.target.value)} placeholder="如 99.00" />}
            </FormField>
            <FormField label="季付折扣（bps，9000=9折）" id="sku-q-bps">
              {(c) => <TextInput {...c} type="number" value={quarterlyDiscountBps} onChange={(e) => setQuarterlyDiscountBps(e.target.value)} />}
            </FormField>
            <FormField label="年付折扣（bps，8000=8折）" id="sku-y-bps">
              {(c) => <TextInput {...c} type="number" value={yearlyDiscountBps} onChange={(e) => setYearlyDiscountBps(e.target.value)} />}
            </FormField>
            <FormField label="年付加赠月数" id="sku-y-bonus">
              {(c) => <TextInput {...c} type="number" value={yearlyBonusMonths} onChange={(e) => setYearlyBonusMonths(e.target.value)} />}
            </FormField>
            <FormField label="月赠能量点" id="sku-monthly-pts">
              {(c) => <TextInput {...c} type="number" value={monthlyGrantPoints} onChange={(e) => setMonthlyGrantPoints(e.target.value)} />}
            </FormField>
            <FormField label="免费素材空间（GB）" id="sku-storage">
              {(c) => <TextInput {...c} type="number" value={freeStorageGb} onChange={(e) => setFreeStorageGb(e.target.value)} />}
            </FormField>
            <FormField label="云端并发上限（路）" id="sku-concurrency">
              {(c) => <TextInput {...c} type="number" value={cloudConcurrencyLimit} onChange={(e) => setCloudConcurrencyLimit(e.target.value)} />}
            </FormField>
            <FormField label="加油包折扣（bps，8500=85折）" id="sku-pack-bps">
              {(c) => <TextInput {...c} type="number" value={creditPackDiscountBps} onChange={(e) => setCreditPackDiscountBps(e.target.value)} />}
            </FormField>
            <FormField label="月赠结转比例（bps，5000=50%）" id="sku-carry-bps">
              {(c) => <TextInput {...c} type="number" value={carryoverRateBps} onChange={(e) => setCarryoverRateBps(e.target.value)} />}
            </FormField>
            <div className="flex items-center justify-between pt-5">
              <Text size="label" weight="medium">允许按次临时雇佣高阶员工</Text>
              <Switch
                checked={allowTempHire}
                onCheckedChange={(checked) => {
                  setAllowTempHire(checked);
                  if (!checked) setTempHireableAgents([]);
                }}
                aria-label="允许按次临时雇佣"
              />
            </div>
            <div className="sm:col-span-2 pt-2">
              <Divider />
            </div>
            <div className="sm:col-span-2">
              <PlanAgentsBindingSection
                open={props.open}
                allowTempHire={allowTempHire}
                enabledAgents={enabledAgents}
                tempHireableAgents={tempHireableAgents}
                onChange={({ enabledAgents: nextEnabled, tempHireableAgents: nextTemp }) => {
                  setEnabledAgents(nextEnabled);
                  setTempHireableAgents(nextTemp);
                }}
              />
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label="一次性发放能量点" id="sku-grant-pts">
              {(c) => <TextInput {...c} name="grantPoints" autoComplete="off" type="number" value={grantPoints} onChange={(e) => setGrantPoints(e.target.value)} />}
            </FormField>
            <FormField label="有效天数" id="sku-valid-days">
              {(c) => <TextInput {...c} name="validDays" autoComplete="off" type="number" value={validDays} onChange={(e) => setValidDays(e.target.value)} />}
            </FormField>
            {skuType === 'TRIAL_PACK' ? (
              <>
                <FormField label="资格规则：注册天数上限（天）" id="sku-reg-days">
                  {(c) => <TextInput {...c} name="maxDaysSinceReg" autoComplete="off" type="number" value={maxDaysSinceReg} onChange={(e) => setMaxDaysSinceReg(e.target.value)} placeholder="如 30" />}
                </FormField>
                <FormField label="资格规则：单企业限购次数" id="sku-max-buy">
                  {(c) => <TextInput {...c} name="maxPurchasesPerTenant" autoComplete="off" type="number" value={maxPurchasesPerTenant} onChange={(e) => setMaxPurchasesPerTenant(e.target.value)} placeholder="如 1" />}
                </FormField>
              </>
            ) : null}
          </div>
        )}

        <FormField label="变更备注" id="sku-note">
          {(c) => <TextInput {...c} value={changeNote} onChange={(e) => setChangeNote(e.target.value)} placeholder="记录本次改价或权益调整原因" />}
        </FormField>
      </div>
    </Modal>
  );
}
