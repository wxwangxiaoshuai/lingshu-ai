import {useEffect, useState} from 'react';
import {ArrowRight} from 'lucide-react';
import type {BillingCycle, MerchantSubscriptionViewDto, OrderSummaryDto, PlanCode, PublicCatalogSkuDto} from '@lingshu/shared';
import {microsToYuanString} from '@lingshu/shared/money';
import {AgentMechaAvatar, BillingOfferCard, BillingOffersGrid, BillingShopBuyBar, BillingShopTitle,
  Button, Modal, SegmentedControl, Skeleton, Text} from '@lingshu/ui';
import {merchantSubscriptionApi} from '../../api/subscription-api';
import {PLAN_DISPLAY_NAMES, SUBSCRIPTION_STATUS_META} from '../../layout/subscription-banner';
import {formatDateOnly} from './credit-labels';
import {usePlanQuote} from './use-plan-quote';
import { YearlyRefundNotice } from './YearlyRefundNotice';

interface Props {
  sub: MerchantSubscriptionViewDto['subscription'];
  entry: 'pricing' | 'renewal' | 'upgrade';
  close: () => void;
  advisor: () => void;
  cancelDowngrade: () => void;
  onOrderCreated: (order: OrderSummaryDto) => void;
}

const months = {MONTHLY: 1, QUARTERLY: 3, YEARLY: 12};
const options = [
  {value: 'MONTHLY', label: '月付'},
  {value: 'QUARTERLY', label: '季付 · 9折'},
  {value: 'YEARLY', label: '年付 · 8折赠1月积分'},
] as const;

