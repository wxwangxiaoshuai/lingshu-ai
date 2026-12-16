import { RecoveryTab } from './RecoveryTab';
import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { JOB_QUEUE_LABELS, type JobQueueName, type QueueOverviewDto } from '@lingshu/shared';
import {
  Button,
  InlineCallout,
  PageContainer,
  PageSkeleton,
  SelectInput,
  StatusBadge,
  UnderlineTabs,
  toast,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import { adminJobsApi } from '../../api/jobs-api';
import { useAdminSession } from '../../session/admin-session';
import { DlqTab } from './DlqTab';
import { QueueJobsTab } from './QueueJobsTab';
import { QueueOverviewCards } from './QueueOverviewCards';
import { SchedulersTab } from './SchedulersTab';
import { usePolling, type PollingIntervalMs } from './use-polling';

type JobsTabKey = 'queues' | 'schedulers' | 'dlq' | 'recovery';

const POLL_OPTIONS = [
  { value: '0', label: '自动轮询：关闭' },
  { value: '10000', label: '自动轮询：每 10 秒' },
  { value: '30000', label: '自动轮询：每 30 秒' },
] as const;

export function AdminJobsPage() {
  const session = useAdminSession();
  const canManageJobs = session.permissions.includes('admin.jobs.manage');

  const [queues, setQueues] = useState<readonly QueueOverviewDto[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyQueue, setBusyQueue] = useState<JobQueueName | null>(null);

  const [activeTab, setActiveTab] = useState<JobsTabKey>('queues');
  const [selectedQueue, setSelectedQueue] = useState<JobQueueName>('system_maintenance');
  const [pollMs, setPollMs] = useState<PollingIntervalMs>(0);
  const [refreshTick, setRefreshTick] = useState(0);

  const [cardOverlayOpen, setCardOverlayOpen] = useState(false);
  const [tabOverlayOpen, setTabOverlayOpen] = useState(false);
  const anyOverlayOpen = cardOverlayOpen || tabOverlayOpen;

  const fetchQueues = useCallback(async (silent: boolean) => {
    if (!silent) setRefreshing(true);
    try {
      const list = await adminJobsApi.listQueues();
      setQueues(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载队列状态失败');
      if (!silent) handleAdminApiError(err);
    } finally {
      setInitialLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchQueues(false);
  }, [fetchQueues]);

  const handleRefreshAll = useCallback(async () => {
    await fetchQueues(false);
    setRefreshTick((t) => t + 1);
  }, [fetchQueues]);

  const { isSuspended } = usePolling({
    intervalMs: pollMs,
    paused: anyOverlayOpen,
    onTick: async () => {
      await fetchQueues(true);
      setRefreshTick((t) => t + 1);
    },
  });

  const handlePause = async (queueName: JobQueueName) => {
    setBusyQueue(queueName);
    try {
      await adminJobsApi.pauseQueue(queueName);
      toast.success(`已暂停「${JOB_QUEUE_LABELS[queueName]}」`);
      await fetchQueues(true);
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setBusyQueue(null);
    }
  };

  const handleResume = async (queueName: JobQueueName) => {
    setBusyQueue(queueName);
    try {
      await adminJobsApi.resumeQueue(queueName);
      toast.success(`已恢复「${JOB_QUEUE_LABELS[queueName]}」`);
      await fetchQueues(true);
    } catch (err) {
      handleAdminApiError(err);
    } finally {
      setBusyQueue(null);
    }
  };

  const totalDlq = queues.reduce((sum, q) => sum + q.counts.dlq, 0);

  return (
    <PageContainer
      title="任务与队列"
      description="观测异步任务队列吞吐、手动触发周期守护任务及处理死信队列"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <span aria-live="polite" aria-atomic="true">
            {pollMs > 0 ? (
              <StatusBadge tone={isSuspended ? 'orange' : 'green'}>
                {isSuspended ? '已暂停轮询' : '轮询运行中'}
              </StatusBadge>
            ) : null}
          </span>
          <div className="w-44">
            <SelectInput
              aria-label="自动轮询频率"
              value={String(pollMs)}
              onValueChange={(val) => setPollMs(Number(val) as PollingIntervalMs)}
              options={POLL_OPTIONS}
            />
          </div>
          <Button type="button"
            variant="secondary"
            loading={refreshing}
            onClick={() => void handleRefreshAll()}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            立即刷新
          </Button>
        </div>
      }
    >
      <div className="space-y-6">
        {error ? (
          <InlineCallout tone="error">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>队列概览加载失败：{error}</span>
              <Button type="button" variant="secondary" size="sm" onClick={() => void handleRefreshAll()}>
                重新加载
              </Button>
            </div>
          </InlineCallout>
        ) : null}

        {initialLoading ? (
          <PageSkeleton variant="dashboard" />
        ) : (
          <QueueOverviewCards
            queues={queues}
            canManageJobs={canManageJobs}
            busyQueue={busyQueue}
            onPause={handlePause}
            onResume={handleResume}
            onInspectQueue={(q) => {
              setSelectedQueue(q);
              setActiveTab('queues');
            }}
            onDialogOpenChange={setCardOverlayOpen}
          />
        )}

        <div className="space-y-4">
          <UnderlineTabs
            ariaLabel="任务与队列运维视图"
            value={activeTab}
            onChange={(next) => {
              setActiveTab(next as JobsTabKey);
              setTabOverlayOpen(false);
            }}
            items={[
              { value: 'queues', label: '队列与任务' },
              { value: 'schedulers', label: '定时守护任务' },
              { value: 'recovery', label: '异常待办' },
              {
                value: 'dlq',
                label: totalDlq > 0 ? `死信队列（${totalDlq}）` : '死信队列',
              },
            ]}
          />

          {activeTab === 'queues' ? (
            <QueueJobsTab
              queueName={selectedQueue}
              onQueueChange={setSelectedQueue}
              canManageJobs={canManageJobs}
              refreshTick={refreshTick}
              onMutated={() => fetchQueues(true)}
              onOverlayOpenChange={setTabOverlayOpen}
            />
          ) : null}

          {activeTab === 'schedulers' ? (
            <SchedulersTab
              canManageJobs={canManageJobs}
              refreshTick={refreshTick}
              onTriggered={(queueName) => {
                setSelectedQueue(queueName);
                setActiveTab('queues');
                void handleRefreshAll();
              }}
              onOverlayOpenChange={setTabOverlayOpen}
            />
          ) : null}

          {activeTab === 'recovery' && <RecoveryTab manage={canManageJobs} tick={refreshTick} />}
          {activeTab === 'dlq' ? (
            <DlqTab
              canManageJobs={canManageJobs}
              refreshTick={refreshTick}
              onMutated={() => fetchQueues(true)}
              onOverlayOpenChange={setTabOverlayOpen}
            />
          ) : null}
        </div>
      </div>
    </PageContainer>
  );
}
