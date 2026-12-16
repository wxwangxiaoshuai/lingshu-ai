import {
  CONNECTOR_OWNER_SCOPE_LABELS,
  CONNECTOR_STATUS_LABELS,
  type ConnectorDto,
} from '@lingshu/shared';
import {
  Button,
  LibraryBoard,
  type LibraryLayout,
  AssetIcon,
  LibraryEntry,
  toast,
  type LibraryStampHue,
} from '@lingshu/ui';
import { useEffect, useMemo, useState } from 'react';
import { merchantCapabilityApi } from '../../api/capability-api';
import { ConnectorDetailModal } from './ConnectorDetailModal';
import {
  canUserConnectConnector,
  canUserEditConnectorDefinition,
  canUserManageConnectorCard,
  isConnectorCredentialConfigured,
  isConnectorReady,
} from './connector-permissions';
import { CustomConnectorWizardModal } from './CustomConnectorWizardModal';
import { startOAuthPopupSession } from './oauth-popup';

interface ConnectorsTabProps {
  readonly connectors: readonly ConnectorDto[];
  readonly canManageTeam: boolean;
  readonly wizardTriggerCount: number;
  readonly initialOpenId?: string | null;
  readonly layout: LibraryLayout;
  readonly onLayoutChange: (layout: LibraryLayout) => void;
  readonly onRefresh: () => void;
}

type ConnectorFilter = 'all' | 'connected' | 'personal';

const SCOPE_ORDER: Record<ConnectorDto['ownerScope'], number> = {
  PLATFORM: 0,
  TENANT: 1,
  USER: 2,
};

function connectorHue(c: ConnectorDto): LibraryStampHue {
  if (c.status === 'SUSPENDED_BY_PLATFORM') return 'orange';
  if (c.ownerScope === 'USER' || c.authScope === 'USER_PERSONAL') return 'wathet';
  if (c.ownerScope === 'TENANT') return 'turquoise';
  return 'blue';
}

function connectorState(
  c: ConnectorDto,
  canManageTeam: boolean,
): { label: string; tone: 'neutral' | 'good' | 'bad' } {
  if (c.status === 'SUSPENDED_BY_PLATFORM') {
    return { label: CONNECTOR_STATUS_LABELS.SUSPENDED_BY_PLATFORM, tone: 'bad' };
  }
  if (c.status === 'DISABLED') return { label: CONNECTOR_STATUS_LABELS.DISABLED, tone: 'bad' };
  if (!c.installedEnabled) return { label: '已停用', tone: 'neutral' };
  if (isConnectorCredentialConfigured(c)) return { label: '已连接', tone: 'good' };
  if (c.authScope === 'PLATFORM_SHARED') return { label: '平台配置中', tone: 'neutral' };
  if (c.authScope === 'TENANT_SHARED' && !canManageTeam) {
    return { label: '待管理员连接', tone: 'neutral' };
  }
  return { label: '未连接', tone: 'neutral' };
}

