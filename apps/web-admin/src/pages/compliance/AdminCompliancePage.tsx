import { useState } from 'react';
import { PageContainer, UnderlineTabs } from '@lingshu/ui';
import { EvolutionCandidatesTab } from './EvolutionCandidatesTab';
import { PlatformDictionariesTab } from './PlatformDictionariesTab';
import { TenantWhitelistsTab } from './TenantWhitelistsTab';

type ComplianceTabKey = 'dictionaries' | 'whitelists' | 'evolution';

export function AdminCompliancePage() {
  const [activeTab, setActiveTab] = useState<ComplianceTabKey>('dictionaries');

  return (
    <PageContainer
      title="合规与风控"
      description="维护平台三层违禁词库、巡检租户资质白名单与审批改写进化候选"
    >
      <div className="space-y-5">
        <UnderlineTabs
          ariaLabel="平台合规与风控治理视图"
          value={activeTab}
          onChange={(next) => setActiveTab(next as ComplianceTabKey)}
          items={[
            { value: 'dictionaries', label: '平台词库与词条' },
            { value: 'whitelists', label: '租户白名单巡检' },
            { value: 'evolution', label: '改写进化审批' },
          ]}
        />

        {activeTab === 'dictionaries' ? <PlatformDictionariesTab /> : null}
        {activeTab === 'whitelists' ? <TenantWhitelistsTab /> : null}
        {activeTab === 'evolution' ? <EvolutionCandidatesTab /> : null}
      </div>
    </PageContainer>
  );
}
