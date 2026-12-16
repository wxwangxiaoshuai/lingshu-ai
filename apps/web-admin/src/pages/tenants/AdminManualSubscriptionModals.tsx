import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  BillingCycle,
  CatalogSkuEntity,
  CustomEntitlementsOverride,
} from '@lingshu/shared';
import { microsToYuanString, yuanStringToMicros } from '@lingshu/shared/money';
import { AI_AGENT_CATALOG } from '@lingshu/shared/subscription-views';
import {
  Button,
  Checkbox,
  Divider,
  FormField,
  InlineCallout,
  Modal,
  SelectInput,
  Surface,
  Switch,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import { adminCapabilityApi } from '../../api/capability-api';
import { ADMIN_CYCLE_LABELS } from '../billing/billing-labels';
import { buildCustomEntitlementsOverrideDiff } from './manual-activate-diff';

const CYCLE_OPTIONS = (['MONTHLY', 'QUARTERLY', 'YEARLY'] as const).map((c) => ({
  value: c,
  label: ADMIN_CYCLE_LABELS[c],
}));

const DEFAULT_AGENT_OPTIONS = Object.entries(AI_AGENT_CATALOG).map(([code, meta]) => ({
  agentCode: code,
  name: meta.name,
}));

function extractBaselineFromSku(sku: CatalogSkuEntity | null): CustomEntitlementsOverride {
  const p = sku?.payload ?? {};
  const agents = Array.isArray(p.enabledAgents)
    ? p.enabledAgents.filter((x): x is string => typeof x === 'string')
    : ['orchestrator'];
  return {
    monthlyGrantPoints: typeof p.monthlyGrantPoints === 'number' ? p.monthlyGrantPoints : 15000,
    freeStorageGb: typeof p.freeStorageGb === 'number' ? p.freeStorageGb : 20,
    cloudConcurrencyLimit: typeof p.cloudConcurrencyLimit === 'number' ? p.cloudConcurrencyLimit : 3,
    creditPackDiscountBps: typeof p.creditPackDiscountBps === 'number' ? p.creditPackDiscountBps : 10000,
    carryoverRateBps: typeof p.carryoverRateBps === 'number' ? p.carryoverRateBps : 5000,
    enabledAgents: agents,
    maxStores: typeof p.maxStores === 'number' ? p.maxStores : 50,
    maxDesktopNodes: typeof p.maxDesktopNodes === 'number' ? p.maxDesktopNodes : 20,
    maxSocialAccounts: typeof p.maxSocialAccounts === 'number' ? p.maxSocialAccounts : 100,
  };
}

export interface AdminManualActivateModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly onSucceeded: () => void;
}

