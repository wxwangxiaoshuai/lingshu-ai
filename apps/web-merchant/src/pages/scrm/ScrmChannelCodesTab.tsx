import { useEffect, useState } from 'react';
import {
  AlertDialog,
  Button,
  EmptyState,
  StatusBadge,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import {
  scrmApi,
  type ScrmChannelEntryDto,
  type ScrmConnectionSummaryDto,
} from './scrm.api';
import { ScrmChannelCodeModal } from './ScrmChannelCodeModal';

const SOURCE_CHANNEL_LABELS: Readonly<Record<string, string>> = {
  DOUYIN: '抖音',
  XHS: '小红书',
  GEO_PAGE: 'GEO 名片页',
  OFFLINE: '线下门店物料',
  WECOM_PRIVATE: '私域自然流量',
};

interface ScrmChannelCodesTabProps {
  readonly connection: ScrmConnectionSummaryDto | null;
  readonly defaultStoreId: string;
  readonly maxChannelCodes: number;
  readonly storeId?: string;
}

/** Tab 2：活码与微信客服入口工坊（零 Drawer，新建/编辑居中 Modal，停用居中 AlertDialog） */
export function ScrmChannelCodesTab({
  connection,
  defaultStoreId,
  maxChannelCodes,
  storeId,
}: ScrmChannelCodesTabProps) {
  const [items, setItems] = useState<ScrmChannelEntryDto[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ScrmChannelEntryDto | null>(null);
  const [disabling, setDisabling] = useState<ScrmChannelEntryDto | null>(null);
  const [disablingLoading, setDisablingLoading] = useState(false);

  const load = async () => {
    try {
      const res = await scrmApi.listChannelEntries(storeId);
      setItems(res.items);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载入口列表失败');
    }
  };

  useEffect(() => {
    void load();
  }, [storeId]);

  const enabledCount = items.filter((i) => i.isEnabled).length;

  const handleConfirmDisable = async () => {
    if (!disabling || disablingLoading) return;
    setDisablingLoading(true);
    try {
      await scrmApi.disableChannelEntry(disabling.id);
      toast.success('入口已停用（历史归因数据保留）');
      setDisabling(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '停用失败');
    } finally {
      setDisablingLoading(false);
    }
  };

  const handleCopy = async (url: string) => {
    await navigator.clipboard?.writeText(url).catch(() => undefined);
    toast.success('已复制入口链接');
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Text size="body" tone="muted" mono>
          已启用入口：{enabledCount} / {maxChannelCodes}
        </Text>
        <Button
          variant="primary"
          disabled={!connection}
          onClick={() => {
            setEditing(null);
            setModalOpen(true);
          }}
        >
          新建活码或客服入口
        </Button>
      </div>

      {items.length === 0 ? (
        <Surface tone="plain" border="outline" radius="lg" padding="lg">
          <EmptyState
            title="暂无渠道活码与客服入口"
            description="创建企业微信好友活码或微信客服获客链接，即可在抖音、小红书与 GEO 名片页强归因入池。"
          />
        </Surface>
      ) : (
        <Surface tone="plain" border="outline" radius="lg" padding="none">
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr>
                  <th className="p-3"><Text size="label" tone="muted">入口名称</Text></th>
                  <th className="p-3"><Text size="label" tone="muted">类型与渠道</Text></th>
                  <th className="p-3"><Text size="label" tone="muted">预约福利 / 暗号</Text></th>
                  <th className="p-3"><Text size="label" tone="muted">入池线索</Text></th>
                  <th className="p-3"><Text size="label" tone="muted">状态</Text></th>
                  <th className="sticky right-0 p-0">
                    <Surface tone="plain" padding="sm">
                      <Text size="label" tone="muted">操作</Text>
                    </Surface>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td className="p-3">
                      <div className="flex flex-col">
                        <Text size="body" weight="medium">{item.name}</Text>
                        <Text size="label" tone="muted" mono>
                          {item.stateCode ?? item.sceneCode ?? item.id}
                        </Text>
                      </div>
                    </td>
                    <td className="p-3">
                      <Text size="label">
                        {item.entryType === 'CONTACT_WAY' ? '好友活码' : '微信客服'} ·{' '}
                        {SOURCE_CHANNEL_LABELS[item.sourceChannel] ?? item.sourceChannel}
                      </Text>
                    </td>
                    <td className="p-3">
                      <div className="flex flex-col">
                        <Text size="label">{item.promisedOffer || '未配置福利'}</Text>
                        {item.secretCode && (
                          <Text size="label" tone="muted">暗号：{item.secretCode}</Text>
                        )}
                      </div>
                    </td>
                    <td className="p-3">
                      <Text size="body" mono>{item.leadCount}</Text>
                    </td>
                    <td className="p-3">
                      <StatusBadge tone={item.isEnabled ? 'green' : 'gray'}>
                        {item.isEnabled ? '启用中' : '已停用'}
                      </StatusBadge>
                    </td>
                    <td className="sticky right-0 p-0">
                      <Surface tone="plain" padding="sm">
                        <div className="flex items-center gap-2">
                          {(item.kfUrl || item.qrCodeUrl) && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleCopy((item.kfUrl ?? item.qrCodeUrl)!)}
                            >
                              复制链接
                            </Button>
                          )}
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              setEditing(item);
                              setModalOpen(true);
                            }}
                          >
                            编辑
                          </Button>
                          {item.isEnabled && (
                            <Button variant="ghost" size="sm" onClick={() => setDisabling(item)}>
                              停用
                            </Button>
                          )}
                        </div>
                      </Surface>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Surface>
      )}

      <ScrmChannelCodeModal
        open={modalOpen}
        editing={editing}
        connection={connection}
        defaultStoreId={defaultStoreId}
        onClose={() => setModalOpen(false)}
        onSaved={() => void load()}
      />

      <AlertDialog
        open={Boolean(disabling)}
        onOpenChange={(v) => {
          if (!v && !disablingLoading) setDisabling(null);
        }}
        title="确认停用该企微入口？"
        description={`停用「${disabling?.name ?? ''}」后将不再用于新客归因，历史已沉淀线索与会话记录保持不变。`}
        confirmLabel="确认停用"
        tone="danger"
        loading={disablingLoading}
        onConfirm={() => void handleConfirmDisable()}
      />
    </div>
  );
}
