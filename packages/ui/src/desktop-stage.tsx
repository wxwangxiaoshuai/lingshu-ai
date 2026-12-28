import type { ReactNode } from 'react';
import { Monitor } from 'lucide-react';
import { Button } from './button.js';
import { cn } from './utils/cn.js';

export interface DesktopFleetHeroProps {
  readonly boundCount?: number;
  readonly maxQuota?: number;
  readonly onlineCount?: number;
  readonly idleSlots?: number;
  readonly usedSlots?: number;
  readonly maxSlots?: number;
  readonly empty?: boolean;
  readonly kicker?: string;
  readonly title?: string;
  readonly hint?: string;
  readonly icon?: ReactNode;
  readonly actions?: ReactNode;
  readonly className?: string;
}

/** 桌面执行端舰队英雄区：文案 + 网络节点装饰，对齐 desktop.html `.fleet` */
export function DesktopFleetHero({
  boundCount = 0,
  maxQuota = 0,
  onlineCount = 0,
  idleSlots = 0,
  usedSlots,
  maxSlots,
  empty = false,
  kicker,
  title,
  hint,
  icon,
  actions,
  className,
}: DesktopFleetHeroProps) {
  const offlineCount = Math.max(0, boundCount - onlineCount);
  const slotQuotaText =
    typeof usedSlots === 'number' && typeof maxSlots === 'number'
      ? `　/　账号槽位 ${usedSlots}/${maxSlots}`
      : '';
  return (
    <section className={cn('desktop-fleet', className)} aria-label="桌面执行端概览">
      <div className="desktop-fleet-copy">
        <small className="desktop-fleet-kicker" role={kicker ? 'status' : undefined}>
          {kicker ?? `桌面执行端　/　已绑定 ${boundCount} 台，共 {maxQuota} 台${slotQuotaText}`.replace('{maxQuota}', String(maxQuota))}
        </small>
        <h2>
          {title ?? (empty
            ? '连接一台电脑，让数字员工执行本地任务'
            : `${onlineCount} 台在线　·　${offlineCount} 台离线`)}
        </h2>
        <p className="desktop-fleet-hint">
          {hint ?? (empty
            ? '选择工作时间能保持开机、联网的电脑。'
            : `在线设备共有 ${idleSlots} 个空闲浏览器槽位。每个槽位可运行一个独立浏览器环境。`)}
        </p>
        {actions ? <div className="desktop-fleet-actions">{actions}</div> : null}
      </div>
      <DesktopNetworkMark icon={icon} />
    </section>
  );
}

/** 右侧网络节点装饰：旋转方标 + 轨道环 + 状态点 */
export function DesktopNetworkMark({ className, icon }: { readonly className?: string; readonly icon?: ReactNode }) {
  return (
    <div className={cn('desktop-network', className)} aria-hidden="true">
      <i />
      <i />
      <i />
      <strong className="desktop-network-mark">
        {icon ?? <Monitor strokeWidth={1.65} />}
      </strong>
      <em />
      <em />
      <em />
    </div>
  );
}

export interface DesktopDeviceRowData {
  readonly id: string;
  readonly name: string;
  readonly storeName: string;
  readonly online: boolean;
  readonly lastSeen: string;
  readonly busySlots: number;
  readonly totalSlots: number;
}

export interface DesktopDeviceListProps {
  readonly devices: readonly DesktopDeviceRowData[];
  readonly emptyAction?: ReactNode;
  readonly onInspect: (device: DesktopDeviceRowData) => void;
  readonly onUnbind?: (device: DesktopDeviceRowData) => void;
  readonly className?: string;
}

