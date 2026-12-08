import { useState } from 'react';
import { UnderlineTabs } from '@lingshu/ui';
import { CompliancePlaygroundTab } from './CompliancePlaygroundTab';
import { ReachPolicyTab } from './ReachPolicyTab';
import { TenantEntriesTab } from './TenantEntriesTab';

type MerchantComplianceTabKey = 'entries' | 'policy' | 'playground';

/** 商家端 /settings/compliance 工作台（COPY-08） */
export function MerchantCompliancePage() {
  const [activeTab, setActiveTab] = useState<MerchantComplianceTabKey>('entries');

  return (
    <div className="space-y-5">
      <UnderlineTabs
        ariaLabel="商家端合规与词库视图"
        value={activeTab}
        onChange={(next) => setActiveTab(next as MerchantComplianceTabKey)}
        items={[
          { value: 'entries', label: '企业词库' },
          { value: 'policy', label: '触达与 AI 规范' },
          { value: 'playground', label: '检测与改写试跑' },
        ]}
      />

      {activeTab === 'entries' ? <TenantEntriesTab /> : null}
      {activeTab === 'policy' ? <ReachPolicyTab /> : null}
      {activeTab === 'playground' ? <CompliancePlaygroundTab /> : null}
    </div>
  );
}
