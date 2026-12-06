import { useState } from 'react';
import type { SubscriptionLifecycleJob } from '@lingshu/shared';
import { SUBSCRIPTION_LIFECYCLE_JOB_LIST } from '@lingshu/shared/subscription-views';
import {
  AlertDialog,
  Button,
  InlineCallout,
  Modal,
  RadioGroup,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import { adminBillingApi, type RunLifecycleJobResultDto } from '../../api/billing-api';
import { LIFECYCLE_JOB_META } from './billing-labels';

export interface AdminLifecycleJobsModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** 管理端 4 类受控守护任务手工补偿弹窗（FR-15：二次确认 + 结构化结果摘要） */
export function AdminLifecycleJobsModal(props: AdminLifecycleJobsModalProps) {
  const [selectedJob, setSelectedJob] = useState<SubscriptionLifecycleJob>('monthly_grant');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [lastResult, setLastResult] = useState<{
    readonly job: SubscriptionLifecycleJob;
    readonly result: RunLifecycleJobResultDto;
  } | null>(null);

  const options = SUBSCRIPTION_LIFECYCLE_JOB_LIST.map((job) => ({
    value: job,
    label: LIFECYCLE_JOB_META[job].label,
    description: LIFECYCLE_JOB_META[job].description,
  }));

  async function handleConfirmRun() {
    if (running) return;
    setRunning(true);
    try {
      const result = await adminBillingApi.runLifecycleJob(selectedJob);
      setLastResult({ job: selectedJob, result });
      setConfirmOpen(false);
      toast.success(`已完成「${LIFECYCLE_JOB_META[selectedJob].label}」执行`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '执行周期任务失败，请稍后重试');
    } finally {
      setRunning(false);
    }
  }

  return (
    <>
      <Modal
        open={props.open}
        onOpenChange={props.onOpenChange}
        title="执行订阅周期守护任务"
        description="所有守护任务均按租户与业务单据幂等执行，适用于人工补偿与运维核验"
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
              关闭
            </Button>
            <Button type="button" variant="primary" onClick={() => setConfirmOpen(true)}>
              下一步：确认执行
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <RadioGroup
            aria-label="选择要执行的周期任务"
            value={selectedJob}
            onValueChange={(v) => setSelectedJob(v as SubscriptionLifecycleJob)}
            options={options}
          />

          {lastResult ? (
            <InlineCallout tone="success">
              <div className="space-y-1">
                <Text size="label" weight="semibold">
                  最近执行结果：{LIFECYCLE_JOB_META[lastResult.job].label}
                </Text>
                <Surface tone="plain" radius="sm" padding="sm">
                  <Text as="pre" size="label" mono className="whitespace-pre-wrap break-all">
                    {JSON.stringify(lastResult.result, null, 2)}
                  </Text>
                </Surface>
              </div>
            </InlineCallout>
          ) : null}
        </div>
      </Modal>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`确认立即执行「${LIFECYCLE_JOB_META[selectedJob].label}」？`}
        description={LIFECYCLE_JOB_META[selectedJob].description}
        confirmLabel="确认执行"
        loading={running}
        onConfirm={() => void handleConfirmRun()}
      />
    </>
  );
}
