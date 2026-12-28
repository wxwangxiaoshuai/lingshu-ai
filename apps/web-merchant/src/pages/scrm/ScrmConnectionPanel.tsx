import { useEffect, useState } from 'react';
import type { WecomProbeResult } from '@lingshu/shared';
import { AlertDialog, Button, Heading, Modal, StatusBadge, Surface, Text, toast } from '@lingshu/ui';
import { scrmApi, type ScrmConnectionSummaryDto } from './scrm.api';

interface ScrmConnectionPanelProps {
  readonly connection: ScrmConnectionSummaryDto | null;
  readonly canManageTenantConfig: boolean;
  readonly kfAccountCount: number;
  readonly maxKfAccounts: number;
  readonly defaultReception: string;
  readonly memberBinding: string;
  readonly probeNonce: number;
  readonly onConnect: () => void;
  readonly onRefresh: () => void;
}

function probeItems(connection: ScrmConnectionSummaryDto | null): WecomProbeResult['items'] {
  const raw = connection?.probeResult;
  if (raw && typeof raw === 'object' && 'items' in raw && Array.isArray(raw.items)) {
    return raw.items as WecomProbeResult['items'];
  }
  return [];
}

/** 企微连接主卡：状态摘要、支持在线重测的分项检测弹窗、更换配置、解除绑定 */
export function ScrmConnectionPanel({
  connection,
  canManageTenantConfig,
  kfAccountCount,
  maxKfAccounts,
  defaultReception,
  memberBinding,
  probeNonce,
  onConnect,
  onRefresh,
}: ScrmConnectionPanelProps) {
  const [probeOpen, setProbeOpen] = useState(false);
  const [reprobing, setReprobing] = useState(false);
  const [liveProbe, setLiveProbe] = useState<WecomProbeResult | null>(null);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const items = liveProbe?.items ?? probeItems(connection);
  const connected = connection?.status === 'ACTIVE';

  useEffect(() => {
    if (probeNonce > 0) setProbeOpen(true);
  }, [probeNonce]);

  const handleReprobe = async () => {
    if (!connection) return;
    setReprobing(true);
    try {
      const res = await scrmApi.reprobeConnection();
      setLiveProbe(res);
      toast.success(res.ok ? '权限检测全部通过，连接正常' : '检测到部分权限缺失，请按提示在企微后台补齐');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重新检测失败');
    } finally {
      setReprobing(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    try {
      await scrmApi.disconnectConnection();
      toast.success('已解除企业微信绑定');
      setDisconnectOpen(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '解绑失败');
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <Surface tone="plan" radius="lg" padding="md">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Heading level={2} size="section">{connection?.corpName ?? '尚未接入企业微信'}</Heading>
          <StatusBadge tone={connected ? 'green' : 'orange'}>
            {connected ? '企微已连接' : connection?.status === 'ERROR' ? '权限缺失' : '未连接'}
          </StatusBadge>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => setProbeOpen(true)}>分项检测</Button>
            {canManageTenantConfig ? (
              <>
                <Button variant="secondary" size="sm" onClick={onConnect}>
                  {connection ? '更换配置' : '立即接入'}
                </Button>
                {connection ? (
                  <Button variant="danger-outline" size="sm" onClick={() => setDisconnectOpen(true)}>
                    解除绑定
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            ['接入方式', connection?.connectMode === 'TEMPLATE_AUTH' ? '代开发授权' : '企业自建应用'],
            ['微信客服', `${kfAccountCount} / ${maxKfAccounts} 个`],
            ['默认接待', defaultReception],
            ['成员绑定', memberBinding],
          ].map(([label, value]) => (
            <div key={label} className="min-w-0">
              <Text size="label" tone="muted">{label}</Text>
              <Text size="body">{value}</Text>
            </div>
          ))}
        </div>
      </div>

      <Modal
        open={probeOpen}
        onOpenChange={setProbeOpen}
        title="企微连接分项检测"
        size="md"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setProbeOpen(false)}>关闭</Button>
            {connection && canManageTenantConfig && (
              <Button variant="primary" loading={reprobing} onClick={() => void handleReprobe()}>
                重新检测
              </Button>
            )}
          </div>
        }
      >
        <div className="flex flex-col gap-2.5">
          {(items.length > 0
            ? items
            : [
                { key: 'contacts', label: '通讯录可见范围', status: 'SKIPPED' },
                { key: 'external_contact', label: '客户联系', status: 'SKIPPED' },
                { key: 'kf_api', label: '微信客服权限', status: 'SKIPPED' },
                { key: 'kf_mutex', label: '会话管理独占权限', status: 'SKIPPED' },
              ]
          ).map((item) => (
            <div key={item.key} className="flex items-center justify-between gap-2">
              <Text size="label">{item.label}</Text>
              <Text size="label" tone={item.status === 'PASS' ? 'success' : item.status === 'SKIPPED' ? 'muted' : 'danger'}>
                {item.status === 'PASS' ? '正常' : item.status === 'SKIPPED' ? '待检测' : '缺少权限'}
              </Text>
            </div>
          ))}
          {connection?.status === 'ERROR' ? (
            <Text size="label" tone="muted">请在企微后台补齐缺失权限后，点击下方「重新检测」即可恢复。</Text>
          ) : null}
        </div>
      </Modal>

      <AlertDialog
        open={disconnectOpen}
        onOpenChange={(open) => {
          if (!open && !disconnecting) setDisconnectOpen(false);
        }}
        title="解除企业微信绑定？"
        description="AI 接待和渠道同步将暂停，历史线索与聊天记录保留。"
        confirmLabel="确认解绑"
        tone="danger"
        loading={disconnecting}
        onConfirm={() => void handleDisconnect()}
      />
    </Surface>
  );
}
