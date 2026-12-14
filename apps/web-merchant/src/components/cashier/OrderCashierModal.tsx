import type { OrderId, OrderSummaryDto } from '@lingshu/shared';
import { Modal } from '@lingshu/ui';
import { OrderCashierContent } from './OrderCashierContent';

export interface OrderCashierModalProps {
  readonly open: boolean;
  readonly orderId: OrderId | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPaidSuccess?: (order: OrderSummaryDto) => void;
  readonly onOrderClosed?: (order: OrderSummaryDto) => void;
  readonly onContactAdvisor?: () => void;
  readonly secondaryDoneLabel?: string;
}

/** 通用收银台弹窗形态（供订单列表、详情抽屉及未来 AI 对话流/选购页原位拉起） */
export function OrderCashierModal({
  open,
  orderId,
  onOpenChange,
  onPaidSuccess,
  onOrderClosed,
  onContactAdvisor,
  secondaryDoneLabel,
}: OrderCashierModalProps) {
  return (
    <Modal
      open={open && Boolean(orderId)}
      onOpenChange={onOpenChange}
      appearance="checkout"
      title="订单支付"
    >
      {orderId ? (
        <OrderCashierContent
          orderId={orderId}
          onPaidSuccess={onPaidSuccess}
          onOrderClosed={onOrderClosed}
          onViewOrderList={() => onOpenChange(false)}
          onContactAdvisor={onContactAdvisor}
          secondaryDoneLabel={secondaryDoneLabel}
        />
      ) : null}
    </Modal>
  );
}