function usePlans() {
  const [plans, setPlans] = useState<PublicCatalogSkuDto[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void merchantSubscriptionApi.listCatalogSkus('PLAN').then(list => {
      if (!active) return;
      const available = list.filter(s => s.skuType === 'PLAN' && s.planCode && s.planCode !== 'TRIAL');
      setPlans(available.sort((a, b) => a.sortOrder - b.sortOrder));
      setFailed(!available.length);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [attempt]);
  return {plans, failed, reload: () => { setFailed(false); setAttempt(n => n + 1); }};
}

function PlanCard({sku, current, selected, select, busy}: {
  sku: PublicCatalogSkuDto; current: boolean; selected: boolean; select: () => void; busy: boolean;
}) {
  const sales = sku.purchaseChannel === 'CONTACT_SALES' || sku.planCode === 'ENTERPRISE';
  const pro = sku.planCode === 'PRO';
  const p = sku.payload;
  const bps = p.creditPackDiscountBps ?? 10000;
  const perks = sales ? ['专属配额定制', '多店协同部署', '阶梯折扣配置', '对公签约', '专属顾问服务'] : [
    pro ? '高阶员工在编' : '3 位核心员工',
    '每月 ' + (p.monthlyGrantPoints ?? 0).toLocaleString() + ' 点',
    p.freeStorageGb + ' GB 素材空间',
    p.cloudConcurrencyLimit + ' 路云端并发',
    bps < 10000 ? '加油包 ' + bps / 1000 + ' 折' : '加油包标准价',
  ];
  return (
    <BillingOfferCard name={sku.displayName} disabled={busy} selected={selected}
      description={sales ? '多店与专属部署' : pro ? '多渠道协同经营' : '日常内容与获客'}
      tint={sales ? 'gold' : pro ? 'teal' : 'blue'}
      bust={<AgentMechaAvatar roleCode={sales ? 'legal' : pro ? 'orchestrator' : 'acquisition'} size="lg" decorative />}
      priceLabel={sales || sku.basePriceMicros == null ? '定制报价'
        : <>¥{microsToYuanString(sku.basePriceMicros)}<small> / 月</small></>}
      perks={perks} onSelect={select}
      chooseLabel={sales ? '联系顾问' : current ? '当前套餐' : selected ? '已选择' : '选择该方案'} />
  );
}

function initialTarget({entry, sub}: Props) {
  if (entry === 'pricing') return null;
  if (sub.status === 'PENDING_DOWNGRADE') return sub.pendingPlanCode ?? sub.planCode;
  return entry === 'upgrade' ? 'PRO' : sub.pendingPlanCode ?? sub.planCode;
}

function useSelection(props: Props) {
  const {sub, entry} = props;
  const [target, setTarget] = useState<PlanCode | null>(() => initialTarget(props));
  const extend = entry === 'upgrade' && sub.planCode === 'PRO' && sub.status === 'ACTIVE';
  const [cycle, setCycle] = useState<BillingCycle>(extend
    ? sub.billingCycle === 'MONTHLY' ? 'QUARTERLY' : 'YEARLY'
    : sub.pendingBillingCycle ?? sub.billingCycle);
  const active = sub.status === 'ACTIVE' || sub.status === 'PENDING_DOWNGRADE';
  const upgrade = active && target === 'PRO' && (sub.planCode === 'LITE' || extend);
  const cycles = options.filter(o => !upgrade || (extend
    ? months[o.value] > months[sub.billingCycle] : months[o.value] >= months[sub.billingCycle]));
  function select(sku: PublicCatalogSkuDto) {
    if (sku.purchaseChannel === 'CONTACT_SALES' || sku.planCode === 'ENTERPRISE') return props.advisor();
    if (sub.status === 'PENDING_DOWNGRADE' && sku.planCode !== sub.pendingPlanCode) return props.cancelDowngrade();
    if (sku.planCode === 'PRO' && active) {
      if (extend && months[cycle] <= months[sub.billingCycle]) {
        setCycle(sub.billingCycle === 'MONTHLY' ? 'QUARTERLY' : 'YEARLY');
      } else if (months[cycle] < months[sub.billingCycle]) setCycle(sub.billingCycle);
    }
    setTarget(sku.planCode);
  }
  return {target, cycle, cycles, upgrade, select, setCycle};
}

export function SubscriptionPlanModal(props: Props) {
  const {sub, close} = props;
  const {plans, failed, reload} = usePlans();
  const {target, cycle, cycles, upgrade, select, setCycle} = useSelection(props);
  const sku = plans.find(item => item.planCode === target && item.purchaseChannel === 'SELF_SERVE');
  const {quote, busy, error, confirm, retry} = usePlanQuote(sku, cycle, upgrade, props.onOrderCreated);
  const title = !target ? '选择适合门店的 AI 团队' : upgrade ? '升级你的 AI 增长小队'
    : sub.status === 'FROZEN_READONLY' ? '续费并恢复服务' : '续费 AI 增长小队';
  const current = '当前套餐 · ' + PLAN_DISPLAY_NAMES[sub.planCode] + ' · ' + SUBSCRIPTION_STATUS_META[sub.status].label
    + (sub.currentPeriodEnd ? ' · 本期至 ' + formatDateOnly(sub.currentPeriodEnd) : '');
  return (
    <Modal open onOpenChange={open => { if (!open && !busy) close(); }} appearance="shop" title={title}
      description={current} footer={
        <BillingShopBuyBar title={sku ? sku.displayName + ' · ' + months[cycle] + '个月' : '请选择方案'}
          detail={quote?.detail ?? (sku && !error ? '正在核算报价…' : '门店与团队成员不额外计费')}
          amountLabel={upgrade ? '应付补差' : '应付总额'} amount={quote?.total ?? '—'}
          action={<Button type="button" variant="primary" size="lg" loading={busy} disabled={!quote || busy}
            onClick={() => void confirm()}>确认并去支付<ArrowRight className="h-4 w-4" aria-hidden="true" /></Button>} />
      }>
      <div className="space-y-5">
        <BillingShopTitle title={title} description={current} cycleControl={
          <SegmentedControl aria-label="计费周期" value={cycle} options={cycles}
            onValueChange={value => { if (!busy) setCycle(value as BillingCycle); }} />
        } />
        <BillingOffersGrid cols={3} className="billing-plan-grid">
          {plans.map(item => <PlanCard key={item.skuCode} sku={item} current={item.planCode === sub.planCode}
            selected={item === sku} select={() => select(item)} busy={busy} />)}
          {!plans.length && !failed && [1, 2, 3].map(n => <Skeleton key={n} className="h-96 w-full" />)}
        </BillingOffersGrid>
        {cycle === 'YEARLY' ? <YearlyRefundNotice /> : null}
        <div className="flex min-h-8 items-center gap-2" aria-live="polite">
          <Text size="label" tone="muted">{failed ? '暂时无法加载套餐' : error ?? quote?.note ??
            (sku ? '正在确认服务期…' : '选择套餐查看应付金额')}</Text>
          {(failed || (error && !quote)) && <Button type="button" size="sm" variant="secondary" onClick={failed ? reload : retry}>重试</Button>}
        </div>
      </div>
    </Modal>
  );
}
