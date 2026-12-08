import type {
  DlqBatchReplayResultDto,
  DlqJobDto,
  JobDetailDto,
  JobDlqQueueName,
  JobQueryState,
  JobQueueName,
  JobSchedulerDto,
  JobSummaryDto,
  PagedResult,
  QueueOverviewDto,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface TriggerSchedulerResult {
  readonly jobId: string;
  readonly queueName: JobQueueName;
  readonly jobName: string;
  readonly traceId: string;
}

export interface ReplayDlqResult {
  readonly dlqJobId: string;
  readonly replayedJobId: string;
  readonly targetQueue: JobQueueName;
  readonly traceId: string;
}

const BASE = '/api/v1/admin/jobs';

export const adminJobsApi = {
  listQueues(): Promise<QueueOverviewDto[]> {
    return adminFetch<QueueOverviewDto[]>(`${BASE}/queues`);
  },

  pauseQueue(queueName: JobQueueName): Promise<{ queueName: JobQueueName; paused: boolean }> {
    return adminFetch(`${BASE}/queues/${encodeURIComponent(queueName)}/pause`, {
      method: 'POST',
    });
  },

  resumeQueue(queueName: JobQueueName): Promise<{ queueName: JobQueueName; paused: boolean }> {
    return adminFetch(`${BASE}/queues/${encodeURIComponent(queueName)}/resume`, {
      method: 'POST',
    });
  },

  listSchedulers(): Promise<JobSchedulerDto[]> {
    return adminFetch<JobSchedulerDto[]>(`${BASE}/schedulers`);
  },

  triggerScheduler(
    jobName: string,
    payload: { batchSize?: number; tenantId?: string },
  ): Promise<TriggerSchedulerResult> {
    return adminFetch<TriggerSchedulerResult>(
      `${BASE}/schedulers/${encodeURIComponent(jobName)}/trigger`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  listJobs(
    queueName: JobQueueName,
    query: { state: JobQueryState; page: number; pageSize: number },
  ): Promise<PagedResult<JobSummaryDto>> {
    const params = new URLSearchParams({
      state: query.state,
      page: String(query.page),
      pageSize: String(query.pageSize),
    });
    return adminFetch<PagedResult<JobSummaryDto>>(
      `${BASE}/queues/${encodeURIComponent(queueName)}/jobs?${params.toString()}`,
    );
  },

  getJobDetail(queueName: JobQueueName, jobId: string): Promise<JobDetailDto> {
    return adminFetch<JobDetailDto>(
      `${BASE}/queues/${encodeURIComponent(queueName)}/jobs/${encodeURIComponent(jobId)}`,
    );
  },

  retryJob(
    queueName: JobQueueName,
    jobId: string,
  ): Promise<{ queueName: JobQueueName; jobId: string; retried: boolean }> {
    return adminFetch(
      `${BASE}/queues/${encodeURIComponent(queueName)}/jobs/${encodeURIComponent(jobId)}/retry`,
      { method: 'POST' },
    );
  },

  listDlq(query: {
    sourceQueue: JobQueueName;
    page: number;
    pageSize: number;
  }): Promise<PagedResult<DlqJobDto>> {
    const params = new URLSearchParams({
      sourceQueue: query.sourceQueue,
      page: String(query.page),
      pageSize: String(query.pageSize),
    });
    return adminFetch<PagedResult<DlqJobDto>>(`${BASE}/dlq?${params.toString()}`);
  },

  replayDlqJob(dlqQueueName: JobDlqQueueName, jobId: string): Promise<ReplayDlqResult> {
    return adminFetch<ReplayDlqResult>(
      `${BASE}/dlq/${encodeURIComponent(dlqQueueName)}/${encodeURIComponent(jobId)}/replay`,
      { method: 'POST' },
    );
  },

  replayDlqBatch(
    dlqQueueName: JobDlqQueueName,
    jobIds: readonly string[],
  ): Promise<DlqBatchReplayResultDto> {
    return adminFetch<DlqBatchReplayResultDto>(
      `${BASE}/dlq/${encodeURIComponent(dlqQueueName)}/replay-batch`,
      {
        method: 'POST',
        body: JSON.stringify({ jobIds }),
      },
    );
  },

  deleteDlqJob(
    dlqQueueName: JobDlqQueueName,
    jobId: string,
  ): Promise<{ dlqQueueName: JobDlqQueueName; jobId: string; deleted: boolean }> {
    return adminFetch(
      `${BASE}/dlq/${encodeURIComponent(dlqQueueName)}/${encodeURIComponent(jobId)}`,
      { method: 'DELETE' },
    );
  },
};
