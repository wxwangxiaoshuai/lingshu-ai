import {
  CONNECTOR_OWNER_SCOPE_LABELS,
  CONNECTOR_STATUS_LABELS,
  type ConnectorDto,
  type ConnectorTemplateCatalogItemDto,
  type ConnectorTemplateCatalogResponseDto,
  type ConnectorTemplateTier,
} from '@lingshu/shared';
import {
  AssetIcon,
  Button,
  Divider,
  EmptyState,
  Heading,
  LibraryBoard,
  LibraryEntry,
  SegmentedControl,
  Surface,
  Tag,
  Text,
  TextInput,
  toast,
  type LibraryLayout,
  type LibraryStampHue,
} from '@lingshu/ui';
import { Plug } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { merchantCapabilityApi } from '../../api/capability-api';
import { ConnectorDetailModal } from './ConnectorDetailModal';
import { ConnectorTemplateConfigModal } from './ConnectorTemplateConfigModal';
import { ConnectorUpgradeGuideModal } from './ConnectorUpgradeGuideModal';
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
  readonly templateCatalog?: ConnectorTemplateCatalogResponseDto | null;
  readonly canManageTeam: boolean;
  readonly canViewBilling?: boolean;
  readonly wizardTriggerCount: number;
  readonly initialOpenId?: string | null;
  readonly layout: LibraryLayout;
  readonly onLayoutChange: (layout: LibraryLayout) => void;
  readonly onRefresh: () => void;
}

type ConnectorFilter = 'all' | 'connected' | 'personal';
type TemplateTierFilter = 'all' | ConnectorTemplateTier;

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
  return { label: '待配置', tone: 'neutral' };
}

