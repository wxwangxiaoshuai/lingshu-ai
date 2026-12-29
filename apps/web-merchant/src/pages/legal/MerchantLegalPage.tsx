import { useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { hasPermission, LEGAL_COPY } from '@lingshu/shared';
import { PageContainer, Text, UnderlineTabs } from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import { MerchantCompliancePage } from '../compliance/MerchantCompliancePage';
import { ContractsWorkbenchTab } from './ContractsWorkbenchTab';
import { MarketingAuditTab } from './MarketingAuditTab';

type LegalMainTab = 'contracts' | 'marketing' | 'rules';

/** 905 商家端一级菜单「法务合规」（/legal）3 Tab 专业工作台 */
export function MerchantLegalPage() {
  const session = useMerchantSession();
  const user = session.status === 'authenticated' ? session.user : null;
  const [searchParams, setSearchParams] = useSearchParams();

  const canContract = user ? hasPermission(user.role, 'legal.contract.review') : false;
  const canManageCompliance = user ? hasPermission(user.role, 'compliance.manage') : false;

  const tabs = useMemo(() => {
    const items: Array<{ value: LegalMainTab; label: string }> = [];
    if (canContract) {
      items.push({ value: 'contracts', label: '合同审查与比对' });
    }
    items.push({ value: 'marketing', label: '营销合规留痕' });
    items.push({ value: 'rules', label: '词库与红线' });
    return items;
  }, [canContract]);

  const rawTab = searchParams.get('tab') as LegalMainTab | null;
  const defaultTab: LegalMainTab = canContract ? 'contracts' : 'marketing';
  const activeTab: LegalMainTab =
    rawTab && tabs.some((t) => t.value === rawTab) ? rawTab : defaultTab;

  const handleTabChange = (next: string) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('tab', next);
    if (next !== 'contracts') {
      nextParams.delete('reviewId');
      nextParams.delete('subTab');
    }
    setSearchParams(nextParams, { replace: true });
  };

  return (
    <PageContainer
      title="法务合规"
      description="合同深度审查与终版防篡改、签约主体背调、营销图文合规体检与企业红线词库"
    >
      <div className="space-y-4">
        <UnderlineTabs
          ariaLabel="法务合规工作台切换"
          value={activeTab}
          onChange={handleTabChange}
          items={tabs}
        />

        {activeTab === 'contracts' && canContract && <ContractsWorkbenchTab />}
        {activeTab === 'marketing' && (
          <MarketingAuditTab canPushWords={canManageCompliance} />
        )}
        {activeTab === 'rules' && <MerchantCompliancePage />}

        <div className="pt-2">
          <Text size="label" tone="muted">
            {LEGAL_COPY.DISCLAIMER_INLINE}
          </Text>
        </div>
      </div>
    </PageContainer>
  );
}
