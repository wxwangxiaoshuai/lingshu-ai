import { useState, type ChangeEvent } from 'react';
import {
  AlertDialog,
  Button,
  Card,
  DesktopPlatformMark,
  Modal,
  SelectInput,
  StatusBadge,
  Text,
  TextInput,
} from '@lingshu/ui';
import type { DesktopStateSnapshot } from '../preload/types.js';
import type { LingshuDesktopBridge } from './App.js';
import { formatDesktopError } from './format-error.js';

const PLATFORM_OPTIONS = [
  { value: 'zhihu', label: '知乎' },
  { value: 'xiaohongshu', label: '小红书' },
  { value: 'douyin', label: '抖音' },
  { value: 'wechat_mp', label: '微信公众号' },
  { value: 'generic', label: '通用网页' },
];

const PLATFORM_LABELS: Record<string, string> = Object.fromEntries(
  PLATFORM_OPTIONS.map((o) => [o.value, o.label]),
);

const PURPOSE_OPTIONS = [
  { value: 'CONTENT_PUBLISH', label: '内容发布' },
  { value: 'GEO_PROBE', label: 'GEO 探测' },
  { value: 'GENERAL', label: '通用' },
];

const PURPOSE_LABELS: Record<string, string> = Object.fromEntries(
  PURPOSE_OPTIONS.map((o) => [o.value, o.label]),
);

const HEALTH_META: Record<string, { label: string; tone: 'green' | 'orange' | 'red' | 'gray' }> = {
  READY: { label: '就绪', tone: 'green' },
  BUSY: { label: '执行中', tone: 'orange' },
  LOGIN_EXPIRED: { label: '待登录', tone: 'orange' },
  NEED_HUMAN: { label: '需验证', tone: 'red' },
};

export function DesktopAccounts({ state, bridge }: { state: DesktopStateSnapshot; bridge?: LingshuDesktopBridge }) {
  // 本机任务状态先于云端账号快照更新，避免重复启动同一个浏览器环境。
  const active = new Map(state.activeExecutions.map((task) => [task.slotId, task.status]));
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newPlatform, setNewPlatform] = useState('zhihu');
  const [newPurpose, setNewPurpose] = useState('CONTENT_PUBLISH');
  const [newStoreId, setNewStoreId] = useState('DEFAULT');
  const [newLabel, setNewLabel] = useState('');
  const [pendingDelete, setPendingDelete] = useState<{ id: string; label: string } | null>(null);

  const openAddModal = () => {
    setModalError(null);
    setAddModalOpen(true);
  };

  const handleCreateSlot = async () => {
    if (!bridge || !newLabel.trim()) return;
    setModalError(null);
    setSaving(true);
    try {
      await bridge.createSlot({
        platform: newPlatform,
        accountLabel: newLabel.trim(),
        purpose: newPurpose,
        storeId: newStoreId === 'DEFAULT' ? undefined : newStoreId,
      });
      setNewLabel('');
      setNewPurpose('CONTENT_PUBLISH');
      setNewStoreId('DEFAULT');
      setAddModalOpen(false);
    } catch (err) {
      setModalError(formatDesktopError(err, '添加账号失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <Text size="body" weight="semibold">平台账号　{state.slots.length}</Text>
        <Button size="sm" variant="link" disabled={saving} onClick={openAddModal}>
          + 添加账号
        </Button>
      </div>

      {state.slots.length === 0 ? (
        <Card padding="md" className="text-center">
          <Text size="label" tone="muted">还没有平台账号。添加后，每个账号都将使用独立浏览器。</Text>
        </Card>
      ) : (
        <div className="desk-accounts">
          {state.slots.map((slot) => {
            const task = active.get(slot.slotId);
            const health = task === 'NEED_HUMAN' ? task : task ? 'BUSY' : slot.health;
            const hm = HEALTH_META[health] ?? { label: '待检测', tone: 'gray' as const };
            return (
              <div key={slot.slotId} className="desk-line py-4">
                <DesktopPlatformMark platform={slot.platform} />
                <div className="min-w-0 flex-1">
                  <Text className="block truncate" title={slot.accountLabel} weight="medium">{slot.accountLabel}</Text>
                  <div className="flex items-center gap-2">
                    <Text size="label" tone="muted" className="truncate" title={PURPOSE_LABELS[slot.purpose]}>
                      {PLATFORM_LABELS[slot.platform] ?? '其他平台'}
                    </Text>
                    <StatusBadge tone={hm.tone}>{hm.label}</StatusBadge>
                  </div>
                </div>
                {!task && health !== 'BUSY' && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="sm"
                      variant={health === 'LOGIN_EXPIRED' ? 'primary' : 'secondary'}
                      onClick={() => {
                        setErrorMsg(null);
                        void bridge?.openSlot(slot.slotId).catch(() => setErrorMsg('浏览器未能打开，请重试'));
                      }}
                    >
                      {health === 'LOGIN_EXPIRED' ? '去登录' : '打开浏览器'}
                    </Button>
                    <Button
                      size="sm"
                      variant="danger-ghost"
                      aria-label={`删除账号 ${slot.accountLabel}`}
                      onClick={() => setPendingDelete({ id: slot.slotId, label: slot.accountLabel })}
                    >
                      删除
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {errorMsg && <Text role="alert" tone="danger">{errorMsg}</Text>}

      <Modal
        open={addModalOpen}
        onOpenChange={(open) => {
          if (!saving) setAddModalOpen(open);
        }}
        title="添加平台账号"
        size="md"
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Text size="label" weight="medium">平台</Text>
            <SelectInput
              aria-label="选择平台"
              value={newPlatform}
              onValueChange={setNewPlatform}
              options={PLATFORM_OPTIONS}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Text size="label" weight="medium">用途</Text>
            <SelectInput
              aria-label="选择用途"
              value={newPurpose}
              onValueChange={setNewPurpose}
              options={PURPOSE_OPTIONS}
            />
          </div>

          {state.stores.length > 1 ? (
            <div className="flex flex-col gap-1.5">
              <Text size="label" weight="medium">归属门店</Text>
              <SelectInput
                aria-label="选择归属门店"
                value={newStoreId}
                onValueChange={setNewStoreId}
                options={[
                  { value: 'DEFAULT', label: '跟随设备所属门店' },
                  ...state.stores.map((st) => ({ value: st.id, label: st.name })),
                ]}
              />
            </div>
          ) : null}

          <div className="flex flex-col gap-1.5">
            <Text size="label" weight="medium">账号名称</Text>
            <TextInput
              name="accountLabel"
              aria-label="账号名称"
              value={newLabel}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setNewLabel(e.target.value)}
              placeholder="例如 官方号"
              autoComplete="off"
            />
          </div>

          {modalError ? <Text size="label" tone="danger" role="alert">{modalError}</Text> : null}

          <Button
            size="lg"
            variant="primary"
            className="mt-1 w-full"
            onClick={() => void handleCreateSlot()}
            loading={saving}
            disabled={!newLabel.trim()}
          >
            确认添加
          </Button>
        </div>
      </Modal>

      {pendingDelete ? (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setPendingDelete(null)}
          title={`确认删除账号「${pendingDelete.label}」？`}
          description="删除后将从云端移除该账号并释放槽位配额。"
          confirmLabel="确认删除"
          tone="danger"
          onConfirm={() => {
            const id = pendingDelete.id;
            setPendingDelete(null);
            setErrorMsg(null);
            void bridge?.deleteSlot(id).catch((err) => setErrorMsg(formatDesktopError(err, '删除账号失败，请稍后重试')));
          }}
        />
      ) : null}
    </div>
  );
}
