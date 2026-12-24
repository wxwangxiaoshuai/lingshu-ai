import { useEffect, useMemo, useState } from 'react';
import { hasPermission } from '@lingshu/shared';
import { AlertDialog, Button, EmptyState, InlineCallout, LightTable, SelectInput, StatusBadge, Text, toast } from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import { ScrmChannelCodeModal } from './ScrmChannelCodeModal';
import { ScrmQrPosterModal } from './ScrmQrPosterModal';
import { sourceChannelLabel } from './scrm-labels';
import { scrmApi, type ScrmChannelEntryDto, type ScrmConnectionSummaryDto } from './scrm.api';

interface ScrmChannelCodesTabProps {
  readonly connection: ScrmConnectionSummaryDto | null;
  readonly defaultStoreId: string;
  readonly maxChannelCodes: number;
  readonly storeId?: string;
  readonly createNonce: number;
}

/** Tab 2：活码与入口工坊，表格列对齐原型 */
export function ScrmChannelCodesTab({
  connection,
  defaultStoreId,
  maxChannelCodes,
  storeId,
  createNonce,
}: ScrmChannelCodesTabProps) {
  const { user, stores } = useMerchantSession();
  const canManage = Boolean(user && (hasPermission(user.role, 'connector.manage') || hasPermission(user.role, 'lead.handoff')));
  const [items, setItems] = useState<ScrmChannelEntryDto[]>([]);
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ScrmChannelEntryDto | null>(null);
  const [qrEntry, setQrEntry] = useState<ScrmChannelEntryDto | null>(null);
  const [disabling, setDisabling] = useState<ScrmChannelEntryDto | null>(null);
  const [busy, setBusy] = useState(false);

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

  useEffect(() => {
    if (createNonce > 0) {
      setEditing(null);
      setModalOpen(true);
    }
  }, [createNonce]);

  const visible = useMemo(
    () => items.filter((item) => typeFilter === 'ALL' || item.entryType === typeFilter),
    [items, typeFilter],
  );
  const enabledCount = items.filter((item) => item.isEnabled).length;
  const quotaFull = enabledCount >= maxChannelCodes;

  const storeName = (id: string) => stores.find((s) => s.id === id)?.name ?? '未命名门店';
  const servicerName = (item: ScrmChannelEntryDto) => {
    const userId = item.servicerWecomUserIdsJson[0];
    return connection?.members.find((m) => m.wecomUserId === userId)?.name ?? '未指定接待';
  };

  const handleEnable = async (item: ScrmChannelEntryDto) => {
    setBusy(true);
    try {
      await scrmApi.enableChannelEntry(item.id);
      toast.success('入口已启用');
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '启用失败');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDisable = async () => {
    if (!disabling || busy) return;
    setBusy(true);
    try {
      await scrmApi.disableChannelEntry(disabling.id);
      toast.success('入口已停用');
      setDisabling(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '停用失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SelectInput
          aria-label="入口类型"
          value={typeFilter}
          onValueChange={setTypeFilter}
          options={[
            { value: 'ALL', label: '全部入口类型' },
            { value: 'CONTACT_WAY', label: '企微好友活码' },
            { value: 'KF_LINK', label: '微信客服入口' },
          ]}
        />
        <Text size="body" mono>
          入口配额　{enabledCount} / {maxChannelCodes}
        </Text>
      </div>
      {quotaFull ? (
        <InlineCallout tone="warn">创建额度已满，已有入口及归因继续有效。请升级套餐。</InlineCallout>
      ) : null}

      {visible.length === 0 ? (
        <EmptyState title="暂无匹配的入口" description="请调整筛选，或新建活码 / 入口。" />
      ) : (
        <LightTable label="活码与入口列表" stickyActions>
          <thead>
            <tr>
              {['入口名称', '类型', '归属门店', '接待', '挂载场景', '入池', '状态', '操作'].map((col) => (
                <th key={col}>{col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => (
              <tr key={item.id}>
                <td>
                  <div className="flex flex-col">
                    <Text size="body" weight="medium">{item.name}</Text>
                    <Text size="label" tone="muted" mono>
                      {item.entryType === 'CONTACT_WAY' ? 'state' : 'scene'} · {item.stateCode ?? item.sceneCode ?? item.id}
                    </Text>
                  </div>
                </td>
                <td>{item.entryType === 'CONTACT_WAY' ? '企微好友活码' : '微信客服入口'}</td>
                <td>{storeName(item.storeId)}</td>
                <td>
                  {item.entryType === 'KF_LINK' ? '在线客服 · ' : ''}
                  {servicerName(item)}
                </td>
                <td>{sourceChannelLabel(item.sourceChannel)}</td>
                <td>
                  <Text mono>{item.leadCount}</Text>
                </td>
                <td>
                  <StatusBadge tone={item.isEnabled ? 'green' : 'gray'}>
                    {item.isEnabled ? '启用中' : '已停用'}
                  </StatusBadge>
                </td>
                <td>
                  <div className="flex flex-wrap items-center justify-end gap-1">
                    {item.isEnabled ? (
                      <Button variant="text" size="sm" onClick={() => setQrEntry(item)}>查看二维码</Button>
                    ) : null}
                    {item.isEnabled && item.kfUrl ? (
                      <Button
                        variant="text"
                        size="sm"
                        onClick={() => {
                          void navigator.clipboard?.writeText(item.kfUrl!).catch(() => undefined);
                          toast.success('已复制客服链接');
                        }}
                      >
                        复制客服链接
                      </Button>
                    ) : null}
                    {canManage ? (
                      <Button
                        variant="text"
                        size="sm"
                        onClick={() => {
                          setEditing(item);
                          setModalOpen(true);
                        }}
                      >
                        编辑
                      </Button>
                    ) : null}
                    {canManage ? (
                      item.isEnabled ? (
                        <Button variant="danger-outline" size="sm" onClick={() => setDisabling(item)}>停用</Button>
                      ) : (
                        <Button variant="text" size="sm" loading={busy} onClick={() => void handleEnable(item)}>启用</Button>
                      )
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </LightTable>
      )}

      <ScrmChannelCodeModal
        open={modalOpen}
        editing={editing}
        connection={connection}
        defaultStoreId={defaultStoreId}
        onClose={() => setModalOpen(false)}
        onSaved={(created) => {
          void load();
          if (created) setQrEntry(created);
        }}
      />
      <ScrmQrPosterModal
        entry={qrEntry}
        storeName={qrEntry ? storeName(qrEntry.storeId) : ''}
        servicerName={qrEntry ? servicerName(qrEntry) : ''}
        onClose={() => setQrEntry(null)}
      />
      <AlertDialog
        open={Boolean(disabling)}
        onOpenChange={(open) => {
          if (!open && !busy) setDisabling(null);
        }}
        title={`停用「${disabling?.name ?? ''}」？`}
        description="关联页面将无法通过此入口接待新客户。历史线索与归因保留。"
        confirmLabel="确认停用"
        tone="danger"
        loading={busy}
        onConfirm={() => void handleConfirmDisable()}
      />
    </div>
  );
}
