import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { MerchantSubscriptionViewDto, OrderId, OrderSummaryDto } from '@lingshu/shared';
import { toast } from '@lingshu/ui';
import { OrderCashierModal } from '../../components/cashier/OrderCashierModal';
import { CreditPackDrawer } from './CreditPackDrawer';
import { CancelDowngradeDialog, DowngradeDialog } from './DowngradeDialog';
import { EnterpriseAdvisorModal } from './EnterpriseAdvisorModal';
import { PricingCatalogDrawer } from './PricingCatalogDrawer';
import { SubscriptionRenewalDrawer } from './SubscriptionRenewalDrawer';
import { SubscriptionUpgradeDrawer } from './SubscriptionUpgradeDrawer';

export type SubscriptionDrawerAction =
  | 'pricing'
  | 'upgrade'
  | 'renewal'
  | 'credit-pack'
  | 'downgrade'
  | 'cancel-downgrade'
  | 'advisor'
  | null;

export interface SubscriptionActionDrawersProps {
  readonly view: MerchantSubscriptionViewDto | null;
  readonly canManage: boolean;
  readonly action: SubscriptionDrawerAction;
  readonly onActionChange: (next: SubscriptionDrawerAction) => void;
  readonly onRefreshAll: () => void;
}

/**
 * 商家端订阅业务抽屉/弹窗与 992 通用收银台轻量编排容器（D-03 / P1-02 / P1-03）：
 * - 统一消费 URL ?action=pricing|renewal|upgrade|credit-pack 并 replaceState 清除；
 * - 支付成功时仅静默刷新全局订阅态与 991 双账本，不关闭收银台弹窗，确保成交回执态完整展示。
 */
export function SubscriptionActionDrawers(props: SubscriptionActionDrawersProps) {
  const { action, onActionChange, onRefreshAll } = props;
  const location = useLocation();
  const navigate = useNavigate();
  const [cashierOrderId, setCashierOrderId] = useState<OrderId | null>(null);
  const [cashierPaid, setCashierPaid] = useState(false);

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
    if (order.paymentStatus === 'PAID') {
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
        toast.info('订单已为您保留，可随时在「订单与账单」继续支付');
      }
      setCashierOrderId(null);
      setCashierPaid(false);
    }
  }

  return (
    <>
      <PricingCatalogDrawer
        open={action === 'pricing'}
        onOpenChange={(open) => {
          if (!open) onActionChange(null);
        }}
        view={props.view}
        onOrderCreated={handleOrderCreated}
        onOpenAdvisor={() => onActionChange('advisor')}
      />

      <SubscriptionUpgradeDrawer
        open={action === 'upgrade'}
        onOpenChange={(open) => {
          if (!open) onActionChange(null);
        }}
        view={props.view}
        onOrderCreated={handleOrderCreated}
      />

      <SubscriptionRenewalDrawer
        open={action === 'renewal'}
        onOpenChange={(open) => {
          if (!open) onActionChange(null);
        }}
        view={props.view}
        onOrderCreated={handleOrderCreated}
      />

      <CreditPackDrawer
        open={action === 'credit-pack'}
        onOpenChange={(open) => {
          if (!open) onActionChange(null);
        }}
        view={props.view}
        onOrderCreated={handleOrderCreated}
      />

      <DowngradeDialog
        open={action === 'downgrade'}
        onOpenChange={(open) => {
          if (!open) onActionChange(null);
        }}
        view={props.view}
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
