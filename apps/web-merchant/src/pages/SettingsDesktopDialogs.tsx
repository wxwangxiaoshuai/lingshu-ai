import { useState } from 'react';
import { CheckCircle2, RefreshCw, Unplug, MonitorOff, Power, Wifi, AppWindow } from 'lucide-react';
import type { DesktopReleaseLatestDto } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  DesktopPlatformMark,
  DesktopPairCode,
  Heading,
  Icon,
  InlineCallout,
  Modal,
  StatusBadge,
  Surface,
  Text,
} from '@lingshu/ui';
import { DesktopDownloadAction } from './DesktopDownloadAction';

export interface DesktopNodeSlotItem {
  readonly id: string;
  readonly platform: string;
  readonly platformLabel: string;
  readonly accountLabel: string;
  readonly purposeLabel: string;
  readonly healthLabel: string;
  readonly healthTone: 'green' | 'orange' | 'red' | 'gray';
}

export interface DesktopNodeItem {
  readonly id: string;
  readonly name: string;
  readonly storeName: string;
  readonly online: boolean;
  readonly lastSeen: string;
  readonly busySlots: number;
  readonly totalSlots: number;
  readonly slotItems: readonly DesktopNodeSlotItem[];
}

export type DesktopBindStep = 'closed' | 'code' | 'confirm' | 'done' | 'full';

const OFFLINE_CHECKS = [
  { icon: Power, title: '唤醒电脑', hint: '确认电脑已开机，并退出睡眠模式。' },
  { icon: Wifi, title: '检查网络', hint: '打开浏览器，确认网页可以正常访问。' },
  { icon: AppWindow, title: '打开桌面执行端', hint: '确认已连接当前企业，并保持应用运行。' },
] as const;