/** 商家端「连接器」Tab（FR-03：固定排序官方内置 > 团队共享 > 仅我可用，每卡 4 要素） */
export function ConnectorsTab({
  connectors,
  canManageTeam,
  wizardTriggerCount,
  initialOpenId,
  layout,
  onLayoutChange,
  onRefresh,
}: ConnectorsTabProps) {
  const [filter, setFilter] = useState<ConnectorFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [selectedConnector, setSelectedConnector] = useState<ConnectorDto | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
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
      setDetailOpen(true);
    }
  }, [initialOpenId, connectors]);

  const searched = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return [...connectors]
      .filter((c) => {
        if (!kw) return true;
        return c.name.toLowerCase().includes(kw) || (c.description ?? '').toLowerCase().includes(kw);
      })
      .sort((a, b) => SCOPE_ORDER[a.ownerScope] - SCOPE_ORDER[b.ownerScope]);
  }, [connectors, keyword]);

  const sortedFiltered = useMemo(
    () =>
      searched.filter((c) => {
        if (filter === 'connected') return isConnectorReady(c);
        if (filter === 'personal') return c.ownerScope === 'USER' || c.authScope === 'USER_PERSONAL';
        return true;
      }),
    [searched, filter],
  );

  const isPersonal = (c: ConnectorDto) => c.ownerScope === 'USER' || c.authScope === 'USER_PERSONAL';

  const handleQuickConnect = async (c: ConnectorDto) => {
    if (!canUserConnectConnector(c, canManageTeam)) {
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
    setDetailOpen(true);
  };

  return (
    <>
      <LibraryBoard
        layout={layout}
        onLayoutChange={onLayoutChange}
        filterLabel="筛选连接器范围"
        filter={filter}
        onFilter={setFilter}
        filters={[
          { value: 'all', label: '全部', count: searched.length },
          { value: 'connected', label: '已连接', count: searched.filter(isConnectorReady).length },
          { value: 'personal', label: '仅我可用', count: searched.filter(isPersonal).length },
        ]}
        keyword={keyword}
        onKeyword={setKeyword}
        searchPlaceholder="搜索连接器名称或能力…"
        searchLabel="搜索连接器"
        sectionTitle="连接器"
        emptyTitle={filter === 'personal' && !keyword.trim() ? '还没有个人私有连接器' : '没有匹配的连接器'}
        emptyDescription="你可以点击「接入自定义系统」，通过 cURL、OpenAPI 或 MCP 快速接入自有工具。"
        emptyAction={
          <Button type="button" variant="primary" onClick={() => setWizardOpen(true)}>
            接入自定义系统
          </Button>
        }
      >
        {sortedFiltered.map((c) => {
          const configured = isConnectorCredentialConfigured(c);
          const ready = isConnectorReady(c);
          const canConnect = canUserConnectConnector(c, canManageTeam);
          const canManageDef = canUserEditConnectorDefinition(c, canManageTeam);
          const canManageCard = canUserManageConnectorCard(c, canManageTeam);
          const state = connectorState(c, canManageTeam);
          const openDetail = () => {
            setSelectedConnector(c);
            setDetailOpen(true);
          };
          const actions =
            c.status === 'SUSPENDED_BY_PLATFORM'
              ? []
              : c.status === 'DISABLED'
                ? canManageDef
                  ? [{ key: 'manage', label: '管理', kind: 'manage' as const, onClick: openDetail }]
                  : []
                : !c.installedEnabled
                  ? canManageCard
                    ? [{ key: 'manage', label: '管理', kind: 'manage' as const, onClick: openDetail }]
                    : []
                  : configured
                    ? [
                        {
                          key: 'manage',
                          label: canManageCard ? '管理' : '查看',
                          kind: 'manage' as const,
                          onClick: openDetail,
                        },
                      ]
                    : canConnect
                      ? [
                          {
                            key: 'connect',
                            label: '一键连接',
                            kind: 'use' as const,
                            onClick: () => void handleQuickConnect(c),
                          },
                        ]
                      : canManageDef
                        ? [{ key: 'manage', label: '管理', kind: 'manage' as const, onClick: openDetail }]
                        : [];
          return (
            <LibraryEntry
              key={c.id}
              variant="connector"
              hue={connectorHue(c)}
              icon={<AssetIcon value={c.icon} fallback="plug" />}
              title={c.name}
              origin={CONNECTOR_OWNER_SCOPE_LABELS[c.ownerScope]}
              description={c.description || '连接外部业务系统，让数字员工自动读取或处理数据。'}
              memo={state.label}
              memoTone={state.tone}
              memoNote={isPersonal(c) && ready ? '仅你本人可见' : undefined}
              actions={actions}
            />
          );
        })}
      </LibraryBoard>

      <ConnectorDetailModal
        connector={selectedConnector}
        open={detailOpen}
        onOpenChange={setDetailOpen}
        canManageTeam={canManageTeam}
        onUpdated={onRefresh}
      />

      <CustomConnectorWizardModal
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        canManageTeam={canManageTeam}
        onCreated={onRefresh}
      />
    </>
  );
}
