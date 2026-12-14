import { CheckCircle2, RefreshCw } from 'lucide-react';
import {
  Button,
  DesktopOfflineChecklist,
  DesktopPairCode,
  Drawer,
  Heading,
  Icon,
  InlineCallout,
  Modal,
  Surface,
  Text,
} from '@lingshu/ui';

export interface DesktopNodeItem {
  readonly id: string;
  readonly name: string;
  readonly storeName: string;
  readonly online: boolean;
  readonly lastSeen: string;
  readonly busySlots: number;
  readonly totalSlots: number;
  readonly slotLabels: readonly string[];
}

export type DesktopBindStep = 'closed' | 'code' | 'confirm' | 'done' | 'full';

const OFFLINE_CHECKS = [
  '确认电脑已开机，未进入睡眠',
  '检查网络能否正常访问',
  '打开桌面执行端，确认已登录当前企业',
] as const;

/** 配对 / 额度弹窗：对齐 desktop.html bind / confirm / connected / full */
export function DesktopBindModal(props: {
  readonly step: DesktopBindStep;
  readonly pendingNode: DesktopNodeItem;
  readonly tenantName: string;
  readonly maxQuota: number;
  readonly onClose: () => void;
  readonly onGoConfirm: () => void;
  readonly onConfirmBind: () => void;
  readonly onInspectNew: () => void;
  readonly onOpenBilling: () => void;
}) {
  const title =
    props.step === 'code'
      ? '连接电脑'
      : props.step === 'confirm'
        ? '确认设备'
        : props.step === 'done'
          ? '连接成功'
          : '设备额度已满';

  return (
    <Modal open={props.step !== 'closed'} onOpenChange={(o) => !o && props.onClose()} title={title} size="md">
      {props.step === 'code' ? (
        <div className="space-y-2 text-center">
          <Text as="p" weight="semibold">在目标电脑打开桌面执行端</Text>
          <Text as="p" size="label" tone="muted">选择「连接企业」，输入下方示例配对码。</Text>
          <DesktopPairCode code="482 619" />
          <Text as="p" size="label" tone="subtle">仅供界面演示，请勿分享真实配对码。</Text>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={props.onClose}>返回</Button>
            <Button type="button" variant="primary" onClick={props.onGoConfirm}>模拟电脑已输入</Button>
          </div>
        </div>
      ) : props.step === 'confirm' ? (
        <div className="space-y-4">
          <Text as="p" size="label" tone="muted">请核对发起连接的电脑，只确认你认识的设备。</Text>
          <Surface tone="plan" radius="lg" padding="md" className="space-y-1">
            <Text as="div" weight="semibold">{props.pendingNode.name}　·　{props.pendingNode.storeName}</Text>
            <Text as="div" size="label" tone="muted">Windows 11　·　{props.tenantName}</Text>
          </Surface>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={props.onClose}>返回</Button>
            <Button type="button" variant="primary" onClick={props.onConfirmBind}>确认连接</Button>
          </div>
        </div>
      ) : props.step === 'done' ? (
        <div className="space-y-4 text-center">
          <div className="flex justify-center">
            <Icon tone="success"><CheckCircle2 className="h-10 w-10" aria-hidden="true" /></Icon>
          </div>
          <Text as="div" weight="semibold">{props.pendingNode.name}已连接</Text>
          <Text as="div" size="label" tone="muted">
            {props.pendingNode.storeName} · {props.pendingNode.totalSlots} 个空闲浏览器槽位
          </Text>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={props.onClose}>返回</Button>
            <Button type="button" variant="primary" onClick={props.onInspectNew}>查看槽位</Button>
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

/** 槽位详情 / 离线排查抽屉：对齐 desktop.html detail / offline */
export function DesktopInspectDrawer(props: {
  readonly node: DesktopNodeItem | null;
  readonly offlineFeedback: string | null;
  readonly onClose: () => void;
  readonly onRetryCheck: () => void;
}) {
  const { node } = props;
  return (
    <Drawer
      open={Boolean(node)}
      onOpenChange={(o) => !o && props.onClose()}
      title={node?.online ? '浏览器槽位' : '离线排查'}
      description={node ? `${node.name} · ${node.storeName}` : undefined}
      size="md"
    >
      {node ? (
        <div className="space-y-4">
          <Surface tone="plan" radius="lg" padding="md" className="space-y-1">
            <Heading level={3} size="section">{node.name} · {node.storeName}</Heading>
            <Text as="p" size="label" tone="muted">
              {node.online ? '在线' : '离线'}　最近在线 {node.lastSeen}
            </Text>
          </Surface>

          {node.online ? (
            <div>
              <div className="mb-1 flex items-center justify-between gap-3">
                <Heading level={4} size="section">浏览器槽位</Heading>
                <Text size="label" tone="muted" mono>{node.busySlots} / {node.totalSlots} 使用中</Text>
              </div>
              {Array.from({ length: node.totalSlots }, (_, idx) => {
                const busy = idx < node.busySlots;
                return (
                  <div key={idx} className="desktop-offline-step flex items-center justify-between gap-3">
                    <Text size="body" mono>环境 0{idx + 1}</Text>
                    <Text as="span" size="body" tone={busy ? 'success' : 'muted'}>
                      {busy ? (node.slotLabels[idx] ?? '任务运行中') : '空闲'}
                    </Text>
                  </div>
                );
              })}
              <div className="flex justify-end gap-2 pt-4">
                <Button type="button" variant="secondary" onClick={props.onClose}>返回</Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <Text as="p" size="body" tone="muted">这台电脑暂时无法接收任务。请在电脑上逐项检查。</Text>
              <DesktopOfflineChecklist steps={[...OFFLINE_CHECKS]} />
              {props.offlineFeedback ? <InlineCallout tone="warn">{props.offlineFeedback}</InlineCallout> : null}
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="secondary" onClick={props.onClose}>返回</Button>
                <Button type="button" variant="primary" onClick={props.onRetryCheck}>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  重新检查
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </Drawer>
  );
}
