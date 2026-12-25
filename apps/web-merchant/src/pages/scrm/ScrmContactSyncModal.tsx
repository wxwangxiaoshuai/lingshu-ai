import { useEffect, useState } from 'react';
import { Button, InlineCallout, Modal, StatusBadge, Text, toast } from '@lingshu/ui';
import { formatSyncStatusLabel, scrmNurtureApi, type ScrmContactSyncRunDto } from './scrm-nurture.api';

export interface ScrmContactSyncModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onTriggered?: () => void;
}

/** 存量外部联系人 0 积分合规同步居中弹窗（COPY-201 / COPY-202） */
export function ScrmContactSyncModal(props: ScrmContactSyncModalProps) {
  const [latest, setLatest] = useState<ScrmContactSyncRunDto | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    void scrmNurtureApi.getLatestContactSync().then(setLatest).catch(() => undefined);
  }, [props.open]);

  const handleStart = async () => {
    setSubmitting(true);
    try {
      const run = await scrmNurtureApi.triggerContactSync({});
      setLatest(run);
      toast.success('已启动存量客户合规同步（全程 0 积分）');
      props.onTriggered?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '启动同步失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title="同步企业微信存量客户"
      size="md"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={props.onClose}>关闭</Button>
          <Button
            variant="primary"
            loading={submitting}
            disabled={latest?.status === 'RUNNING'}
            onClick={() => void handleStart()}
          >
            {latest?.status === 'RUNNING' ? '同步进行中' : '开始同步（0 积分）'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <InlineCallout tone="info">
          <Text size="label">
            默认同步企业已授权在职成员名下的存量客户并自动合并去重，单次最多同步 <Text mono weight="semibold">5,000</Text> 人，全程不消耗算力积分。
          </Text>
        </InlineCallout>
        {latest && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <Text size="label" weight="semibold">最近一次同步状态</Text>
              <StatusBadge tone={latest.status === 'COMPLETED' ? 'green' : latest.status === 'CAP_REACHED' ? 'orange' : latest.status === 'FAILED' ? 'red' : 'blue'}>
                {formatSyncStatusLabel(latest.status)}
              </StatusBadge>
            </div>
            <Text size="label" tone="subtle" mono>
              新增 {latest.syncedCount} · 归并 {latest.mergedCount} · 跳过 {latest.skippedCount}
            </Text>
            {latest.status === 'CAP_REACHED' && (
              <Text size="label" tone="warning">
                本次已同步 {latest.syncedCount + latest.mergedCount} 位客户（已达单批 5,000 人上限），可按企业标签分批继续同步其余客户。
              </Text>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
