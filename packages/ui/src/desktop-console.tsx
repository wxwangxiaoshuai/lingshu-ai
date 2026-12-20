import { ShieldAlert, Activity, Globe, Monitor, MonitorOff, Pause, ShieldCheck, Store, Users } from 'lucide-react';
import { Button } from './button.js';

const marks: Record<string, string> = { zhihu: '知', xiaohongshu: '小红书', douyin: '♪', wechat_mp: '微' };

export function DesktopPlatformMark({ platform }: { platform: string }) {
  return <span aria-hidden="true" className="desk-mark" data-platform={platform}>
    {marks[platform] ?? <Globe size={18} />}
  </span>;
}

export function DesktopIdentity({ tenant, store, online }: { tenant: string; store: string; online: boolean }) {
  const short = store.startsWith(tenant) ? store.slice(tenant.length).trim().replace(/^（(.+)）$/, '$1') : store;
  return <header className="desk-line">
    <span className="desk-mark"><Store size={20} aria-hidden /></span>
    <div className="min-w-0 flex-1">
      <h1 title={tenant} className="truncate">{tenant}</h1>
      <small className="block truncate" title={store}>{short || '本机'}</small>
    </div>
    <span className="desktop-status" data-online={online || undefined}>{online ? '在线' : '离线'}</span>
  </header>;
}

export function DesktopPrivacy() {
  return <footer className="desk-line desk-foot"><ShieldCheck size={16} aria-hidden />登录凭据仅保存在本机</footer>;
}

interface RunProps {
  paused: boolean;
  connected: boolean;
  running: number;
  needsHuman: boolean;
  pending: boolean;
  onToggle: () => void;
}

export function DesktopRunState({ paused, connected, running, needsHuman, pending, onToggle }: RunProps) {
  // 连接与接单意愿各自独立，暂停时仍需展示尚未结束的任务。
  const Icon = !connected ? MonitorOff : needsHuman ? ShieldAlert : paused ? Pause : Activity;
  const title = !connected ? '正在重连' : needsHuman ? '需要验证' : paused ? '已暂停接单' : running ? '执行中' : '正常运行';
  const hint = paused ? '暂不接收新任务' : !connected ? '请检查本机网络' : needsHuman ? '请在浏览器中完成验证' : running ? `${running} 个任务正在执行` : '等待新任务';
  return <div className="desk-line desk-run" data-warn={paused || !connected || needsHuman || undefined}>
    <span className="desk-mark"><Icon size={24} aria-hidden /></span>
    <div className="flex-1" role="status"><strong>{title}</strong><small className="block">{hint}</small></div>
    <Button size="sm" variant="secondary" loading={pending} onClick={onToggle}>
      {!paused && <Pause size={14} aria-hidden />}{paused ? '恢复接单' : '暂停接单'}
    </Button>
  </div>;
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