/** 设备列表行：电脑/门店 · 状态 · 槽位条 · 最近在线 · 操作 */
export function DesktopDeviceList({
  devices,
  emptyAction,
  onInspect,
  onUnbind,
  className,
}: DesktopDeviceListProps) {
  if (devices.length === 0) {
    return (
      <div className={cn('desktop-zero', className)}>
        <div>此筛选下暂无设备</div>
        {emptyAction}
      </div>
    );
  }

  return (
    <div className={cn('desktop-device-list', className)} role="table" aria-label="桌面执行端设备列表">
      <div className="desktop-device desktop-device-head" role="row">
        <span role="columnheader">电脑 / 门店</span>
        <span role="columnheader">状态</span>
        <span role="columnheader">平台账号</span>
        <span className="desktop-device-seen" role="columnheader">最近在线</span>
        <span role="columnheader">操作</span>
      </div>
      {devices.map((device) => (
        <div key={device.id} className="desktop-device" role="row">
          <div className="desktop-device-identity" role="cell">
            <i className="desktop-device-mark" aria-hidden="true">
              <Monitor strokeWidth={1.65} />
            </i>
            <div>
              <b>{device.name}</b>
              <small>{device.storeName}</small>
            </div>
          </div>
          <span className="desktop-status" data-online={device.online ? 'true' : undefined} role="cell">
            {device.online ? '在线' : '离线'}
          </span>
          <div className="desktop-slots" role="cell">
            <small>{device.totalSlots} 个{device.online && device.busySlots ? ` · ${device.busySlots} 个执行中` : ''}</small>
          </div>
          <span className="desktop-device-seen" role="cell">{device.lastSeen}</span>
          <div className="flex items-center justify-end gap-2" role="cell">
            <Button type="button" variant="link" size="sm" onClick={() => onInspect(device)}>
              {device.online ? '查看详情' : '排查离线'}
            </Button>
            {onUnbind ? (
              <Button type="button" variant="danger-ghost" size="sm" onClick={() => onUnbind(device)}>
                删除
              </Button>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}

export interface DesktopFirstConnectStep {
  readonly where: string;
  readonly title: string;
  readonly copy: string;
  readonly art: 'app' | 'pin' | 'verify';
  readonly action?: ReactNode;
}

export interface DesktopFirstConnectWalkProps {
  readonly steps: readonly DesktopFirstConnectStep[];
  readonly className?: string;
}

/** 首次连接三步走查，对齐 desktop.html `.walk` */
export function DesktopFirstConnectWalk({ steps, className }: DesktopFirstConnectWalkProps) {
  return (
    <div className={cn('desktop-walk', className)} aria-label="首次连接步骤">
      {steps.map((step, index) => (
        <div key={step.title} className="desktop-walk-stage">
          <div className="desktop-walk-art" aria-hidden="true">
            <DesktopWalkMini kind={step.art} />
          </div>
          <div className="desktop-walk-where">0{index + 1}　{step.where}</div>
          <h3>{step.title}</h3>
          <div className="desktop-walk-copy">{step.copy}</div>
          {step.action ? <div className="desktop-walk-action">{step.action}</div> : null}
        </div>
      ))}
    </div>
  );
}

function DesktopWalkMini({ kind }: { readonly kind: DesktopFirstConnectStep['art'] }) {
  if (kind === 'pin') {
    return (
      <div className="desktop-walk-mini" data-kind="pin">
        <strong>• • • <em>• • •</em></strong>
      </div>
    );
  }
  if (kind === 'verify') {
    return (
      <div className="desktop-walk-mini" data-kind="verify">
        <Monitor strokeWidth={1.65} aria-hidden="true" />
        <span>前台工作站</span>
        <b>✓</b>
      </div>
    );
  }
  return (
    <div className="desktop-walk-mini" data-kind="app">
      <Monitor strokeWidth={1.65} aria-hidden="true" />
      <span>连接企业</span>
    </div>
  );
}

export interface DesktopPairCodeProps {
  readonly code: string;
  readonly className?: string;
}

/** 配对码大号等宽数字，对齐 `.digits` */
export function DesktopPairCode({ code, className }: DesktopPairCodeProps) {
  return (
    <div className={cn('desktop-pair-code', className)} aria-label={`配对码 ${code}`}>
      {code}
    </div>
  );
}

export interface DesktopOfflineChecklistProps {
  readonly steps: readonly string[];
  readonly className?: string;
}

/** 离线排查步骤清单 */
export function DesktopOfflineChecklist({ steps, className }: DesktopOfflineChecklistProps) {
  return (
    <div className={className}>
      {steps.map((text, index) => (
        <div key={text} className="desktop-offline-step">
          0{index + 1}　{text}
        </div>
      ))}
    </div>
  );
}
