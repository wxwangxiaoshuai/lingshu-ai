import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { hasPermission, LEGAL_COPY } from '@lingshu/shared';
import { Button, InlineCallout, PageContainer, SegmentedControl, Text, UnderlineTabs } from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import { MerchantCompliancePage } from '../compliance/MerchantCompliancePage';
import { ContractLedgerTab } from './ContractLedgerTab';
import { ContractsWorkbenchTab } from './ContractsWorkbenchTab';
import { LegalPlaybookPanel } from './LegalPlaybookPanel';
import { MarketingAuditTab } from './MarketingAuditTab';

type LegalMainTab = 'contracts' | 'ledger' | 'marketing' | 'rules';

/** 905 + 903 商家端一级菜单「法务合规」（/legal）4 Tab 专业工作台 */
export function MerchantLegalPage() {
  const session = useMerchantSession();
  const user = session.status === 'authenticated' ? session.user : null;
  const [searchParams, setSearchParams] = useSearchParams();
  const [rulesSubTab, setRulesSubTab] = useState<'words' | 'playbook'>('words');

  const canContract = user ? hasPermission(user.role, 'legal.contract.review') : false;
  const canManageCompliance = user ? hasPermission(user.role, 'compliance.manage') : false;

  const tabs = useMemo(() => {
    const items: Array<{ value: LegalMainTab; label: string }> = [];
    if (canContract) {
      items.push({ value: 'contracts', label: '合同审查与比对' });
      items.push({ value: 'ledger', label: '合同台账与起草' });
    }
    items.push({ value: 'marketing', label: '营销合规留痕' });
    items.push({ value: 'rules', label: '词库与法务底线' });
    return items;
  }, [canContract]);

  const rawTab = searchParams.get('tab') as LegalMainTab | null;
  const deniedDirectTab = !canContract && (rawTab === 'contracts' || rawTab === 'ledger');
  const defaultTab: LegalMainTab = canContract ? 'contracts' : 'marketing';
  const activeTab: LegalMainTab =
    rawTab && tabs.some((t) => t.value === rawTab) ? rawTab : defaultTab;

  const handleTabChange = (next: string) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('tab', next);
    if (next !== 'contracts') {
      nextParams.delete('reviewId');
    }
    if (next !== 'ledger') {
      nextParams.delete('subTab');
      nextParams.delete('filter');
      nextParams.delete('ledgerId');
      nextParams.delete('disputeId');
      nextParams.delete('templateCode');
    }
    setSearchParams(nextParams, { replace: true });
  };

  return (
    <PageContainer
      title="法务合规"
      description="合同深度审查与防篡改、履约台账主动预警、15 套高频模板起草、营销留痕与企业法务底线"
    >
      <div className="space-y-4">
        <UnderlineTabs
          ariaLabel="法务合规工作台切换"
          value={activeTab}
          onChange={handleTabChange}
          items={tabs}
        />

        {deniedDirectTab && (
          <InlineCallout tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="label">{LEGAL_COPY.ROLE_DENIED}</Text>
              <Button variant="secondary" size="sm" onClick={() => handleTabChange('marketing')}>
                返回营销合规留痕
              </Button>
            </div>
          </InlineCallout>
        )}

        {activeTab === 'contracts' && canContract && <ContractsWorkbenchTab />}
        {activeTab === 'ledger' && canContract && <ContractLedgerTab />}
        {activeTab === 'marketing' && (
          <MarketingAuditTab canPushWords={canManageCompliance} />
        )}
        {activeTab === 'rules' && (
          <div className="space-y-4">
            {canContract && (
              <SegmentedControl
                aria-label="切换敏感词库或企业法务底线"
                value={rulesSubTab}
                onValueChange={(v) => setRulesSubTab(v as 'words' | 'playbook')}
                options={[
                  { value: 'words', label: '敏感词与规范' },
                  { value: 'playbook', label: '企业法务底线' },
                ]}
              />
            )}
            {rulesSubTab === 'playbook' && canContract ? (
              <LegalPlaybookPanel />
            ) : (
              <MerchantCompliancePage />
            )}
          </div>
        )}

        <div className="pt-2">
          <Text size="label" tone="muted">
            {LEGAL_COPY.DISCLAIMER_INLINE}
          </Text>
        </div>
      </div>
    </PageContainer>
  );
}
