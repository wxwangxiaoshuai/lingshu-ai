import { useState } from 'react';
import { PageContainer, Tabs } from '@lingshu/ui';
import { AdminCatalogSkuTab } from './AdminCatalogSkuTab';
import { AdminPricingMeterTab } from './AdminPricingMeterTab';
import { AdminBillingGuardiansTab } from './AdminBillingGuardiansTab';

type BillingTab = 'skus' | 'meters' | 'guardians';

/** 管理端 /billing：对齐原型 admin-ops 三 Tab（商品目录 / 计价规则 / 周期守护） */
export function AdminBillingPage() {
  const [activeTab, setActiveTab] = useState<BillingTab>('skus');
  const [skuCreateTrigger, setSkuCreateTrigger] = useState(0);
  const [meterCreateTrigger, setMeterCreateTrigger] = useState(0);

  return (
    <PageContainer
      title="订阅与计费"
      description="维护商品与计价版本，发布前核对商家价格和平台成本。"
      width="workspace"
    >
      <div className="admin-ops">
        <Tabs
          ariaLabel="订阅与计费模块切换"
          value={activeTab}
          onChange={(v) => setActiveTab(v as BillingTab)}
          items={[
            { value: 'skus', label: '商品目录' },
            { value: 'meters', label: '计量与计价规则' },
            { value: 'guardians', label: '周期守护任务' },
          ]}
        />

        {activeTab === 'skus' ? (
          <AdminCatalogSkuTab
            createTrigger={skuCreateTrigger}
            onRequestCreate={() => setSkuCreateTrigger((n) => n + 1)}
          />
        ) : null}
        {activeTab === 'meters' ? (
          <AdminPricingMeterTab
            createTrigger={meterCreateTrigger}
            onRequestCreate={() => setMeterCreateTrigger((n) => n + 1)}
          />
        ) : null}
        {activeTab === 'guardians' ? <AdminBillingGuardiansTab /> : null}
      </div>
    </PageContainer>
  );
}
