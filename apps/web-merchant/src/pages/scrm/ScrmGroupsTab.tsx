import { useCallback, useEffect, useState } from 'react';
import {
  WECOM_GROUP_BROADCAST_STATUS_LABELS,
  WECOM_GROUP_HEALTH_STATUS_LABELS,
  type StoreId,
  type WecomGroupBroadcastStatus,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  EmptyState,
  SelectInput,
  StatusBadge,
  Surface,
  Switch,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import {
  ScrmGroupBroadcastModal,
  ScrmGroupReceiptModal,
  ScrmGroupWelcomeModal,
} from './ScrmGroupModals';
import {
  scrmGroupsApi,
  type ScrmGroupBroadcastDetailDto,
  type ScrmGroupBroadcastItemDto,
  type ScrmGroupItemDto,
  type ScrmGroupsOverviewDto,
  type ScrmGroupWelcomeTemplateDto,
} from './scrm-groups.api';

type GroupSubView = 'list' | 'welcome' | 'broadcasts';

export interface ScrmGroupsTabProps {
  readonly storeId?: string;
  readonly canManage: boolean;
  readonly broadcastNonce?: number;
}

/** Tab 3：纯净「客户群」运营台（群列表+健康筛选+自动巡检 / 入群欢迎语 / 合规群发记录） */
export function ScrmGroupsTab({ storeId, canManage, broadcastNonce = 0 }: ScrmGroupsTabProps) {
  const { stores } = useMerchantSession();
  const isSingleStore = stores.length <= 1;
  const [subView, setSubView] = useState<GroupSubView>('list');
  const [overview, setOverview] = useState<ScrmGroupsOverviewDto | null>(null);
  const [groups, setGroups] = useState<readonly ScrmGroupItemDto[]>([]);
  const [templates, setTemplates] = useState<readonly ScrmGroupWelcomeTemplateDto[]>([]);
  const [broadcasts, setBroadcasts] = useState<readonly ScrmGroupBroadcastItemDto[]>([]);
  const [healthFilter, setHealthFilter] = useState('ALL');
  const [query, setQuery] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [patrolBusy, setPatrolBusy] = useState(false);

  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [editingWelcome, setEditingWelcome] = useState<ScrmGroupWelcomeTemplateDto | null>(null);
  const [bcastOpen, setBcastOpen] = useState(false);
  const [rejectingBroadcast, setRejectingBroadcast] = useState<ScrmGroupBroadcastItemDto | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptDetail, setReceiptDetail] = useState<ScrmGroupBroadcastDetailDto | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);

  const storeNameMap = new Map(stores.map((s) => [s.id, s.name]));

  const loadAll = useCallback(async () => {
    try {
      const [ov, grp, tpl, bcast] = await Promise.all([
        scrmGroupsApi.getGroupsOverview(),
        scrmGroupsApi.listGroups({
          storeId,
          healthStatus: healthFilter === 'ALL' ? undefined : healthFilter,
          q: query.trim() || undefined,
        }),
        scrmGroupsApi.listWelcomeTemplates(),
        scrmGroupsApi.listBroadcasts(),
      ]);
      setOverview(ov);
      setGroups(grp.items);
      setTemplates(tpl.items);
      setBroadcasts(bcast.items);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载客户群数据失败');
    }
  }, [storeId, healthFilter, query]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (broadcastNonce > 0 && canManage) setBcastOpen(true);
  }, [broadcastNonce, canManage]);

  const handleSyncGroups = async () => {
    setSyncing(true);
    try {
      const res = await scrmGroupsApi.syncGroups();
      toast.success(`已完成客户群增量同步（共 ${res.syncedCount} 个群）`);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步客户群失败');
    } finally {
      setSyncing(false);
    }
  };

  const handleTogglePatrol = async (checked: boolean) => {
    setPatrolBusy(true);
    try {
      await scrmGroupsApi.toggleHealthPatrol(checked);
      toast.success(checked ? '已开启每日客户群健康自动巡检' : '已关闭每日客户群健康自动巡检');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新巡检开关失败');
    } finally {
      setPatrolBusy(false);
    }
  };

  const handleNotifyWelcome = async (id: string) => {
    try {
      await scrmGroupsApi.notifyWelcomeTemplate(id);
      toast.success('已通知群主在企微群中配置该入群欢迎语');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '通知群主失败');
    }
  };

  const handleBroadcastDecision = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    try {
      await scrmGroupsApi.approveBroadcast(id, {
        decision,
        idempotencyKey: `ui_gb_${decision.toLowerCase()}_${id}_${Date.now()}`,
      });
      toast.success(decision === 'APPROVED' ? '已批准并下发至群主企微确认发送' : '已取消该客户群群发草稿');
      setRejectingBroadcast(null);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
    }
  };

  const handleOpenReceipt = async (id: string) => {
    setReceiptOpen(true);
    setReceiptLoading(true);
    setReceiptDetail(null);
    try {
      setReceiptDetail(await scrmGroupsApi.getBroadcastDetail(id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载回执明细失败');
      setReceiptOpen(false);
    } finally {
      setReceiptLoading(false);
    }
  };

  const handleNudge = async (broadcastId: string) => {
    try {
      const res = await scrmGroupsApi.nudgeBroadcast(broadcastId);
      toast.success(`已提醒 ${res.nudgedCount} 位未确认群主`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '提醒群主失败');
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="客户群子视图">
          {([
            ['list', `客户群列表 (${overview?.totalGroups ?? groups.length})`],
            ['welcome', `入群欢迎语 (${templates.length})`],
            ['broadcasts', `群发记录 (${broadcasts.length})`],
          ] as const).map(([key, label]) => (
            <Button
              key={key}
              variant={subView === key ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={subView === key}
              onClick={() => setSubView(key)}
            >
              {label}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Text size="label" tone="muted" mono>
            覆盖客户 {overview?.totalExternalMembers ?? 0} 人
          </Text>
          {canManage && (
            <Switch
              name="autoGroupHealthPatrol"
              checked={Boolean(overview?.autoGroupHealthEnabled)}
              disabled={patrolBusy}
              onCheckedChange={(checked) => void handleTogglePatrol(checked)}
              label="每日健康巡检"
            />
          )}
          {canManage && subView === 'list' && (
            <Button variant="secondary" size="sm" loading={syncing} onClick={() => void handleSyncGroups()}>
              同步客户群
            </Button>
          )}
          {canManage && subView === 'welcome' && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setEditingWelcome(null);
                setWelcomeOpen(true);
              }}
            >
              新建入群欢迎语
            </Button>
          )}
          {canManage && subView === 'broadcasts' && (
            <Button variant="primary" size="sm" onClick={() => setBcastOpen(true)}>
              发起合规群发
            </Button>
          )}
        </div>
      </div>

      {subView === 'list' && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56">
              <TextInput
                type="search"
                name="groupSearch"
                autoComplete="off"
                aria-label="搜索客户群名称"
                placeholder="搜索客户群名称…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <SelectInput
              aria-label="按健康度筛选"
              value={healthFilter}
              onValueChange={setHealthFilter}
              options={[
                { value: 'ALL', label: '全部健康状态' },
                { value: 'HEALTHY', label: '健康活跃' },
                { value: 'NEAR_FULL', label: '接近满员' },
                { value: 'URGENT_ROTATE', label: '末槽待换码' },
                { value: 'DORMANT', label: '连续沉寂' },
              ]}
            />
          </div>
          {groups.length === 0 ? (
            <EmptyState
              title="暂无匹配的客户群"
              description="点击「同步客户群」拉取企微客户群，或调整搜索与健康度筛选。"
            />
          ) : (
            <div className="flex flex-col gap-2">
              {groups.map((g) => (
                <Surface key={g.id} tone="plain" border="hairline" radius="lg" padding="md">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <Text size="body" weight="semibold" truncate>{g.name}</Text>
                        <StatusBadge tone={g.healthStatus === 'HEALTHY' ? 'green' : 'orange'}>
                          {WECOM_GROUP_HEALTH_STATUS_LABELS[g.healthStatus]}
                        </StatusBadge>
                        <Text size="label" tone="muted" mono>{g.memberCount} 人</Text>
                      </div>
                      <Text size="label" tone="muted">
                        群主：{g.ownerName || '未命名群主'}
                        {!isSingleStore ? ` · 归属门店：${g.storeId ? (storeNameMap.get(g.storeId) ?? '指定门店') : '品牌通用'}` : ''}
                      </Text>
                    </div>
                    {canManage && !isSingleStore && (
                      <div className="w-44">
                        <SelectInput
                          aria-label={`修改 ${g.name} 归属门店`}
                          value={g.storeId ?? 'NONE'}
                          onValueChange={(val) => {
                            void scrmGroupsApi
                              .updateGroupStore(g.chatId, val === 'NONE' ? null : (val as StoreId))
                              .then(() => {
                                toast.success('已更新客户群归属门店');
                                void loadAll();
                              })
                              .catch((err) => toast.error(err instanceof Error ? err.message : '更新失败'));
                          }}
                          options={[
                            { value: 'NONE', label: '品牌通用' },
                            ...stores.map((s) => ({ value: s.id, label: s.name })),
                          ]}
                        />
                      </div>
                    )}
                  </div>
                </Surface>
              ))}
            </div>
          )}
        </>
      )}

      {subView === 'welcome' && (
        templates.length === 0 ? (
          <EmptyState
            title="暂无入群欢迎语素材"
            description="支持 AI 一键起草合规入群欢迎语，并同步至企业微信供群主一键启用。"
            action={
              canManage ? (
                <Button variant="primary" onClick={() => { setEditingWelcome(null); setWelcomeOpen(true); }}>
                  新建入群欢迎语
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="flex flex-col gap-2">
            {templates.map((tpl) => (
              <Surface key={tpl.id} tone="plain" border="hairline" radius="lg" padding="md">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <Text size="body" weight="semibold">{tpl.name}</Text>
                    <Text as="p" size="label" tone="muted" className="whitespace-pre-wrap">{tpl.contentText}</Text>
                  </div>
                  {canManage && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button variant="secondary" size="sm" onClick={() => { setEditingWelcome(tpl); setWelcomeOpen(true); }}>
                        编辑
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => void handleNotifyWelcome(tpl.id)}>
                        通知群主配置
                      </Button>
                    </div>
                  )}
                </div>
              </Surface>
            ))}
          </div>
        )
      )}

      {subView === 'broadcasts' && (
        broadcasts.length === 0 ? (
          <EmptyState
            title="暂无客户群群发记录"
            description="发起合规群发后将自动避开今日已触达客户群（每群每日限 1 次）。"
            action={canManage ? <Button variant="primary" onClick={() => setBcastOpen(true)}>发起合规群发</Button> : undefined}
          />
        ) : (
          <div className="flex flex-col gap-2">
            {broadcasts.map((b) => {
              const statusLabel =
                b.status in WECOM_GROUP_BROADCAST_STATUS_LABELS
                  ? WECOM_GROUP_BROADCAST_STATUS_LABELS[b.status as WecomGroupBroadcastStatus]
                  : b.status;
              const skippedDaily = Number(b.skippedSummaryJson?.DAILY_LIMIT ?? b.skippedSummaryJson?.dailyLimit ?? 0) || 0;
              return (
                <Surface key={b.id} tone="plain" border="hairline" radius="lg" padding="md">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <Text size="body" weight="semibold" truncate>{b.title}</Text>
                        <StatusBadge tone={b.status === 'COMPLETED' ? 'green' : 'blue'}>{statusLabel}</StatusBadge>
                      </div>
                      <Text size="label" tone="muted" mono>
                        覆盖 {b.totalGroupCount} 群 · 已触达 {b.deliveredGroupCount} · 失败 {b.failedGroupCount}
                        {skippedDaily > 0 ? ` · 已自动避开今日已触达 ${skippedDaily} 群` : ''}
                      </Text>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button variant="ghost" size="sm" onClick={() => void handleOpenReceipt(b.id)}>回执明细</Button>
                      {canManage && b.status === 'PENDING_APPROVAL' && (
                        <>
                          <Button variant="ghost" size="sm" onClick={() => setRejectingBroadcast(b)}>驳回</Button>
                          <Button variant="primary" size="sm" onClick={() => void handleBroadcastDecision(b.id, 'APPROVED')}>
                            批准并下发群主
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </Surface>
              );
            })}
          </div>
        )
      )}

      <ScrmGroupWelcomeModal
        open={welcomeOpen}
        editing={editingWelcome}
        storeId={storeId}
        onClose={() => setWelcomeOpen(false)}
        onSaved={() => void loadAll()}
      />
      <ScrmGroupBroadcastModal
        open={bcastOpen}
        groups={groups}
        storeId={storeId}
        onClose={() => setBcastOpen(false)}
        onCreated={() => {
          setSubView('broadcasts');
          void loadAll();
        }}
      />
      <ScrmGroupReceiptModal
        open={receiptOpen}
        loading={receiptLoading}
        detail={receiptDetail}
        canManage={canManage}
        onClose={() => setReceiptOpen(false)}
        onNudge={(id) => void handleNudge(id)}
      />
      <AlertDialog
        open={Boolean(rejectingBroadcast)}
        onOpenChange={(open) => !open && setRejectingBroadcast(null)}
        title={`驳回群发「${rejectingBroadcast?.title ?? ''}」？`}
        description="驳回后该群发草稿将取消，不会下发至群主企业微信。"
        confirmLabel="确认驳回"
        tone="danger"
        onConfirm={() => rejectingBroadcast && void handleBroadcastDecision(rejectingBroadcast.id, 'REJECTED')}
      />
    </div>
  );
}
