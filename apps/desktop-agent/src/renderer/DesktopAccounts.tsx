import { useRef, useState } from 'react';
import {
  DESKTOP_HEALTH_LABELS, DESKTOP_PLATFORM_LABELS, DESKTOP_PURPOSE_LABELS, DesktopPlatformSchema,
} from '@lingshu/shared';
import {
  Button, DesktopAction, DesktopIcon, DesktopPlatformMark, DesktopRemoveMenu, FormField, Heading, InlineCallout, Modal, SelectInput, Surface,
  Tag, Text, TextInput, type TagTone,
} from '@lingshu/ui';
import type { DesktopStateSnapshot } from '../preload/types.js';
import type { LingshuDesktopBridge } from './App.js';
import { formatDesktopError } from './format-error.js';

const platforms = (['zhihu', 'xiaohongshu', 'douyin', 'wechat_mp', 'generic'] as const)
  .map(value => ({ value, label: DESKTOP_PLATFORM_LABELS[value] }));
const purposes = ['CONTENT_PUBLISH', 'GEO_PROBE', 'GENERAL']
  .map(value => ({ value, label: DESKTOP_PURPOSE_LABELS[value]! }));
const tones: Record<string, TagTone> = { READY: 'green', BUSY: 'blue', LOGIN_EXPIRED: 'orange', NEED_HUMAN: 'orange' };

type Slot = DesktopStateSnapshot['slots'][number];
type AccountProps = { state: DesktopStateSnapshot; bridge: LingshuDesktopBridge };

function AccountForm({ state, bridge, close }: AccountProps & { close: () => void }) {
  const [platform, setPlatform] = useState('zhihu');
  const [purpose, setPurpose] = useState('CONTENT_PUBLISH');
  const [store, setStore] = useState('DEFAULT');
  const [name, setName] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);

  async function save() {
    if (saving || !state.connected) return;
    if (!name.trim()) {
      setInvalid(true);
      input.current?.focus();
      return;
    }
    setError('');
    setSaving(true);
    try {
      await bridge.createSlot({ platform, accountLabel: name.trim(), purpose, storeId: store === 'DEFAULT' ? undefined : store });
      close();
    } catch (err) {
      setError(formatDesktopError(err, '添加账号失败，请稍后重试。'));
      setSaving(false);
    }
  }

  return <Modal open title="添加平台账号" onOpenChange={open => { if (!open && !saving) close(); }}
    footer={<>
      <Button disabled={saving} onClick={close}>取消</Button>
      <Button form="desktop-account" type="submit" variant="primary" disabled={!state.connected} loading={saving}>确认添加</Button>
    </>}>
    <form id="desktop-account" className="grid grid-cols-1 gap-4" onSubmit={e => { e.preventDefault(); void save(); }}>
      <AccountOptions {...{ platform, purpose, store, setPlatform, setPurpose, setStore, saving, stores: state.stores }} />
      <FormField label="账号名称" error={invalid && '请输入能区分这个账号的名称。'}>
        {field => <TextInput {...field} ref={input} name="accountLabel" autoComplete="off" disabled={saving}
          placeholder="例如，总店官方号…" value={name} spellCheck={false}
          onChange={e => { setName(e.target.value); setInvalid(false); }} />}
      </FormField>
      {error && <InlineCallout tone="error">{error}</InlineCallout>}
      {!state.connected && <InlineCallout tone="warn">网络已断开，恢复连接后即可添加。</InlineCallout>}
    </form>
  </Modal>;
}

function AccountOptions(props: {
  platform: string; purpose: string; store: string; stores: DesktopStateSnapshot['stores']; saving: boolean;
  setPlatform: (v: string) => void; setPurpose: (v: string) => void; setStore: (v: string) => void;
}) {
  return <>
    <div className="grid grid-cols-2 gap-3">
      <FormField label="平台">
        {field => <SelectInput {...field} name="platform" disabled={props.saving}
          value={props.platform} onValueChange={props.setPlatform} options={platforms} />}
      </FormField>
      <FormField label="用途">
        {field => <SelectInput {...field} name="purpose" disabled={props.saving}
          value={props.purpose} onValueChange={props.setPurpose} options={purposes} />}
      </FormField>
    </div>
    {props.stores.length > 1 && <FormField label="归属门店">
      {field => <SelectInput {...field} name="store" value={props.store} onValueChange={props.setStore}
        disabled={props.saving} options={[{ value: 'DEFAULT', label: '跟随设备所属门店' },
          ...props.stores.map(s => ({ value: s.id, label: s.name }))]} />}
    </FormField>}
  </>;
}

