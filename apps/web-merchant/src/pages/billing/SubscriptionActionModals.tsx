import { hasActivationReceipt } from '@lingshu/shared/orders';
import {useEffect, useState} from 'react';
import {useLocation, useNavigate} from 'react-router';
import type { MerchantSubscriptionViewDto, OrderId, OrderSummaryDto } from '@lingshu/shared';
import {toast} from '@lingshu/ui';
import {OrderCashierModal} from '../../components/cashier/OrderCashierModal';
import {merchantSubscriptionApi} from '../../api/subscription-api';
import {canStartPlan, resolveEntry} from './subscription-routing';
import {CreditPackModal} from './CreditPackModal';
import {CancelDowngradeDialog, DowngradeDialog} from './DowngradeDialog';
import {EnterpriseAdvisorModal} from './EnterpriseAdvisorModal';
import {PricingCatalogModal} from './PricingCatalogModal';
import {SubscriptionPlanModal} from './SubscriptionPlanModal';

export type SubscriptionModalAction =
  | 'pricing'
  | 'upgrade'
  | 'renewal'
  | 'credit-pack'
  | 'downgrade'
  | 'cancel-downgrade'
  | 'advisor'
  | null;

export interface SubscriptionActionModalsProps {
  readonly view: MerchantSubscriptionViewDto | null;
  readonly canManage: boolean;
  readonly action: SubscriptionModalAction;
  readonly onActionChange: (next: SubscriptionModalAction) => void;
  readonly onRefreshAll: () => void;
}

/**
 * 商家端订阅业务弹窗/弹窗与 992 通用收银台轻量编排容器（D-03 / P1-02 / P1-03）：
 * - 统一消费 URL ?action=pricing|renewal|upgrade|credit-pack 并 replaceState 清除；
 * - 支付成功时仅静默刷新全局订阅态与 991 双账本，不关闭收银台弹窗，确保成交回执态完整展示。
 */
export function SubscriptionActionModals(props: SubscriptionActionModalsProps) {
  const { action: requested, onActionChange, onRefreshAll } = props;
  const location = useLocation();
  const navigate = useNavigate();
  const [cashierOrderId, setCashierOrderId] = useState<OrderId | null>(null);
  const [cashierPaid, setCashierPaid] = useState(false);

  const [current, setCurrent] = useState<MerchantSubscriptionViewDto | null>(null);
  const needsView = props.canManage && !!requested && requested !== 'advisor';

  // 深链可能早于会话加载，或来自另一标签页变更前的状态。一次操作链只核验一次。
  useEffect(() => {
    if (!needsView) {
      setCurrent(null);
      return;
    }
    let active = true;
    void merchantSubscriptionApi.getCurrent().then(view => {
      if (active) setCurrent(view);
    }).catch(() => {
      if (!active) return;
      toast.error('暂时无法获取订阅信息，请稍后重试');
      onActionChange(null);
    });
    return () => { active = false; };
  }, [needsView, onActionChange]);

  const action = requested === 'advisor' ? requested :
    current && needsView ? resolveEntry(current.subscription, requested) : null;

  // D-03：消费全站 TopBanner 跳转携带的 ?action= 参数并立即清除，防止刷新重复弹出
  useEffect(() => {
    if (!props.canManage) return;
    const sp = new URLSearchParams(location.search);
    const param = sp.get('action');
    if (
      param === 'pricing' ||
      param === 'renewal' ||
      param === 'upgrade' ||
      param === 'credit-pack'
    ) {
      onActionChange(param);
      sp.delete('action');
      const nextSearch = sp.toString();
      void navigate(`${location.pathname}${nextSearch ? `?${nextSearch}` : ''}`, { replace: true });
    }
  }, [location.pathname, location.search, navigate, onActionChange, props.canManage]);

  function handleOrderCreated(order: OrderSummaryDto) {
    onActionChange(null);
    if (hasActivationReceipt(order)) {
      // 0 元直通单即时完成开通：立即刷新全局订阅态，并打开收银台直接呈现成交仪式感回执态
      onRefreshAll();
      setCashierPaid(true);
      setCashierOrderId(order.id);
      return;
    }
    setCashierPaid(false);
    setCashierOrderId(order.id);
  }

  function handleCashierOpenChange(open: boolean) {
    if (!open) {
      if (!cashierPaid && cashierOrderId) {
        toast.info('可在「订单与账单」查看最新进度');
      }
      setCashierOrderId(null);
      setCashierPaid(false);
    }
  }

  if (!props.canManage) return null;
  return (
    <>
      {current && (action === 'pricing' || action === 'renewal' || action === 'upgrade') && (
        canStartPlan(current.subscription) ? (
          <PricingCatalogModal open view={current} onOrderCreated={handleOrderCreated}
            onOpenChange={open => { if (!open) onActionChange(null); }}
            onOpenAdvisor={() => onActionChange('advisor')} />
        ) : (
          <SubscriptionPlanModal sub={current.subscription} entry={action} close={() => onActionChange(null)}
            advisor={() => onActionChange('advisor')} cancelDowngrade={() => onActionChange('cancel-downgrade')}
            onOrderCreated={handleOrderCreated} />
        )
      )}

      {action === 'credit-pack' && <CreditPackModal
        open
        onOpenChange={(open) => {
          if (!open) onActionChange(null);
        }}
        view={current}
        onOrderCreated={handleOrderCreated}
      />}

      <DowngradeDialog
        open={action === 'downgrade'}
        onOpenChange={(open) => {
          if (!open) onActionChange(null);
        }}
        view={current}
        onSuccess={onRefreshAll}
      />

      <CancelDowngradeDialog
        open={action === 'cancel-downgrade'}
        onOpenChange={(open) => {
          if (!open) onActionChange(null);
        }}
        onSuccess={onRefreshAll}
      />

      <EnterpriseAdvisorModal
        open={action === 'advisor'}
        onOpenChange={(open) => {
          if (!open) onActionChange(null);
        }}
      />

      <OrderCashierModal
        open={Boolean(cashierOrderId)}
        orderId={cashierOrderId}
        onOpenChange={handleCashierOpenChange}
        onPaidSuccess={() => {
          // P1-02：仅静默刷新全局订阅态与 991 双账本，不关闭弹窗，保留成交仪式感回执态
          setCashierPaid(true);
          onRefreshAll();
        }}
        onContactAdvisor={() => {
          setCashierOrderId(null);
          onActionChange('advisor');
        }}
        secondaryDoneLabel="留在订阅中心"
      />
    </>
  );
}
