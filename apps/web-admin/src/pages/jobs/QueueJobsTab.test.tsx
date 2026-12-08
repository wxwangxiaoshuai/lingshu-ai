import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { JobSummaryDto } from '@lingshu/shared';
import { QueueJobsTab } from './QueueJobsTab';

const { listJobsMock, handleAdminApiErrorMock } = vi.hoisted(() => ({
  listJobsMock: vi.fn(),
  handleAdminApiErrorMock: vi.fn(),
}));

vi.mock('../../api/jobs-api', () => ({
  adminJobsApi: {
    listJobs: listJobsMock,
    getJobDetail: vi.fn(),
    retryJob: vi.fn(),
  },
}));

vi.mock('../../api-client', () => ({
  handleAdminApiError: handleAdminApiErrorMock,
}));

const SAMPLE_JOB: JobSummaryDto = {
  jobId: 'job_001',
  queueName: 'system_maintenance',
  jobName: 'maintenance.billing_expire',
  state: 'failed',
  traceId: 'trace_001',
  tenantId: null,
  idempotencyKey: 'idem_001',
  triggerSource: 'schedule',
  attemptsMade: 3,
  maxAttempts: 3,
  failedReason: '模拟失败原因',
  timestamp: '2026-12-08T10:00:00.000Z',
  processedOn: '2026-12-08T10:00:01.000Z',
  finishedOn: '2026-12-08T10:00:02.000Z',
};

describe('QueueJobsTab 静默轮询行为', () => {
  beforeEach(() => {
    listJobsMock.mockReset();
    handleAdminApiErrorMock.mockReset();
  });

  it('refreshTick 递增时静默刷新不闪烁骨架屏，静默失败时不弹 Toast 且保留现有行', async () => {
    let resolveSecond!: (value: { items: JobSummaryDto[]; pagination: { total: number } }) => void;
    const secondPromise = new Promise<{ items: JobSummaryDto[]; pagination: { total: number } }>(
      (resolve) => {
        resolveSecond = resolve;
      },
    );

    listJobsMock
      .mockResolvedValueOnce({ items: [SAMPLE_JOB], pagination: { total: 1 } })
      .mockReturnValueOnce(secondPromise)
      .mockRejectedValueOnce(new Error('网络瞬时抖动'));

    const { rerender } = render(
      <QueueJobsTab
        queueName="system_maintenance"
        onQueueChange={vi.fn()}
        canManageJobs
        refreshTick={0}
        onMutated={vi.fn().mockResolvedValue(undefined)}
        onOverlayOpenChange={vi.fn()}
      />,
    );

    expect(await screen.findByText('job_001')).toBeTruthy();

    // 触发第一次轮询：请求挂起期间原数据行应保持可见（无骨架屏替换）
    rerender(
      <QueueJobsTab
        queueName="system_maintenance"
        onQueueChange={vi.fn()}
        canManageJobs
        refreshTick={1}
        onMutated={vi.fn().mockResolvedValue(undefined)}
        onOverlayOpenChange={vi.fn()}
      />,
    );

    await waitFor(() => expect(listJobsMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText('job_001')).toBeTruthy();

    resolveSecond({
      items: [{ ...SAMPLE_JOB, jobId: 'job_002' }],
      pagination: { total: 1 },
    });
    expect(await screen.findByText('job_002')).toBeTruthy();

    // 触发第二次轮询并模拟网络失败：保留现有行，不弹 Toast
    rerender(
      <QueueJobsTab
        queueName="system_maintenance"
        onQueueChange={vi.fn()}
        canManageJobs
        refreshTick={2}
        onMutated={vi.fn().mockResolvedValue(undefined)}
        onOverlayOpenChange={vi.fn()}
      />,
    );

    await waitFor(() => expect(listJobsMock).toHaveBeenCalledTimes(3));
    expect(screen.getByText('job_002')).toBeTruthy();
    expect(handleAdminApiErrorMock).not.toHaveBeenCalled();
  });
});