/** 管理端线下开通 Modal（FR-13 / D-04：常规极简，选 PLAN_ENTERPRISE 自动展开定制覆写） */
export function AdminManualActivateModal(props: AdminManualActivateModalProps) {
  const [skus, setSkus] = useState<readonly CatalogSkuEntity[]>([]);
  const [agentOptions, setAgentOptions] = useState<readonly { readonly agentCode: string; readonly name: string }[]>(
    DEFAULT_AGENT_OPTIONS,
  );
  const [skuCode, setSkuCode] = useState('');
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('YEARLY');
  const [offlineRef, setOfflineRef] = useState('');
  const [reason, setReason] = useState('');
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [contractYuan, setContractYuan] = useState('');
  const [overrideForm, setOverrideForm] = useState<CustomEntitlementsOverride>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idemKeyRef = useRef(`manual_act_${Date.now()}`);

  useEffect(() => {
    if (!props.open) return;
    idemKeyRef.current = `manual_act_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setError(null);
    setOfflineRef('');
    setReason('');
    setBillingCycle('YEARLY');
    let cancelled = false;
    void adminBillingApi
      .listSkus({ page: 1, pageSize: 50, skuType: 'PLAN', status: 'ACTIVE' })
      .then((res) => {
        if (cancelled) return;
        setSkus(res.items);
        if (res.items[0]) setSkuCode(res.items[0].skuCode);
      });
    void adminCapabilityApi
      .listPresets({ page: 1, pageSize: 100 })
      .then((res) => {
        if (cancelled || res.items.length === 0) return;
        setAgentOptions(res.items.map((item) => ({ agentCode: item.agentCode, name: item.name })));
      })
      .catch(() => {
        if (!cancelled) setAgentOptions(DEFAULT_AGENT_OPTIONS);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open]);

  const selectedSku = useMemo(() => skus.find((s) => s.skuCode === skuCode) ?? null, [skus, skuCode]);
  const baseline = useMemo(() => extractBaselineFromSku(selectedSku), [selectedSku]);

  useEffect(() => {
    if (!selectedSku) return;
    setOverrideForm(baseline);
    setContractYuan('');
    setOverrideOpen(selectedSku.planCode === 'ENTERPRISE');
  }, [selectedSku, baseline]);

  async function handleConfirm() {
    if (!selectedSku || submitting) return;
    setError(null);
    if (reason.trim().length < 2) {
      setError('请填写开通原因（至少 2 个字符）');
      return;
    }

    let customContractAmountMicros: number | undefined;
    if (overrideOpen && contractYuan.trim()) {
      try {
        customContractAmountMicros = yuanStringToMicros(contractYuan.trim());
      } catch {
        setError('合同实收金额格式不正确');
        return;
      }
    }

    const customEntitlementsOverride = overrideOpen
      ? buildCustomEntitlementsOverrideDiff(baseline, overrideForm)
      : undefined;

    setSubmitting(true);
    try {
      await adminBillingApi.manualActivateSubscription(props.tenantId, {
        skuCode: selectedSku.skuCode,
        billingCycle,
        customContractAmountMicros,
        customEntitlementsOverride,
        offlinePaymentRef: offlineRef.trim() || undefined,
        reason: reason.trim(),
        idempotencyKey: idemKeyRef.current,
      });
      toast.success(`已为「${props.tenantName}」线下开通 ${selectedSku.displayName}`);
      props.onOpenChange(false);
      props.onSucceeded();
    } catch (err) {
      setError(err instanceof Error ? err.message : '线下开通失败，请重试');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={`线下开通套餐 · ${props.tenantName}`}
      description="支持常规套餐极简开通与大客户按合同实收价/定制权益覆写（不污染全局目录）"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} disabled={!selectedSku} onClick={() => void handleConfirm()}>
            确认线下开通
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="选择在售正式套餐" id="ma-sku">
            {(c) => (
              <SelectInput
                {...c}
                value={skuCode}
                onValueChange={setSkuCode}
                options={skus.map((s) => ({
                  value: s.skuCode,
                  label: `${s.displayName}（${s.skuCode}）`,
                }))}
              />
            )}
          </FormField>
          <FormField label="计费周期" id="ma-cycle">
            {(c) => (
              <SelectInput
                {...c}
                value={billingCycle}
                onValueChange={(v) => setBillingCycle(v as BillingCycle)}
                options={CYCLE_OPTIONS}
              />
            )}
          </FormField>
        </div>

        <FormField label="对公转账凭据号（选填）" id="ma-ref">
          {(c) => <TextInput {...c} name="offlinePaymentRef" autoComplete="off" value={offlineRef} onChange={(e) => setOfflineRef(e.target.value)} placeholder="如 BANK-2026-001…" />}
        </FormField>

        <FormField label="开通原因 / 合同说明" id="ma-reason">
          {(c) => <Textarea {...c} name="activateReason" autoComplete="off" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="请填写线下签约单号或商务审批说明…" />}
        </FormField>

        <Divider />

        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <Text size="label" weight="semibold">自定义合同价与权益覆写</Text>
            <Text as="div" size="label" tone="subtle">
              仅提交相对基线有修改的字段，未改动项随全局目录自动演进
            </Text>
          </div>
          <Switch checked={overrideOpen} onCheckedChange={setOverrideOpen} aria-label="自定义合同价与权益覆写" />
        </div>

        {overrideOpen ? (
          <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-3">
            <FormField
              label={`合同实收总额（元，内部月指导价参考：¥${selectedSku ? microsToYuanString(selectedSku.basePriceMicros) : '—'}）`}
              id="ma-contract-yuan"
            >
              {(c) => <TextInput {...c} value={contractYuan} onChange={(e) => setContractYuan(e.target.value)} placeholder="留空按目录周期价计算" />}
            </FormField>

            <div className="grid grid-cols-2 gap-3">
              <FormField label="月赠能量点" id="ma-pts">
                {(c) => (
                  <TextInput
                    {...c}
                    type="number"
                    value={String(overrideForm.monthlyGrantPoints ?? '')}
                    onChange={(e) => setOverrideForm((prev) => ({ ...prev, monthlyGrantPoints: Number(e.target.value) || 0 }))}
                  />
                )}
              </FormField>
              <FormField label="免费素材空间（GB）" id="ma-storage">
                {(c) => (
                  <TextInput
                    {...c}
                    type="number"
                    value={String(overrideForm.freeStorageGb ?? '')}
                    onChange={(e) => setOverrideForm((prev) => ({ ...prev, freeStorageGb: Number(e.target.value) || 1 }))}
                  />
                )}
              </FormField>
              <FormField label="云端并发上限（路）" id="ma-conc">
                {(c) => (
                  <TextInput
                    {...c}
                    type="number"
                    value={String(overrideForm.cloudConcurrencyLimit ?? '')}
                    onChange={(e) => setOverrideForm((prev) => ({ ...prev, cloudConcurrencyLimit: Number(e.target.value) || 1 }))}
                  />
                )}
              </FormField>
              <FormField label="加油包折扣（bps，8000=8折）" id="ma-pack-bps">
                {(c) => (
                  <TextInput
                    {...c}
                    type="number"
                    value={String(overrideForm.creditPackDiscountBps ?? '')}
                    onChange={(e) => setOverrideForm((prev) => ({ ...prev, creditPackDiscountBps: Number(e.target.value) || 10000 }))}
                  />
                )}
              </FormField>
              <FormField label="月赠结转率（bps，5000=50%）" id="ma-carry-bps">
                {(c) => (
                  <TextInput
                    {...c}
                    name="carryoverRateBps"
                    autoComplete="off"
                    type="number"
                    value={String(overrideForm.carryoverRateBps ?? '')}
                    onChange={(e) => setOverrideForm((prev) => ({ ...prev, carryoverRateBps: Number(e.target.value) || 0 }))}
                  />
                )}
              </FormField>
              <FormField label="防滥用软上限：门店数" id="ma-max-stores">
                {(c) => (
                  <TextInput
                    {...c}
                    name="maxStores"
                    autoComplete="off"
                    type="number"
                    value={String(overrideForm.maxStores ?? '')}
                    onChange={(e) => setOverrideForm((prev) => ({ ...prev, maxStores: Number(e.target.value) || 1 }))}
                  />
                )}
              </FormField>
              <FormField label="防滥用软上限：桌面节点数" id="ma-max-desk">
                {(c) => (
                  <TextInput
                    {...c}
                    name="maxDesktopNodes"
                    autoComplete="off"
                    type="number"
                    value={String(overrideForm.maxDesktopNodes ?? '')}
                    onChange={(e) => setOverrideForm((prev) => ({ ...prev, maxDesktopNodes: Number(e.target.value) || 1 }))}
                  />
                )}
              </FormField>
              <FormField label="防滥用软上限：社媒账号数" id="ma-max-social">
                {(c) => (
                  <TextInput
                    {...c}
                    name="maxSocialAccounts"
                    autoComplete="off"
                    type="number"
                    value={String(overrideForm.maxSocialAccounts ?? '')}
                    onChange={(e) => setOverrideForm((prev) => ({ ...prev, maxSocialAccounts: Number(e.target.value) || 1 }))}
                  />
                )}
              </FormField>
            </div>

            <div className="space-y-2">
              <Text size="label" weight="medium">在编 AI 员工覆写</Text>
              <div className="grid grid-cols-2 gap-2">
                {agentOptions.map(({ agentCode: code, name }) => {
                  const checked = (overrideForm.enabledAgents ?? []).includes(code);
                  return (
                    <Checkbox
                      key={code}
                      checked={checked}
                      label={name}
                      onCheckedChange={(next) => {
                        setOverrideForm((prev) => {
                          const cur = new Set(prev.enabledAgents ?? []);
                          if (next) cur.add(code);
                          else cur.delete(code);
                          return { ...prev, enabledAgents: Array.from(cur) };
                        });
                      }}
                    />
                  );
                })}
              </div>
            </div>
          </Surface>
        ) : null}
      </div>
    </Modal>
  );
}

export interface AdminManualExtendModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly onSucceeded: () => void;
}

/** 管理端人工延期 Modal（FR-13） */
export function AdminManualExtendModal(props: AdminManualExtendModalProps) {
  const [days, setDays] = useState('30');
  const [offlineRef, setOfflineRef] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idemKeyRef = useRef(`manual_ext_${Date.now()}`);

  useEffect(() => {
    if (!props.open) return;
    idemKeyRef.current = `manual_ext_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setDays('30');
    setOfflineRef('');
    setReason('');
    setError(null);
  }, [props.open]);

  async function handleConfirm() {
    if (submitting) return;
    setError(null);
    const extendDays = Number.parseInt(days, 10);
    if (Number.isNaN(extendDays) || extendDays < 1 || extendDays > 365) {
      setError('延期天数必须为 1–365 之间的整数');
      return;
    }
    if (reason.trim().length < 2) {
      setError('请填写延期原因（至少 2 个字符）');
      return;
    }
    setSubmitting(true);
    try {
      await adminBillingApi.manualExtendSubscription(props.tenantId, {
        extendDays,
        offlinePaymentRef: offlineRef.trim() || undefined,
        reason: reason.trim(),
        idempotencyKey: idemKeyRef.current,
      });
      toast.success(`已为「${props.tenantName}」延期 ${extendDays} 天`);
      props.onOpenChange(false);
      props.onSucceeded();
    } catch (err) {
      setError(err instanceof Error ? err.message : '人工延期失败，请重试');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={`人工延期 · ${props.tenantName}`}
      description="从当前有效期（若已过期则从此刻起）顺延指定天数；宽限或只读冻结态将自动恢复生效"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleConfirm()}>
            确认延期
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}
        <FormField label="延期天数（1–365）" id="me-days">
          {(c) => <TextInput {...c} type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} />}
        </FormField>
        <FormField label="商务凭据号（选填）" id="me-ref">
          {(c) => <TextInput {...c} value={offlineRef} onChange={(e) => setOfflineRef(e.target.value)} />}
        </FormField>
        <FormField label="延期原因" id="me-reason">
          {(c) => <Textarea {...c} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="请填写商务赠期或故障补偿说明" />}
        </FormField>
      </div>
    </Modal>
  );
}