function SlotActions({ bridge, slot, connected, health }: {
  bridge: LingshuDesktopBridge; slot: Slot; connected: boolean; health: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const login = health === 'LOGIN_EXPIRED';
  async function run(remove: boolean) {
    setError('');
    setPending(true);
    try {
      const result = await (remove ? bridge.deleteSlot(slot.slotId) : bridge.openSlot(slot.slotId));
      if (!result.ok) setError(remove ? '删除失败，请重试。' : '浏览器未能打开，请重试。');
    } catch (err) {
      setError(formatDesktopError(err, remove ? '删除账号失败，请重试。' : '浏览器未能打开，请重试。'));
    } finally {
      setPending(false);
    }
  }
  return <div className="flex shrink-0 flex-col items-end gap-1">
    <div className="flex items-center gap-1">
      <Button size="sm" variant={login ? 'primary' : 'text'} loading={pending} onClick={() => void run(false)}>
        <DesktopIcon name="open" />{login ? '去登录' : '打开浏览器'}
      </Button>
      <DesktopRemoveMenu name={slot.accountLabel} action="删除账号" title="删除平台账号？"
        description="将从云端移除这个账号，释放一个账号名额。" disabled={!connected || pending}
        onConfirm={() => void run(true)} />
    </div>
    {error && <Text role="alert" tone="danger" size="label" className="max-w-44">{error}</Text>}
  </div>;
}

function AccountRow({ slot, health, store, bridge, connected, active }: {
  active: boolean; slot: Slot; health: string; store?: string; bridge: LingshuDesktopBridge; connected: boolean;
}) {
  const platform = DesktopPlatformSchema.safeParse(slot.platform);
  const detail = [platform.success ? DESKTOP_PLATFORM_LABELS[platform.data] : '其他平台',
    DESKTOP_PURPOSE_LABELS[slot.purpose], store].filter(Boolean).join(' · ');
  return <li className="flex items-center gap-3 py-3">
    <DesktopPlatformMark platform={slot.platform} />
    <div className="min-w-0 flex-1 space-y-1">
      <div className="flex items-center gap-2">
        <Text size="body" weight="semibold" truncate title={slot.accountLabel}>{slot.accountLabel}</Text>
        <Tag tone={tones[health] ?? 'gray'} dot className="shrink-0">{DESKTOP_HEALTH_LABELS[health] ?? '待检测'}</Tag>
      </div>
      <Text as="p" size="label" tone="subtle" truncate title={detail}>{detail}</Text>
    </div>
    {!active && health !== 'BUSY' &&
      <SlotActions {...{ bridge, slot, connected, health }} />}
  </li>;
}

export function DesktopAccounts({ state, bridge }: AccountProps) {
  const [adding, setAdding] = useState(false);
  // 本机任务状态先于云端账号快照更新，避免重复启动同一个浏览器环境。
  const active = new Map(state.activeExecutions.map(task => [task.slotId, task.status]));
  const stores = new Map(state.stores.map(store => [store.id, store.name]));
  const compact = state.slots.length > 1 || !!active.size || !!state.syncQueue?.running || !state.connected;
  return <div className="space-y-5">
    <DesktopAction kind="accounts" compact={compact} title="平台账号" hint="每个账号使用独立的浏览器环境"
      disabled={!state.connected} onAdd={() => setAdding(true)} />
    <section className="space-y-3">
      <div className="flex items-center gap-2">
        <Heading size="section">本机账号</Heading>
        <Text size="label" tone="subtle">{state.slots.length}</Text>
      </div>
      {state.slots.length === 0 ? <Text as="p" tone="muted" size="body">
        还没有平台账号。添加后，打开对应浏览器登录即可。
      </Text> : <Surface as="ul" radius="lg" border="hairline" divided className="px-4">
        {state.slots.map(slot => {
          const task = active.get(slot.slotId);
          const health = task === 'NEED_HUMAN' ? task : task ? 'BUSY' : slot.health;
          return <AccountRow key={slot.slotId} {...{ bridge, slot, health }} active={!!task} connected={state.connected}
            store={stores.size > 1 && slot.storeId ? stores.get(slot.storeId) : undefined} />;
        })}
      </Surface>}
    </section>
    {adding && <AccountForm {...{ state, bridge }} close={() => setAdding(false)} />}
  </div>;
}