/** 商家端「连接器」双区视图（上半区：已接入的外部工具；下半区：行业智能置顶的官方连接器模板库） */
export function ConnectorsTab({
  connectors,
  templateCatalog = null,
  canManageTeam,
  canViewBilling = false,
  wizardTriggerCount,
  initialOpenId,
  layout,
  onLayoutChange,
  onRefresh,
}: ConnectorsTabProps) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<ConnectorFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [tierFilter, setTierFilter] = useState<TemplateTierFilter>('all');
  const [templateKeyword, setTemplateKeyword] = useState('');
  const [selectedConnector, setSelectedConnector] = useState<ConnectorDto | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [lastWizardTrigger, setLastWizardTrigger] = useState(wizardTriggerCount);
  const [activeTemplate, setActiveTemplate] = useState<ConnectorTemplateCatalogItemDto | null>(null);
  const [upgradeTemplate, setUpgradeTemplate] = useState<ConnectorTemplateCatalogItemDto | null>(null);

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
        return (
          c.name.toLowerCase().includes(kw) ||
          (c.templateName ?? '').toLowerCase().includes(kw) ||
          (c.description ?? '').toLowerCase().includes(kw)
        );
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

  const templates = templateCatalog?.items ?? [];
  const filteredTemplates = useMemo(() => {
    const kw = templateKeyword.trim().toLowerCase();
    return templates.filter((tpl) => {
      if (tierFilter !== 'all' && tpl.tier !== tierFilter) return false;
      if (!kw) return true;
      return (
        tpl.name.toLowerCase().includes(kw) ||
        tpl.description.toLowerCase().includes(kw) ||
        tpl.tierLabel.toLowerCase().includes(kw)
      );
    });
  }, [templates, tierFilter, templateKeyword]);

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
    <div className="space-y-6">
      <section className="space-y-3">
        {connectors.length === 0 ? (
          <div className="space-y-2">
            <Heading level={3} size="section">已接入的外部工具</Heading>
            <Surface tone="subtle" radius="md" padding="sm">
              <Text size="body" tone="muted">
                还没有接入外部工具，可从下方官方模板快速开始。
              </Text>
            </Surface>
          </div>
        ) : (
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
            searchPlaceholder="搜索已接入工具名称或来源模板…"
            searchLabel="搜索已接入的外部工具"
            sectionTitle="已接入的外部工具"
            emptyTitle={filter === 'personal' && !keyword.trim() ? '还没有个人私有连接器' : '没有匹配的已接入工具'}
            emptyDescription="可调整筛选条件，或从下方官方模板库快速新增。"
            emptyAction={
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setFilter('all');
                  setKeyword('');
                }}
              >
                清空筛选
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
              const originText = c.templateName
                ? `${CONNECTOR_OWNER_SCOPE_LABELS[c.ownerScope]} · ${c.templateName}`
                : CONNECTOR_OWNER_SCOPE_LABELS[c.ownerScope];
              const memoNote = isPersonal(c)
                ? ready
                  ? '仅我可用'
                  : undefined
                : typeof c.equippedAgentCount === 'number' && c.equippedAgentCount > 0
                  ? `已装备给 ${c.equippedAgentCount} 位员工`
                  : undefined;

              return (
                <LibraryEntry
                  key={c.id}
                  variant="connector"
                  hue={connectorHue(c)}
                  icon={<AssetIcon value={c.icon} fallback="plug" />}
                  title={c.name}
                  origin={originText}
                  description={c.description || '连接外部业务系统，让数字员工自动读取或处理数据。'}
                  memo={state.label}
                  memoTone={state.tone}
                  memoNote={memoNote}
                  actions={actions}
                />
              );
            })}
          </LibraryBoard>
        )}
      </section>

      {templates.length > 0 ? (
        <>
          <Divider />
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Heading level={3} size="section">官方连接器模板库</Heading>
                  {templateCatalog?.tenantIndustryLabel ? (
                    <Tag tone="blue">已按「{templateCatalog.tenantIndustryLabel}」智能置顶</Tag>
                  ) : null}
                </div>
                <Text as="p" size="label" tone="muted">
                  一键复用官方模板，无需手写代码或协议，同一模板可按不同用途创建多个独立实例
                </Text>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <SegmentedControl<TemplateTierFilter>
                aria-label="按分类筛选官方连接器模板"
                variant="catalog"
                wrap
                value={tierFilter}
                onValueChange={setTierFilter}
                options={[
                  { value: 'all', label: `全部 (${templates.length})` },
                  { value: 'L1', label: `通用协同 (${templates.filter((t) => t.tier === 'L1').length})` },
                  { value: 'L2', label: `行业专享 (${templates.filter((t) => t.tier === 'L2').length})` },
                  { value: 'L3', label: `系统桥接范本 (${templates.filter((t) => t.tier === 'L3').length})` },
                ]}
              />
              <div className="w-full sm:w-64">
                <TextInput
                  name="templateSearch"
                  autoComplete="off"
                  value={templateKeyword}
                  onChange={(e) => setTemplateKeyword(e.target.value)}
                  placeholder="搜索官方模板名称或用途…"
                  aria-label="搜索官方连接器模板"
                />
              </div>
            </div>

            {filteredTemplates.length === 0 ? (
              <EmptyState
                icon={<Plug className="h-6 w-6" aria-hidden="true" />}
                title="没有找到匹配的官方模板"
                description="可清空筛选条件查看全部模板，或点击右上角「接入自定义系统」。"
                action={
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setTierFilter('all');
                      setTemplateKeyword('');
                    }}
                  >
                    清空筛选
                  </Button>
                }
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {filteredTemplates.map((tpl) => (
                  <Surface
                    key={tpl.templateCode}
                    tone="plain"
                    border="hairline"
                    radius="lg"
                    padding="md"
                    className="flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <AssetIcon value={tpl.icon} fallback="plug" />
                          <div className="min-w-0">
                            <Text as="div" size="body" weight="medium" truncate>{tpl.name}</Text>
                            <Text size="label" tone="muted">{tpl.tierLabel}</Text>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                          {tpl.isIndustryRecommended ? <Tag tone="blue">本行业推荐</Tag> : null}
                          {tpl.tier === 'L3' ? <Tag tone="gray">全能增长小队及以上</Tag> : null}
                        </div>
                      </div>
                      <Text as="p" size="label" tone="muted">{tpl.description}</Text>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <Text size="label" tone="muted">
                        {tpl.installedCount > 0 ? `已创建 ${tpl.installedCount} 个实例` : '支持多实例复用'}
                      </Text>
                      {tpl.requiresUpgrade ? (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => setUpgradeTemplate(tpl)}
                        >
                          查看升级
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          onClick={() => setActiveTemplate(tpl)}
                        >
                          使用模板
                        </Button>
                      )}
                    </div>
                  </Surface>
                ))}
              </div>
            )}
          </section>
        </>
      ) : null}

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

      <ConnectorTemplateConfigModal
        open={Boolean(activeTemplate)}
        onOpenChange={(open) => {
          if (!open) setActiveTemplate(null);
        }}
        template={activeTemplate}
        canManageTeam={canManageTeam}
        onCreated={() => onRefresh()}
      />

      <ConnectorUpgradeGuideModal
        open={Boolean(upgradeTemplate)}
        onOpenChange={(open) => {
          if (!open) setUpgradeTemplate(null);
        }}
        template={upgradeTemplate}
        canViewBilling={canViewBilling}
        onGoBilling={() => void navigate('/settings/billing')}
      />
    </div>
  );
}
