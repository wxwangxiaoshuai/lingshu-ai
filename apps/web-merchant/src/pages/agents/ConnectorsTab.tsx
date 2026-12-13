import {
  CONNECTOR_OWNER_SCOPE_LABELS,
  CONNECTOR_STATUS_LABELS,
  type ConnectorDto,
} from '@lingshu/shared';
import {
  AppIcon,
  Button,
  Card,
  EmptyState,
  Heading,
  SegmentedControl,
  StatusBadge,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { Plug, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { merchantCapabilityApi } from '../../api/capability-api';
import { ConnectorDetailDrawer } from './ConnectorDetailDrawer';
import { CustomConnectorWizardModal } from './CustomConnectorWizardModal';
import { startOAuthPopupSession } from './oauth-popup';

interface ConnectorsTabProps {
  readonly connectors: readonly ConnectorDto[];
  readonly canManageTeam: boolean;
  readonly wizardTriggerCount: number;
  readonly initialOpenId?: string | null;
  readonly onRefresh: () => void;
}

type ConnectorFilter = 'all' | 'connected' | 'personal';

const SCOPE_ORDER: Record<ConnectorDto['ownerScope'], number> = {
  PLATFORM: 0,
  TENANT: 1,
  USER: 2,
};

function isConnectorConnected(c: ConnectorDto): boolean {
  return c.authScope === 'NONE' || c.credentialStatus === 'CONFIGURED';
}

/** 商家端「连接器」Tab（FR-03：固定排序官方内置 > 团队共享 > 仅我可用，每卡 4 要素） */
export function ConnectorsTab({
  connectors,
  canManageTeam,
  wizardTriggerCount,
  initialOpenId,
  onRefresh,
}: ConnectorsTabProps) {
  const [filter, setFilter] = useState<ConnectorFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [selectedConnector, setSelectedConnector] = useState<ConnectorDto | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [lastWizardTrigger, setLastWizardTrigger] = useState(wizardTriggerCount);

  if (wizardTriggerCount !== lastWizardTrigger) {
    setLastWizardTrigger(wizardTriggerCount);
    setWizardOpen(true);
  }

  useEffect(() => {
    if (!initialOpenId) return;
    const found = connectors.find((c) => c.id === initialOpenId);
    if (found) {
      setSelectedConnector(found);
      setDrawerOpen(true);
    }
  }, [initialOpenId, connectors]);

  const sortedFiltered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return [...connectors]
      .filter((c) => {
        if (filter === 'connected' && !isConnectorConnected(c)) return false;
        if (filter === 'personal' && c.ownerScope !== 'USER' && c.authScope !== 'USER_PERSONAL') {
          return false;
        }
        if (!kw) return true;
        return (
          c.name.toLowerCase().includes(kw) || (c.description ?? '').toLowerCase().includes(kw)
        );
      })
      .sort((a, b) => SCOPE_ORDER[a.ownerScope] - SCOPE_ORDER[b.ownerScope]);
  }, [connectors, filter, keyword]);

  const handleQuickConnect = async (c: ConnectorDto) => {
    if (c.status === 'SUSPENDED_BY_PLATFORM') {
      toast.info('该连接器正在平台维护中，暂不可新启用');
      return;
    }
    if (c.authType === 'OAUTH_2_1') {
      try {
        const session = await startOAuthPopupSession({
          authorize: () => merchantCapabilityApi.authorizeOAuth(c.id),
        });
        if (session.popupBlocked) {
          toast.info('授权弹窗被浏览器拦截，请允许弹窗后重试');
        }
        const res = await session.completion;
        if (res.status === 'AUTHORIZED') {
          toast.success(`已完成「${c.name}」授权`);
          onRefresh();
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '发起授权失败');
      }
      return;
    }
    setSelectedConnector(c);
    setDrawerOpen(true);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label="筛选连接器范围"
          value={filter}
          onValueChange={(v) => setFilter(v as ConnectorFilter)}
          options={[
            { value: 'all', label: '全部' },
            { value: 'connected', label: '已连接' },
            { value: 'personal', label: '仅我可用' },
          ]}
        />
        <div className="w-full sm:w-64">
          <TextInput
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索连接器名称或能力…"
            prefixIcon={<Search className="h-4 w-4" aria-hidden="true" />}
            aria-label="搜索连接器"
          />
        </div>
      </div>

      {sortedFiltered.length === 0 ? (
        <EmptyState
          icon={<Plug className="h-6 w-6" aria-hidden="true" />}
          title={filter === 'personal' ? '还没有个人私有连接器' : '暂无匹配的连接器'}
          description="你可以点击「接入自定义系统」，通过 cURL、OpenAPI 或 MCP 快速接入自有工具。"
          action={
            <Button type="button" variant="primary" onClick={() => setWizardOpen(true)}>
              接入自定义系统
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {sortedFiltered.map((c) => {
            const connected = isConnectorConnected(c);
            const suspended = c.status === 'SUSPENDED_BY_PLATFORM';
            const disabled = c.status === 'DISABLED';
            const isPersonalOAuth = c.authScope === 'USER_PERSONAL' && connected;

            return (
              <Card key={c.id} padding="sm" className="flex flex-col justify-between gap-3">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <AppIcon hue={c.ownerScope === 'PLATFORM' ? 'blue' : 'turquoise'} size="sm">
                        <Plug className="h-4 w-4" aria-hidden="true" />
                      </AppIcon>
                      <Heading level={3} size="section" className="min-w-0 truncate">
                        {c.name}
                      </Heading>
                    </div>
                    <Tag tone="gray">{CONNECTOR_OWNER_SCOPE_LABELS[c.ownerScope]}</Tag>
                  </div>

                  <Text as="p" size="label" tone="muted">
                    {c.description || '连接外部业务系统，让数字员工自动读取或处理数据。'}
                  </Text>

                  {isPersonalOAuth ? (
                    <Text as="p" size="label" tone="brand">
                      仅你本人可见
                    </Text>
                  ) : null}
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  {suspended ? (
                    <StatusBadge tone="orange">{CONNECTOR_STATUS_LABELS.SUSPENDED_BY_PLATFORM}</StatusBadge>
                  ) : disabled ? (
                    <StatusBadge tone="gray">{CONNECTOR_STATUS_LABELS.DISABLED}</StatusBadge>
                  ) : connected ? (
                    <StatusBadge tone="green">已连接</StatusBadge>
                  ) : (
                    <StatusBadge tone="gray">未连接</StatusBadge>
                  )}

                  {connected ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setSelectedConnector(c);
                        setDrawerOpen(true);
                      }}
                    >
                      管理
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={suspended}
                      onClick={() => void handleQuickConnect(c)}
                    >
                      一键连接
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <ConnectorDetailDrawer
        connector={selectedConnector}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        canManageTeam={canManageTeam}
        onUpdated={onRefresh}
      />

      <CustomConnectorWizardModal
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        canManageTeam={canManageTeam}
        onCreated={onRefresh}
      />
    </div>
  );
}
