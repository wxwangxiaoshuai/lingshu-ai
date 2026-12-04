import { useNavigate, useParams } from 'react-router';
import { isValidOrderId } from '@lingshu/shared/orders';
import { Button, Card, Heading, InlineCallout, PageContainer } from '@lingshu/ui';
import { ArrowLeft } from 'lucide-react';
import { OrderCashierContent } from '../../components/cashier/OrderCashierContent';

/** 独立可刷新收银台路由（/cashier/:orderId），居中单列白卡，复用 OrderCashierContent */
export function CashierPage() {
  const { orderId: rawOrderId } = useParams<{ orderId: string }>();
  const navigate = useNavigate();
  const validOrderId = isValidOrderId(rawOrderId) ? rawOrderId : null;

  return (
    <PageContainer title="订单收银台" description="核对订单明细并完成线上支付，支持页面刷新恢复状态。">
      <div className="mx-auto flex w-full max-w-[520px] flex-col gap-4">
        <div>
          <Button
            size="sm"
            variant="text"
            onClick={() => void navigate('/settings/orders')}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            返回订单与账单
          </Button>
        </div>
        <Card className="space-y-4">
          <Heading level={2} size="section">
            订单支付
          </Heading>
          {validOrderId ? (
            <OrderCashierContent
              orderId={validOrderId}
              onViewOrderList={() => void navigate('/settings/orders')}
            />
          ) : (
            <InlineCallout tone="error">
              订单编号无效，请返回订单与账单重新选择需要支付的订单。
            </InlineCallout>
          )}
        </Card>
      </div>
    </PageContainer>
  );
}
