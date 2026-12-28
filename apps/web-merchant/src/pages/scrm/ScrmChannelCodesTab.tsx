import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { hasPermission } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  EmptyState,
  InlineCallout,
  LightTable,
  SelectInput,
  StatusBadge,
  Text,
  TextInput,
  buttonVariants,
  toast,
} from '@lingshu/ui';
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

const ENTRY_TYPE_LABELS: Readonly<Record<ScrmChannelEntryDto['entryType'], string>> = {
  CONTACT_WAY: '企微好友活码',
  KF_LINK: '微信客服入口',
  GROUP_JOIN_WAY: '客户群活码',
};

/** Tab 2：获客活码工坊（好友活码 / 微信客服 / 客户群活码三合一修齐，支持搜索与福利暗号展示） */
export function ScrmChannelCodesTab({
  connection,
  defaultStoreId,
  maxChannelCodes,
  storeId,
  createNonce,
}: ScrmChannelCodesTabProps) {
  const { user, stores } = useMerchantSession();
  const isSingleStore = stores.length <= 1;
  const canManage = Boolean(user && (hasPermission(user.role, 'connector.manage') || hasPermission(user.role, 'lead.handoff')));
  const [items, setItems] = useState<ScrmChannelEntryDto[]>([]);
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [query, setQuery] = useState('');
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

  const enabledCount = items.filter((item) => item.isEnabled).length;
  const quotaFull = enabledCount >= maxChannelCodes;

  useEffect(() => {
    if (createNonce > 0 && !quotaFull) {
      setEditing(null);
      setModalOpen(true);
    }
  }, [createNonce, quotaFull]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (typeFilter !== 'ALL' && item.entryType !== typeFilter) return false;
      if (!q) return true;
      const hay = [item.name, item.promisedOffer ?? '', item.secretCode ?? '', item.intentTag ?? '']
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [items, typeFilter, query]);

  const storeName = (id: string) => stores.find((s) => s.id === id)?.name ?? '当前门店';
  const servicerName = (item: ScrmChannelEntryDto) => {
    if (item.entryType === 'GROUP_JOIN_WAY') return '客户群自动分配';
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

  const columns = isSingleStore
    ? ['入口名称', '类型', '福利 / 暗号', '接待方式', '来源场景', '入池', '状态', '操作']
    : ['入口名称', '类型', '归属门店', '福利 / 暗号', '接待方式', '来源场景', '入池', '状态', '操作'];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-56">
            <TextInput
              type="search"
              name="channelCodeSearch"
              autoComplete="off"
              aria-label="搜索活码名称、福利或暗号"
              placeholder="搜索名称、福利或暗号…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <SelectInput
            aria-label="入口类型"
            value={typeFilter}
            onValueChange={setTypeFilter}
            options={[
              { value: 'ALL', label: '全部入口类型' },
              { value: 'CONTACT_WAY', label: '企微好友活码' },
              { value: 'KF_LINK', label: '微信客服入口' },
              { value: 'GROUP_JOIN_WAY', label: '客户群活码' },
            ]}
          />
        </div>
        <Text size="body" mono>
          入口配额　{enabledCount} / {maxChannelCodes}
        </Text>
      </div>

      {quotaFull ? (
        <InlineCallout tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="body">活码创建额度已满，已有入口及归因继续有效；如需新建请升级套餐。</Text>
            <Link to="/settings/billing" className={buttonVariants({ variant: 'primary', size: 'sm' })}>
              升级套餐
            </Link>
          </div>
        </InlineCallout>
      ) : null}

      {visible.length === 0 ? (
        <EmptyState
          title={query || typeFilter !== 'ALL' ? '暂无匹配的活码入口' : '还没有创建获客活码'}
          description="创建好友活码、微信客服入口或客户群活码，扫码客户自动归因进入线索池。"
          action={
            canManage && !quotaFull ? (
              <Button
                variant="primary"
                onClick={() => {
                  setEditing(null);
                  setModalOpen(true);
                }}
              >
                新建活码 / 入口
              </Button>
            ) : undefined
          }
        />
      ) : (
        <LightTable label="获客活码列表" stickyActions>
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col}>{col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => {
              const offerParts = [
                item.promisedOffer ? item.promisedOffer : null,
                item.secretCode ? `暗号 ${item.secretCode}` : null,
              ].filter(Boolean);
              return (
                <tr key={item.id}>
                  <td>
                    <div className="flex flex-col">
                      <Text size="body" weight="medium">{item.name}</Text>
                      {item.intentTag ? (
                        <Text size="label" tone="muted">意图：{item.intentTag}</Text>
                      ) : null}
                    </div>
                  </td>
                  <td>{ENTRY_TYPE_LABELS[item.entryType]}</td>
                  {!isSingleStore ? <td>{storeName(item.storeId)}</td> : null}
                  <td>
                    <Text size="label" tone={offerParts.length > 0 ? 'default' : 'muted'}>
                      {offerParts.length > 0 ? offerParts.join(' · ') : '未设置'}
                    </Text>
                  </td>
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
                        <Button variant="text" size="sm" onClick={() => setQrEntry(item)}>查看海报</Button>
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
                          复制链接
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
              );
            })}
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
