import * as Tabs from '@radix-ui/react-tabs';
import {
  ArrowUpFromLine, Cloud, CloudUpload, Ellipsis, ExternalLink, Folder, FolderOpen,
  Globe, Images, ListChecks, Monitor, MonitorOff, Music2, Pause, Play, Plus, RefreshCw, ShieldCheck,
  Store, Trash2, UserRound, Users,
} from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { AlertDialog } from './alert-dialog.js';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from './dropdown-menu.js';
import { BrandLogo } from './brand-logo.js';
import { Button } from './button.js';

const icons = {
  cloud: Cloud, queue: ListChecks, open: ExternalLink, folder: Folder,
  folderOpen: FolderOpen, more: Ellipsis, add: Plus, sync: RefreshCw, delete: Trash2,
  upload: ArrowUpFromLine,
};

export function DesktopIcon({ name, size = 16 }: { name: keyof typeof icons; size?: number }) {
  const Glyph = icons[name];
  return <Glyph aria-hidden size={size} strokeWidth={1.8} />;
}

export function DesktopRemoveMenu(props: {
  name: string; action: string; title: string; description: string; disabled?: boolean; onConfirm: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [confirm, setConfirm] = useState(false);
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} variant="text" size="icon" aria-label={`更多操作 ${props.name}`}>
          <DesktopIcon name="more" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem tone="danger" disabled={props.disabled} onSelect={() => setConfirm(true)}>
          <DesktopIcon name="delete" />{props.action}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <AlertDialog open={confirm} onOpenChange={setConfirm} returnFocusRef={trigger} tone="danger"
      title={props.title} description={props.description} confirmLabel={props.action}
      onConfirm={() => { setConfirm(false); if (!props.disabled) props.onConfirm(); }}>
      <p className="break-all text-body font-medium">{props.name}</p>
    </AlertDialog>
  </>;
}

const marks: Record<string, ReactNode> = {
  zhihu: '知', xiaohongshu: '小红书', douyin: <Music2 size={20} />, wechat_mp: '微',
};

export function DesktopPlatformMark({ platform }: { platform: string }) {
  return <span aria-hidden="true" className="desk-mark" data-platform={platform}>
    {marks[platform] ?? <Globe size={18} />}
  </span>;
}

export function DesktopIdentity({ tenant, store }: { tenant: string; store: string }) {
  const short = store.startsWith(tenant) ? store.slice(tenant.length).trim().replace(/^（(.+)）$/, '$1') : store;
  return <div className="desk-identity">
    <span className="desk-mark"><Store size={19} strokeWidth={1.8} aria-hidden /></span>
    <div className="min-w-0">
      <h1 title={tenant} className="truncate">{tenant}</h1>
      <small className="block truncate" title={store}>{short || '本机'}</small>
    </div>
  </div>;
}

export function DesktopPrivacy() {
  return <div className="desk-privacy"><ShieldCheck size={15} aria-hidden />登录凭据仅存本机</div>;
}

interface RunProps {
  paused: boolean;
  connected: boolean;
  running: number;
  needsHuman: boolean;
  pending: boolean;
  disabled?: boolean;
  onToggle: () => void;
}

export function DesktopRunState({ paused, connected, running, needsHuman, pending, disabled, onToggle }: RunProps) {
  // 暂停只影响后续接单，已派发任务与人工验证仍显示在内容区。
  const label = !connected ? '离线重连中' : paused ? '已暂停接单' : needsHuman ? '等待验证'
    : running ? `执行中 · ${running} 个任务` : '在线接单中';
  const Glyph = paused ? Play : Pause;
  return <div className="desk-run">
    <span role="status" className="desk-state" data-warn={paused || needsHuman || !connected || undefined}>
      {label}
    </span>
    <Button size="sm" variant="secondary" loading={pending} disabled={disabled} onClick={onToggle}>
      <Glyph size={14} aria-hidden />{paused ? '恢复接单' : '暂停接单'}
    </Button>
  </div>;
}

type Panel = 'assets' | 'accounts';

interface WorkspaceProps {
  value: Panel;
  onChange: (value: Panel) => void;
  accounts: ReactNode;
  assets: ReactNode;
  accountCount: number;
  header: ReactNode;
  capacity: ReactNode;
  queue: ReactNode;
  alerts?: ReactNode;
  dragging?: boolean;
}

/** 侧栏只做视图切换。两页共用设备控制和底部队列，让用户切到账号页也能跟进投递。 */
export function DesktopWorkspace(props: WorkspaceProps) {
  return <Tabs.Root orientation="vertical" className="desk-workspace" value={props.value}
    onValueChange={value => props.onChange(value === 'assets' ? 'assets' : 'accounts')}>
    <aside className="desk-rail">
      <div className="desk-logo"><BrandLogo size="md" /></div>
      <Tabs.List aria-label="桌面助手功能切换" className="desk-nav">
        <Tabs.Trigger value="assets"><Images aria-hidden />素材投递</Tabs.Trigger>
        <Tabs.Trigger value="accounts">
          <UserRound aria-hidden />平台账号
          <span className="num" aria-hidden>{props.accountCount}</span>
        </Tabs.Trigger>
      </Tabs.List>
      <div className="desk-capacity">{props.capacity}</div>
      <DesktopPrivacy />
    </aside>
    <main className="desk-main">
      <header className="desk-header">{props.header}</header>
      <div className="desk-scroll" key={props.value}>
        <div className="desk-body">
          {props.alerts}
          <Tabs.Content value="assets">{props.assets}</Tabs.Content>
          <Tabs.Content value="accounts">{props.accounts}</Tabs.Content>
        </div>
      </div>
      <div className="desk-queue">{props.queue}</div>
    </main>
    {props.dragging && <div role="status" className="desk-drag">
      <CloudUpload aria-hidden size={44} strokeWidth={1.6} />
      <strong>松开即可投递素材</strong>
      <span>支持图片、视频和音频，自动跳过重复素材</span>
    </div>}
  </Tabs.Root>;
}

export function DesktopMetrics({ online, total, used, limit }: {
  online: number; total: number; used: number; limit: number;
}) {
  const items = [
    { icon: Monitor, label: '在线电脑', value: online, unit: '台' },
    { icon: MonitorOff, label: '离线电脑', value: Math.max(0, total - online), unit: '台' },
    { icon: Users, label: '已用账号额度', value: used, unit: `/ ${limit} 个` },
  ];
  return <dl className="desk-metrics" aria-label="桌面执行端概览">
    {items.map(({ icon: Icon, label, value, unit }) => <div key={label}>
      <dt><Icon size={16} aria-hidden />{label}</dt><dd><strong>{value}</strong> {unit}</dd>
    </div>)}
  </dl>;
}
