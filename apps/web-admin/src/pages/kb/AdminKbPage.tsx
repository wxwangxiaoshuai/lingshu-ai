import { useState } from 'react';
import { PageContainer, UnderlineTabs } from '@lingshu/ui';
import { useAdminSession } from '../../session/admin-session';
import { AdminPlatformKbTab } from './components/AdminPlatformKbTab';
import { AdminTenantOpsTab } from './components/AdminTenantOpsTab';

type AdminKbTab = 'platform' | 'tenants';

/** 管理端 /kb 知识库运营台（平台官方行业库维护 + 跨租户脱敏运维监控与 Re-index） */
export function AdminKbPage() {
  const { permissions } = useAdminSession();
  const canManage = permissions.includes('admin.kb.manage');
  const [activeTab, setActiveTab] = useState<AdminKbTab>('platform');

  return (
    <PageContainer
      width="workspace"
      title="知识库"
      description="维护平台官方行业知识库，观测跨租户解析状态与向量索引重建。"
    >
      <div className="space-y-5">
        <UnderlineTabs<AdminKbTab>
          ariaLabel="知识库运营功能导航"
          value={activeTab}
          onChange={setActiveTab}
          items={[
            { value: 'platform', label: '平台官方行业库' },
            { value: 'tenants', label: '跨租户运维与重建' },
          ]}
        />

        {activeTab === 'platform' ? (
          <AdminPlatformKbTab canManage={canManage} />
        ) : (
          <AdminTenantOpsTab canManage={canManage} />
        )}
      </div>
    </PageContainer>
  );
}
