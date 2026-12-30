import { useState } from 'react';
import { ArrowRight, Monitor, Plus, RefreshCw } from 'lucide-react';
import {
  AlertDialog,
  Button,
  DesktopDeviceList,
  DesktopFleetHero,
  DesktopMetrics,
  DesktopPlatformMark,
  Divider,
  EmptyState,
  Heading,
  InlineCallout,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
} from '@lingshu/ui';
import { DesktopBindModal, DesktopInspectModal } from './SettingsDesktopDialogs';
import { DesktopDownloadAction } from './DesktopDownloadAction';
import { HEALTH_META, PLATFORM_LABELS, PURPOSE_LABELS, PURPOSE_OPTIONS, type ViewMode, type FilterTab } from './desktop-overview';
import { useDesktopSettings } from './useDesktopSettings';

export function SettingsDesktopPage() {
  const settings = useDesktopSettings();
  return <DesktopSettingsView {...settings} />;
}

export function DesktopSettingsView(props: ReturnType<typeof useDesktopSettings>) {
  const {
    tenant, canBind, overview, slots, loading, loadError, viewMode, setViewMode, filter, setFilter,
    storeFilter, setStoreFilter, platformFilter, setPlatformFilter, purposeFilter, setPurposeFilter,
    healthFilter, setHealthFilter, bindStep, setBindStep, pairCode, setPairCode, pendingFingerprint,
    pendingDeviceName, confirmingBind, inspectNode, setInspectNode, desktopRelease, loadData, subscriptionInactive,
    startBind, handleConfirmBind, handleSlotPatch, handleDeleteSlot, handleUnbind, nodes, storeOptions, storeIdOptions,
    filteredNodes, filteredSlots, navigate, canManage, clearFilters,
  } = props;
  const [pendingDeleteDevice, setPendingDeleteDevice] = useState<{ id: string; name: string } | null>(null);
  const [pendingDeleteSlot, setPendingDeleteSlot] = useState<{ id: string; label: string } | null>(null);
  const devicesById = new Map(nodes.map((node) => [node.id, node]));
  if (loading && !overview) {
    return (
      <div className="p-6" aria-live="polite">
        <Text tone="muted">正在加载桌面执行端状态…</Text>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 pt-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Heading level={1}>桌面执行端</Heading>
          <Text size="label" tone="muted">管理门店电脑与平台账号，登录凭据仅保存在对应电脑。</Text>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {overview && nodes.length > 0 && !subscriptionInactive && (
            <DesktopDownloadAction release={desktopRelease} variant="toolbar" />
          )}
          {canBind && overview && nodes.length > 0 && !subscriptionInactive && (
            <Button variant="primary" size="sm" onClick={() => void startBind()}>
              <Plus className="h-4 w-4" aria-hidden />绑定新电脑
            </Button>
          )}
        </div>
      </div>

      {loadError ? (
        <InlineCallout tone="warn">
          <div className="flex items-center justify-between gap-3">
            <Text size="body">{loadError}</Text>
            <Button size="sm" variant="secondary" onClick={() => void loadData()}>
              <RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
              重试
            </Button>
          </div>
        </InlineCallout>
      ) : null}

      {subscriptionInactive && (
        <div className="flex flex-col gap-8">
          <DesktopFleetHero
            kicker="暂无有效订阅"
            title="把门店电脑变成 7×24 全平台 AI 执行节点"
            hint={
              canManage
                ? '开通或续订套餐即可绑定门店电脑（支持 macOS / Windows）。抖音、小红书、公众号凭据 100% 保存在本机独立浏览器，绝不上传云端。'
                : '请联系企业老板开通或续订套餐，开通后即可绑定门店电脑并启用自动执行。'
            }
            actions={
              canManage ? (
                <Button variant="primary" size="md" onClick={() => navigate('/settings/billing')}>
                  查看订阅套餐
                  <ArrowRight className="size-4" aria-hidden="true" />
                </Button>
              ) : undefined
            }
          />

          <div className="flex flex-col gap-5">
            <Divider />
            <div className="grid grid-cols-1 gap-8 pt-1 md:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Text size="label" tone="brand" mono weight="medium">01 · 零云端凭据</Text>
                <Text size="body" weight="semibold">独立指纹隔离环境</Text>
                <Text as="p" size="label" tone="muted" className="leading-relaxed">
                  社媒账号仅在门店电脑本地浏览器登录，密码与登录态绝不上传云端，远离异地风控。
                </Text>
              </div>
              <div className="flex flex-col gap-1.5">
                <Text size="label" tone="brand" mono weight="medium">02 · 全自动执行</Text>
                <Text size="body" weight="semibold">跨平台错峰发布与巡检</Text>
                <Text as="p" size="label" tone="muted" className="leading-relaxed">
                  自动执行追爆内容错峰发布、AI 搜店实查与高意向评论回采，全天候无需人工盯守。
                </Text>
              </div>
              <div className="flex flex-col gap-1.5">
                <Text size="label" tone="brand" mono weight="medium">03 · 零手动传图</Text>
                <Text size="body" weight="semibold">本机素材目录自动归档</Text>
                <Text as="p" size="label" tone="muted" className="leading-relaxed">
                  门店实拍照片与视频放进授权文件夹，自动同步至云端素材库供数字员工随时创作。
                </Text>
              </div>
            </div>
          </div>
        </div>
      )}
      {overview && !subscriptionInactive && !nodes.length && (
        <Surface tone="plan" radius="lg" padding="lg">
          <EmptyState icon={<Monitor aria-hidden size={40} />}
            title="连接第一台电脑"
            description="先在门店电脑下载并打开畅营家桌面端，输入配对码后回到这里核对设备指纹即可完成连接。"
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                {canBind ? <Button variant="primary" onClick={() => void startBind()}>获取配对码</Button> : null}
                <DesktopDownloadAction release={desktopRelease} variant="toolbar" />
              </div>
            } />
        </Surface>
      )}
      {overview && nodes.length > 0 && <>
        {!subscriptionInactive && <DesktopMetrics online={overview.onlineCount} total={nodes.length}
          used={overview.quota.usedSocialAccounts} limit={overview.quota.maxSocialAccounts} />}
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            aria-label="桌面执行端视图切换"
            value={viewMode}
            onValueChange={(v) => setViewMode(v as ViewMode)}
            options={[
              { value: 'devices', label: '按电脑' },
              { value: 'slots', label: '按平台账号' },
            ]}
          />
            {viewMode === 'devices' ? (
              <div className="w-36">
                <SelectInput aria-label="设备在线状态筛选" value={filter}
                  onValueChange={(v) => setFilter(v as FilterTab)}
                  options={[{ value: 'all', label: '全部状态' }, { value: 'online', label: '在线' }, { value: 'offline', label: '离线' }]} />
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-36">
                  <SelectInput
                    aria-label="按平台筛选"
                    value={platformFilter}
                    onValueChange={setPlatformFilter}
                    options={[
                      { value: 'ALL', label: '全部平台' },
                      ...Object.entries(PLATFORM_LABELS).map(([value, label]) => ({ value, label })),
                    ]}
                  />
                </div>
                <div className="w-36">
                  <SelectInput
                    aria-label="按用途筛选"
                    value={purposeFilter}
                    onValueChange={setPurposeFilter}
                    options={[{ value: 'ALL', label: '全部用途' }, ...PURPOSE_OPTIONS]}
                  />
                </div>
                <div className="w-36">
                  <SelectInput
                    aria-label="按账号状态筛选"
                    value={healthFilter}
                    onValueChange={setHealthFilter}
                    options={[
                      { value: 'ALL', label: '全部状态' },
                      ...Object.entries(HEALTH_META).map(([value, meta]) => ({ value, label: meta.label })),
                    ]}
                  />
                </div>
                <Text tone="muted">共 {filteredSlots.length} 个账号</Text>
              </div>
            )}
            {overview?.isMultiStore ? (
              <div className="w-44">
                <SelectInput
                  aria-label="按门店筛选"
                  value={storeFilter}
                  onValueChange={setStoreFilter}
                  options={storeOptions}
                  placeholder="全部门店"
                />
              </div>
            ) : null}
          </div>

          {viewMode === 'devices' ? (
            <DesktopDeviceList
              devices={filteredNodes}
              emptyAction={<Button variant="secondary" onClick={clearFilters}>清除筛选</Button>}
              onInspect={(row) => {
                const found = nodes.find((n) => n.id === row.id);
                if (found) setInspectNode(found);
              }}
              onUnbind={canBind ? (row) => setPendingDeleteDevice({ id: row.id, name: row.name }) : undefined}
            />
          ) : (
            !filteredSlots.length ? (
              <EmptyState title={slots.length ? '没有符合条件的账号' : '还没有平台账号'}
                description={slots.length ? '试试其他门店、平台、用途或状态。' : '在已绑定电脑的桌面执行端点击「添加账号」，登录后即可在这里查看。'}
                action={<Button variant="secondary" onClick={slots.length ? clearFilters : () => setViewMode('devices')}>
                  {slots.length ? '清除筛选' : '查看电脑'}
                </Button>} />
            ) : <div className="overflow-x-auto">
              <table className="desk-table w-full border-collapse text-left" aria-label="平台账号列表">
                <thead>
                  <tr>
                    <th className="py-2 pr-3"><Text size="label" weight="medium" tone="muted">渠道 / 账号</Text></th>
                    <th className="py-2 pr-3"><Text size="label" weight="medium" tone="muted">所属电脑</Text></th>
                    {overview?.isMultiStore ? (
                      <th className="py-2 pr-3"><Text size="label" weight="medium" tone="muted">归属门店</Text></th>
                    ) : null}
                    <th className="py-2 pr-3"><Text size="label" weight="medium" tone="muted">用途</Text></th>
                    <th className="py-2"><Text size="label" weight="medium" tone="muted">账号状态</Text></th>
                    <th className="py-2 text-right"><Text size="label" tone="muted">操作</Text></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSlots.map((slot) => {
                    const device = slot.deviceId ? devicesById.get(slot.deviceId) : undefined;
                    const hm = HEALTH_META[slot.health] ?? { label: slot.health, tone: 'gray' as const };
                    return (
                      <tr key={slot.id}>
                        <td className="max-w-56 py-3 pr-3">
                          <div className="flex items-center gap-2"><DesktopPlatformMark platform={slot.platform} /><div className="flex min-w-0 flex-col">
                            <Text weight="medium" className="truncate">{slot.accountLabel}</Text>
                            <Text size="label" tone="muted" className="truncate">
                              {PLATFORM_LABELS[slot.platform] ?? slot.platform}
                            </Text>
                          </div></div>
                        </td>
                        <td className="max-w-44 py-3 pr-3">
                          <Text className="block truncate">{slot.deviceName ?? '未知设备'}</Text>
                        </td>
                        {overview?.isMultiStore ? (
                          <td className="w-44 py-3 pr-3">
                            {canBind && !subscriptionInactive && storeIdOptions.length > 0 ? (
                              <SelectInput
                                aria-label={`调整 ${slot.accountLabel} 归属门店`}
                                value={slot.storeId ?? ''}
                                onValueChange={(nextStoreId) => void handleSlotPatch(slot.id, { storeId: nextStoreId || null })}
                                options={storeIdOptions}
                                placeholder={slot.storeName ?? '默认门店'}
                              />
                            ) : (
                              <Text className="block truncate">{slot.storeName ?? '默认门店'}</Text>
                            )}
                          </td>
                        ) : null}
                        <td className="w-40 py-3 pr-3">
                          {canBind && !subscriptionInactive ? (
                            <SelectInput
                              aria-label={`调整 ${slot.accountLabel} 用途`}
                              value={slot.purpose}
                              onValueChange={(nextPurpose) => void handleSlotPatch(slot.id, { purpose: nextPurpose })}
                              options={PURPOSE_OPTIONS}
                            />
                          ) : (
                            <Text>{PURPOSE_LABELS[slot.purpose] ?? slot.purpose}</Text>
                          )}
                        </td>
                        <td className="py-3">
                          <StatusBadge tone={hm.tone}>{hm.label}</StatusBadge>
                        </td>
                        <td className="py-3 text-right">
                          <div className="flex items-center justify-end gap-2">
                            {device && (
                              <Button variant="link" size="sm" aria-label={`查看 ${slot.accountLabel} 所在电脑详情`}
                                onClick={() => setInspectNode(device)}>
                                查看详情
                              </Button>
                            )}
                            {canBind && (
                              <Button variant="danger-ghost" size="sm" aria-label={`删除平台账号 ${slot.accountLabel}`}
                                onClick={() => setPendingDeleteSlot({ id: slot.id, label: slot.accountLabel })}>
                                删除
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </>}

      {canBind ? (
        <DesktopBindModal
          pollError={props.pollError}
          step={bindStep}
          pairCode={pairCode}
          pendingName={pendingDeviceName}
          pendingFingerprint={pendingFingerprint}
          confirming={confirmingBind}
          tenantName={tenant?.name}
          maxQuota={overview?.quota.maxDesktopNodes ?? 1}
          desktopRelease={desktopRelease}
          onClose={() => {
            setBindStep('closed');
            setPairCode(null);
          }}
          onConfirmBind={() => void handleConfirmBind()}
          onOpenBilling={() => navigate('/settings/billing')}
        />
      ) : null}

      <DesktopInspectModal key={inspectNode?.id ?? 'closed'}
        node={nodes.find((node) => node.id === inspectNode?.id) ?? null}
        onClose={() => setInspectNode(null)}
        onRetryCheck={loadData}
        onUnbind={canBind ? (id) => void handleUnbind(id) : undefined}
        onDeleteSlot={canBind ? (slot) => setPendingDeleteSlot({ id: slot.id, label: slot.accountLabel }) : undefined}
      />

      {pendingDeleteDevice ? (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setPendingDeleteDevice(null)}
          title={`确认删除并解绑「${pendingDeleteDevice.name}」？`}
          description="删除后该电脑将立即下线并移除名下平台账号，未下发的待领任务会自动取消；执行中的任务将转为人工核实。"
          confirmLabel="确认删除"
          tone="danger"
          onConfirm={() => {
            const id = pendingDeleteDevice.id;
            setPendingDeleteDevice(null);
            void handleUnbind(id);
          }}
        />
      ) : null}

      {pendingDeleteSlot ? (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setPendingDeleteSlot(null)}
          title={`确认删除平台账号「${pendingDeleteSlot.label}」？`}
          description="删除后云端将移除该账号记录并释放配额，本机浏览器缓存不会被上传。"
          confirmLabel="确认删除"
          tone="danger"
          onConfirm={() => {
            const id = pendingDeleteSlot.id;
            setPendingDeleteSlot(null);
            void handleDeleteSlot(id);
          }}
        />
      ) : null}
    </div>
  );
}
