import { useEffect, useState } from 'react';
import {
  WECOM_GROUP_BROADCAST_STATUS_LABELS,
  WECOM_GROUP_HEALTH_STATUS_LABELS,
  type ScrmSidebarAnalyticsDto,
  type StoreId,
  type WecomGroupBroadcastStatus,
} from '@lingshu/shared';
import {
  Button,
  Checkbox,
  EmptyState,
  FormField,
  Heading,
  Modal,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import {
  scrmGroupsApi,
  type ScrmGroupBroadcastDetailDto,
  type ScrmGroupBroadcastItemDto,
  type ScrmGroupItemDto,
  type ScrmGroupsOverviewDto,
  type ScrmGroupWelcomeTemplateDto,
} from './scrm-groups.api';

const TARGET_RECEIPT_LABELS: Readonly<Record<string, string>> = {
  QUEUED: '待群主发送',
  DELIVERED: '已送达',
  REJECTED_DAILY_LIMIT: '今日已达每日 1 次上限',
  FAILED: '发送失败',
  SKIPPED: '已自动跳过',
};

export interface ScrmGroupsTabProps {
  readonly storeId?: string;
  readonly canManage: boolean;
  readonly onOpenSidebarPreview: () => void;
}

/** 商家端 /scrm「客户群与侧边栏」Tab：群列表与健康度 + 入群欢迎语 + 多选合规群发与回执明细 + 侧边栏助攻统计 */
export function ScrmGroupsTab({ storeId, canManage, onOpenSidebarPreview }: ScrmGroupsTabProps) {
  const { stores } = useMerchantSession();
  const [overview, setOverview] = useState<ScrmGroupsOverviewDto | null>(null);
  const [groups, setGroups] = useState<readonly ScrmGroupItemDto[]>([]);
  const [templates, setTemplates] = useState<readonly ScrmGroupWelcomeTemplateDto[]>([]);
  const [broadcasts, setBroadcasts] = useState<readonly ScrmGroupBroadcastItemDto[]>([]);
  const [analytics, setAnalytics] = useState<ScrmSidebarAnalyticsDto | null>(null);
  const [syncing, setSyncing] = useState(false);

  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [welcomeName, setWelcomeName] = useState('');
  const [welcomeText, setWelcomeText] = useState('');
  const [welcomeSaving, setWelcomeSaving] = useState(false);

  const [bcastOpen, setBcastOpen] = useState(false);
  const [bcastTitle, setBcastTitle] = useState('');
  const [bcastText, setBcastText] = useState('');
  const [selectedChatIds, setSelectedChatIds] = useState<string[]>([]);
  const [bcastSaving, setBcastSaving] = useState(false);

  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptDetail, setReceiptDetail] = useState<ScrmGroupBroadcastDetailDto | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);

  const storeNameMap = new Map(stores.map((s) => [s.id, s.name]));

  const loadAll = async () => {
    try {
      const [ov, grp, tpl, bcast, ana] = await Promise.all([
        scrmGroupsApi.getGroupsOverview(),
        scrmGroupsApi.listGroups({ storeId }),
        scrmGroupsApi.listWelcomeTemplates(),
        scrmGroupsApi.listBroadcasts(),
        scrmGroupsApi.getSidebarAnalytics(30).catch(() => null),
      ]);
      setOverview(ov);
      setGroups(grp.items);
      setTemplates(tpl.items);
      setBroadcasts(bcast.items);
      setAnalytics(ana);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载客户群数据失败');
    }
  };

  useEffect(() => {
    void loadAll();
  }, [storeId]);

  const openBroadcastModal = () => {
    setSelectedChatIds(groups.slice(0, 20).map((g) => g.chatId));
    setBcastOpen(true);
  };

  const toggleChatSelection = (chatId: string, checked: boolean) => {
    setSelectedChatIds((prev) =>
      checked ? [...new Set([...prev, chatId])] : prev.filter((id) => id !== chatId),
    );
  };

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

  const handleSaveWelcome = async () => {
    if (!welcomeName.trim() || !welcomeText.trim()) {
      toast.error('请填写入群欢迎语名称与正文');
      return;
    }
    setWelcomeSaving(true);
    try {
      await scrmGroupsApi.upsertWelcomeTemplate({
        storeId: (storeId as StoreId | undefined) ?? null,
        name: welcomeName.trim(),
        contentText: welcomeText.trim(),
      });
      toast.success('入群欢迎语素材已保存并同步至企微');
      setWelcomeOpen(false);
      setWelcomeName('');
      setWelcomeText('');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存入群欢迎语失败');
    } finally {
      setWelcomeSaving(false);
    }
  };

  const handleCreateBroadcast = async () => {
    if (!bcastTitle.trim() || !bcastText.trim() || selectedChatIds.length === 0) {
      toast.error('请填写群发标题、正文并至少勾选 1 个目标客户群');
      return;
    }
    setBcastSaving(true);
    try {
      await scrmGroupsApi.draftBroadcast({
        storeId: (storeId as StoreId | undefined) ?? null,
        title: bcastTitle.trim(),
        chatIds: selectedChatIds,
        contentText: bcastText.trim(),
        useAiDraft: false,
        idempotencyKey: `ui_gb_${Date.now()}`,
      });
      toast.success('客户群群发草稿已创建，请核对后批准下发');
      setBcastOpen(false);
      setBcastTitle('');
      setBcastText('');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '创建客户群群发草稿失败');
    } finally {
      setBcastSaving(false);
    }
  };

  const handleApproveBroadcast = async (id: string) => {
    try {
      await scrmGroupsApi.approveBroadcast(id, {
        decision: 'APPROVED',
        idempotencyKey: `ui_gb_ok_${id}_${Date.now()}`,
      });
      toast.success('已批准并下发至群主企微确认发送');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '下发失败');
    }
  };

  const handleOpenReceipt = async (id: string) => {
    setReceiptOpen(true);
    setReceiptLoading(true);
    setReceiptDetail(null);
    try {
      const detail = await scrmGroupsApi.getBroadcastDetail(id);
      setReceiptDetail(detail);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载回执明细失败');
      setReceiptOpen(false);
    } finally {
      setReceiptLoading(false);
    }
  };

  const handleNudge = async (broadcastId: string, dispatchId?: string) => {
    try {
      const res = await scrmGroupsApi.nudgeBroadcast(broadcastId, dispatchId);
      toast.success(`已提醒 ${res.nudgedCount} 位未确认群主`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '提醒群主失败');
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
        <Surface tone="plain" border="hairline" radius="lg" padding="md">
          <Text size="label" tone="muted">活跃客户群</Text>
          <Heading level={3} size="section" className="mt-1">
            <Text mono>{overview?.totalGroups ?? 0}</Text>
          </Heading>
        </Surface>
        <Surface tone="plain" border="hairline" radius="lg" padding="md">
          <Text size="label" tone="muted">总覆盖外部客户</Text>
          <Heading level={3} size="section" className="mt-1">
            <Text mono>{overview?.totalExternalMembers ?? 0}</Text>
          </Heading>
        </Surface>
        <Surface tone="plain" border="hairline" radius="lg" padding="md">
          <Text size="label" tone="muted">近 30 天侧边栏 AI 助攻</Text>
          <Heading level={3} size="section" className="mt-1">
            <Text mono>{analytics?.totalAssistCount ?? 0}</Text>
          </Heading>
        </Surface>
        <Surface tone="plain" border="hairline" radius="lg" padding="md">
          <Text size="label" tone="muted">侧边栏一键推进商机</Text>
          <Heading level={3} size="section" className="mt-1">
            <Text mono>{analytics?.crmProgressCount ?? 0}</Text>
          </Heading>
        </Surface>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level={3} size="section">客户群列表</Heading>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={onOpenSidebarPreview}>
            340px 侧边栏预览
          </Button>
          {canManage && (
            <>
              <Button variant="secondary" size="sm" loading={syncing} onClick={() => void handleSyncGroups()}>
                同步客户群
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setWelcomeOpen(true)}>
                新建入群欢迎语
              </Button>
              <Button variant="primary" size="sm" onClick={openBroadcastModal}>
                发起合规群发
              </Button>
            </>
          )}
        </div>
      </div>

      {groups.length === 0 ? (
        <EmptyState
          title="暂未同步到企业客户群"
          description="点击「同步客户群」拉取企微客户群，即可配置入群欢迎语、高意向洞察与合规群发。"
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
                    群主：{g.ownerName || '未命名群主'} · 归属门店：
                    {g.storeId ? (storeNameMap.get(g.storeId) ?? '指定门店') : '未分配'}
                  </Text>
                </div>
                {canManage && stores.length > 0 && (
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

      {templates.length > 0 && (
        <div className="flex flex-col gap-2">
          <Heading level={3} size="section">入群欢迎语素材库</Heading>
          {templates.map((tpl) => (
            <Surface key={tpl.id} tone="plain" border="hairline" radius="lg" padding="md">
              <div className="flex flex-col gap-1">
                <Text size="body" weight="semibold">{tpl.name}</Text>
                <Text as="p" size="label" tone="muted" className="whitespace-pre-wrap">
                  {tpl.contentText}
                </Text>
              </div>
            </Surface>
          ))}
        </div>
      )}

      {broadcasts.length > 0 && (
        <div className="flex flex-col gap-2">
          <Heading level={3} size="section">客户群精准群发记录</Heading>
          {broadcasts.map((b) => {
            const statusLabel =
              b.status in WECOM_GROUP_BROADCAST_STATUS_LABELS
                ? WECOM_GROUP_BROADCAST_STATUS_LABELS[b.status as WecomGroupBroadcastStatus]
                : b.status;
            const skippedDaily =
              Number(b.skippedSummaryJson?.DAILY_LIMIT ?? b.skippedSummaryJson?.dailyLimit ?? 0) || 0;
            return (
              <Surface key={b.id} tone="plain" border="hairline" radius="lg" padding="md">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <Text size="body" weight="semibold" truncate>{b.title}</Text>
                      <StatusBadge tone={b.status === 'COMPLETED' ? 'green' : 'blue'}>
                        {statusLabel}
                      </StatusBadge>
                    </div>
                    <Text size="label" tone="muted" mono>
                      覆盖 {b.totalGroupCount} 群 · 已触达 {b.deliveredGroupCount} · 失败 {b.failedGroupCount}
                      {skippedDaily > 0 ? ` · 已自动避开今日已触达 ${skippedDaily} 群` : ''}
                    </Text>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button variant="ghost" size="sm" onClick={() => void handleOpenReceipt(b.id)}>
                      回执明细
                    </Button>
                    {canManage && b.status === 'PENDING_APPROVAL' && (
                      <Button variant="primary" size="sm" onClick={() => void handleApproveBroadcast(b.id)}>
                        批准并下发群主
                      </Button>
                    )}
                  </div>
                </div>
              </Surface>
            );
          })}
        </div>
      )}

      <Modal
        open={welcomeOpen}
        onOpenChange={setWelcomeOpen}
        title="新建入群欢迎语素材"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setWelcomeOpen(false)}>取消</Button>
            <Button variant="primary" loading={welcomeSaving} onClick={() => void handleSaveWelcome()}>
              保存并同步企微
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3">
          <FormField label="欢迎语名称">
            {(field) => (
              <TextInput
                {...field}
                name="welcomeName"
                autoComplete="off"
                value={welcomeName}
                onChange={(e) => setWelcomeName(e.target.value)}
                placeholder="例如：周末体验福利群欢迎语…"
              />
            )}
          </FormField>
          <FormField label="欢迎语正文">
            {(field) => (
              <Textarea
                {...field}
                name="welcomeContentText"
                value={welcomeText}
                onChange={(e) => setWelcomeText(e.target.value)}
                rows={4}
                placeholder="输入合规的入群欢迎语正文，支持客户昵称占位符…"
              />
            )}
          </FormField>
        </div>
      </Modal>

      <Modal
        open={bcastOpen}
        onOpenChange={setBcastOpen}
        title="发起客户群合规群发"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setBcastOpen(false)}>取消</Button>
            <Button variant="primary" loading={bcastSaving} onClick={() => void handleCreateBroadcast()}>
              生成群发草稿
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3">
          <FormField label="群发标题">
            {(field) => (
              <TextInput
                {...field}
                name="broadcastTitle"
                autoComplete="off"
                value={bcastTitle}
                onChange={(e) => setBcastTitle(e.target.value)}
                placeholder="例如：本周末老客专属福利通知…"
              />
            )}
          </FormField>
          <FormField label={`选择目标客户群（已选 ${selectedChatIds.length}/${groups.length} 个）`}>
            {() => (
              <Surface tone="plain" border="hairline" radius="md" padding="sm">
                <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto overscroll-contain">
                  {groups.map((g) => (
                    <Checkbox
                      key={g.chatId}
                      name={`targetChat_${g.chatId}`}
                      checked={selectedChatIds.includes(g.chatId)}
                      onCheckedChange={(checked) => toggleChatSelection(g.chatId, checked)}
                      label={`${g.name}（${g.memberCount} 人）`}
                    />
                  ))}
                </div>
              </Surface>
            )}
          </FormField>
          <FormField label="群发正文">
            {(field) => (
              <Textarea
                {...field}
                name="broadcastContentText"
                value={bcastText}
                onChange={(e) => setBcastText(e.target.value)}
                rows={4}
                placeholder="输入合规的客户群通知正文（同群每日限 1 次）…"
              />
            )}
          </FormField>
        </div>
      </Modal>

      <Modal
        open={receiptOpen}
        onOpenChange={setReceiptOpen}
        title={receiptDetail ? `群发回执明细 · ${receiptDetail.broadcast.title}` : '群发回执明细'}
        footer={
          <div className="flex justify-end gap-2">
            {canManage && receiptDetail && receiptDetail.broadcast.status !== 'COMPLETED' && (
              <Button
                variant="secondary"
                onClick={() => void handleNudge(receiptDetail.broadcast.id)}
              >
                提醒未确认群主
              </Button>
            )}
            <Button variant="primary" onClick={() => setReceiptOpen(false)}>
              关闭
            </Button>
          </div>
        }
      >
        {receiptLoading ? (
          <div role="status" aria-live="polite" className="py-6">
            <Text size="label" tone="muted">正在加载群发回执明细…</Text>
          </div>
        ) : receiptDetail ? (
          <div className="flex flex-col gap-3">
            <Text size="label" tone="muted" mono>
              群主确认进度：{receiptDetail.broadcast.confirmedOwnerCount}/{receiptDetail.broadcast.totalOwnerCount} 位 ·
              送达 {receiptDetail.broadcast.deliveredGroupCount}/{receiptDetail.broadcast.totalGroupCount} 群
            </Text>
            <div className="flex max-h-72 flex-col gap-2 overflow-y-auto overscroll-contain">
              {receiptDetail.targets.map((t) => (
                <Surface key={t.id} tone="plain" border="hairline" radius="md" padding="sm">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <Text size="body" weight="semibold" truncate>{t.groupName}</Text>
                      {t.rejectReasonText && (
                        <Text as="p" size="label" tone="danger">{t.rejectReasonText}</Text>
                      )}
                    </div>
                    <StatusBadge tone={t.receiptStatus === 'DELIVERED' ? 'green' : t.receiptStatus === 'QUEUED' ? 'blue' : 'orange'}>
                      {TARGET_RECEIPT_LABELS[t.receiptStatus] ?? t.receiptStatus}
                    </StatusBadge>
                  </div>
                </Surface>
              ))}
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
