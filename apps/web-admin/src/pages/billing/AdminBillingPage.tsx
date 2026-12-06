import { useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import { Button, Card, PageContainer, Tabs } from '@lingshu/ui';
import { useAdminSession } from '../../session/admin-session';
import { AdminCatalogSkuTab } from './AdminCatalogSkuTab';
import { AdminLifecycleJobsModal } from './AdminLifecycleJobsModal';
import { AdminPricingMeterTab } from './AdminPricingMeterTab';

/** 管理端 /billing「订阅与计费」双 Tab 工作台（FR-08~FR-11, FR-15, FR-C03） */
export function AdminBillingPage() {
  const { permissions } = useAdminSession();
  const canAdjustBilling = permissions.includes('admin.billing.adjust');

  const [activeTab, setActiveTab] = useState<'skus' | 'meters'>('skus');
  const [skuCreateTrigger, setSkuCreateTrigger] = useState(0);
  const [meterCreateTrigger, setMeterCreateTrigger] = useState(0);
  const [jobsModalOpen, setJobsModalOpen] = useState(false);

  return (
    <PageContainer
      title="订阅与计费"
      description="统一维护商品目录 SKU、双轨计量计价规则与毛利试算，以及受控周期守护任务。"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {canAdjustBilling ? (
            <Button type="button" variant="secondary" onClick={() => setJobsModalOpen(true)}>
              <RefreshCw className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              执行周期任务
            </Button>
          ) : null}
          <Button
            type="button"
            variant="primary"
            className="min-w-[136px]"
            onClick={() => {
              if (activeTab === 'skus') {
                setSkuCreateTrigger((n) => n + 1);
              } else {
                setMeterCreateTrigger((n) => n + 1);
              }
            }}
          >
            <Plus className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            {activeTab === 'skus' ? '新建商品' : '新建计价规则'}
          </Button>
        </div>
      }
    >
      <Card className="space-y-4">
        <Tabs
          ariaLabel="订阅与计费模块切换"
          value={activeTab}
          onChange={(v) => setActiveTab(v as 'skus' | 'meters')}
          items={[
            { value: 'skus', label: '商品目录 SKU' },
            { value: 'meters', label: '计量与计价规则' },
          ]}
        />

        {activeTab === 'skus' ? (
          <AdminCatalogSkuTab createTrigger={skuCreateTrigger} />
        ) : (
          <AdminPricingMeterTab createTrigger={meterCreateTrigger} />
        )}
      </Card>

      <AdminLifecycleJobsModal open={jobsModalOpen} onOpenChange={setJobsModalOpen} />
    </PageContainer>
  );
}