/** 配对 / 额度弹窗 */
export function DesktopBindModal(props: {
  readonly pollError?: boolean;
  readonly step: DesktopBindStep;
  readonly pairCode?: string | null;
  readonly pendingName?: string;
  readonly pendingFingerprint?: string | null;
  readonly confirming?: boolean;
  readonly tenantName?: string;
  readonly maxQuota: number;
  readonly desktopRelease?: DesktopReleaseLatestDto | null;
  readonly onClose: () => void;
  readonly onConfirmBind: () => void;
  readonly onOpenBilling: () => void;
}) {
  const title =
    props.step === 'code'
      ? '绑定新电脑'
      : props.step === 'confirm'
        ? '确认设备'
        : props.step === 'done'
          ? '连接成功'
          : '设备额度已满';

  const formattedCode = props.pairCode
    ? `${props.pairCode.slice(0, 3)} ${props.pairCode.slice(3)}`
    : '------';

  return (
    <Modal open={props.step !== 'closed'} onOpenChange={(o) => !o && !props.confirming && props.onClose()} title={title} size="md">
      {props.step === 'code' ? (
        <div className="space-y-3 text-center">
          <Text as="p" weight="semibold">在目标电脑打开桌面执行端</Text>
          <Text as="p" size="label" tone="muted">请在 5 分钟内输入配对码，再回到这里确认连接。</Text>
          <DesktopPairCode code={formattedCode} />
          {props.pollError && <Text role="status" tone="danger">暂时无法获取配对状态，正在自动重试…</Text>}
          <DesktopDownloadAction release={props.desktopRelease ?? null} variant="inline-guide" />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={props.onClose}>关闭</Button>
          </div>
        </div>
      ) : props.step === 'confirm' ? (
        <div className="space-y-4">
          <Text as="p" size="label" tone="muted">请核对电脑名称，确认两端显示的设备指纹一致。</Text>
          <Surface tone="plan" radius="lg" padding="md" className="space-y-1">
            <Text as="div" weight="semibold">{props.pendingName ?? '新设备'}</Text>
            <Text as="div" size="label" tone="muted">{props.tenantName ?? '当前企业'}</Text>
            {props.pendingFingerprint ? (
              <Text as="div" size="label" tone="muted" mono>设备指纹：{props.pendingFingerprint}</Text>
            ) : null}
          </Surface>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={props.onClose} disabled={props.confirming}>返回</Button>
            <Button type="button" variant="primary" onClick={props.onConfirmBind} loading={props.confirming}>
              确认连接
            </Button>
          </div>
        </div>
      ) : props.step === 'done' ? (
        <div className="space-y-4 text-center">
          <div className="flex justify-center">
            <Icon tone="success"><CheckCircle2 className="h-10 w-10" aria-hidden="true" /></Icon>
          </div>
          <Text as="div" weight="semibold">{props.pendingName ?? '设备'}已连接</Text>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="primary" onClick={props.onClose}>完成</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <Text as="p" size="body" tone="muted">
            当前套餐可连接 {props.maxQuota} 台电脑，已全部使用。离线设备仍占用绑定名额。
          </Text>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={props.onClose}>返回</Button>
            <Button type="button" variant="primary" onClick={props.onOpenBilling}>查看套餐</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** 槽位详情 / 离线排查弹窗（在线与离线态均支持 AlertDialog 二次确认解绑） */
export function DesktopInspectModal(props: {
  readonly node: DesktopNodeItem | null;
  readonly offlineFeedback?: string | null;
  readonly onClose: () => void;
  readonly onRetryCheck?: () => Promise<boolean>;
  readonly onUnbind?: (deviceId: string) => void;
  readonly onDeleteSlot?: (slot: DesktopNodeSlotItem) => void;
}) {
  const { node } = props;
  const [confirmUnbindOpen, setConfirmUnbindOpen] = useState(false);

  const [checking, setChecking] = useState(false);
  const [feedback, setFeedback] = useState('');
  async function recheck() {
    setChecking(true);
    setFeedback('');
    try {
      const ok = await props.onRetryCheck?.();
      setFeedback(ok ? '电脑仍离线，请确认桌面执行端已连接。' : '暂时无法获取状态，请稍后重试。');
    } finally {
      setChecking(false);
    }
  }

  return (
    <>
      <Modal
        open={Boolean(node)}
        onOpenChange={(o) => !o && props.onClose()}
        title={node?.online ? '电脑详情' : '离线排查'}
        description={node?.online ? `${node.name} · ${node.storeName}` : undefined}
        size={node?.online ? 'lg' : 'md'}
        footer={node && <>
          {props.onUnbind && (
            <Button variant="danger-ghost" size="sm" className="mr-auto" onClick={() => setConfirmUnbindOpen(true)}>
              <Unplug size={14} aria-hidden />解绑设备
            </Button>
          )}
          {!node.online && props.onRetryCheck ? (
            <Button variant="primary" loading={checking} onClick={() => void recheck()}>
              <RefreshCw size={15} aria-hidden />重新检查
            </Button>
          ) : <Button variant="secondary" onClick={props.onClose}>关闭</Button>}
        </>}
      >
        {node ? (
          <div>
            {node.online ? (
              <div>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <Heading level={4} size="section">平台账号</Heading>
                  <Text size="label" tone="muted">
                    共 {node.totalSlots} 个{node.busySlots > 0 ? ` · ${node.busySlots} 个执行中` : ''}
                  </Text>
                </div>
                {node.slotItems.length > 0 ? (
                  node.slotItems.map((slot) => (
                    <div key={slot.id} className="desktop-offline-step flex items-center justify-between gap-3">
                      <DesktopPlatformMark platform={slot.platform} /><div className="min-w-0 flex-1">
                        <Text size="body" weight="medium" className="block truncate">
                          {slot.platformLabel} · {slot.accountLabel}
                        </Text>
                        <Text size="label" tone="muted">{slot.purposeLabel}</Text>
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusBadge tone={slot.healthTone}>{slot.healthLabel}</StatusBadge>
                        {props.onDeleteSlot ? (
                          <Button type="button" variant="danger-ghost" size="sm" onClick={() => props.onDeleteSlot!(slot)}>
                            删除
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ))
                ) : (
                  <Text as="p" size="label" tone="muted">还没有平台账号。请在这台电脑上打开桌面执行端，点击「添加账号」。</Text>
                )}
              </div>
            ) : (
              <div className="space-y-5">
                <Surface tone="subtle" radius="lg" className="flex items-center gap-3 px-4 py-3">
                  <Icon tone="muted"><MonitorOff size={22} /></Icon>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Text weight="semibold" className="break-all">{node.name}</Text>
                      <StatusBadge tone="orange">离线</StatusBadge>
                    </div>
                    <Text size="label" tone="muted" className="block break-all">{node.storeName} · 最近在线 {node.lastSeen}</Text>
                  </div>
                </Surface>
                <ol className="space-y-4 px-1" aria-label="离线排查步骤">
                  {OFFLINE_CHECKS.map(({ icon: StepIcon, title, hint }) => (
                    <li key={title} className="flex items-start gap-3">
                      <Icon tone="brand" className="mt-0.5"><StepIcon size={18} /></Icon>
                      <div>
                        <Text weight="medium">{title}</Text>
                        <Text as="p" size="label" tone="muted">{hint}</Text>
                      </div>
                    </li>
                  ))}
                </ol>
                {(props.offlineFeedback || feedback) && <InlineCallout tone="warn" aria-live="polite">
                  {props.offlineFeedback || feedback}
                </InlineCallout>}
              </div>
            )}

          </div>
        ) : null}
      </Modal>

      {node && props.onUnbind ? (
        <AlertDialog
          open={confirmUnbindOpen}
          onOpenChange={setConfirmUnbindOpen}
          title={`确认解绑「${node.name}」？`}
          description="解绑后设备将立即下线，队列中未下发的待领任务会自动取消；执行中的任务将转为人工核实。"
          confirmLabel="确认解绑"
          tone="danger"
          onConfirm={() => {
            setConfirmUnbindOpen(false);
            props.onUnbind!(node.id);
          }}
        />
      ) : null}
    </>
  );
}
