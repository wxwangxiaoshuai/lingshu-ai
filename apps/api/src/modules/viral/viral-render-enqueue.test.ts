import { describe, expect, it, vi } from 'vitest';
import type { JobQueuePort, TenantContext, TraceId } from '@lingshu/shared';
import { enqueueViralRenderJob, shouldEnqueueRenderJob } from './viral-render-enqueue.js';

const ctx = { tenantId: 'tn_a', userId: 'usr_a', role: 'tenant_owner' } as unknown as TenantContext;
const job = { jobId: 'vrj_1', storeId: 'sto_1', draftId: 'vdr_1', draftVersion: 3 };

describe('追爆渲染入队补偿（P2-2）', () => {
  it('新建或仍为 QUEUED 的幂等重放需要入队，其余状态不入队', () => {
    expect(shouldEnqueueRenderJob(true, 'QUEUED')).toBe(true);
    expect(shouldEnqueueRenderJob(false, 'QUEUED')).toBe(true);
    for (const s of ['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED']) {
      expect(shouldEnqueueRenderJob(false, s)).toBe(false);
    }
  });

  it('重复调用使用同一稳定 deliveryId 与业务键，使队列层可去重', async () => {
    const enqueue = vi.fn().mockResolvedValue({});
    const queue = { enqueue } as unknown as JobQueuePort;
    await enqueueViralRenderJob(queue, ctx, 't1' as TraceId, job);
    await enqueueViralRenderJob(queue, ctx, 't2' as TraceId, job);
    const [a, b] = enqueue.mock.calls.map((c) => c[2] as { deliveryId: string; idempotencyKey: string });
    expect(a.deliveryId).toBe(b.deliveryId);
    expect(a.idempotencyKey).toBe('viral_render:tn_a:vrj_1');
  });

  it('投递身份冲突视为已入队，其他错误向上抛出', async () => {
    const conflict = Object.assign(new Error('c'), { code: 'JOB_DELIVERY_CONFLICT' });
    await expect(
      enqueueViralRenderJob({ enqueue: vi.fn().mockRejectedValue(conflict) } as unknown as JobQueuePort, ctx, 't' as TraceId, job),
    ).resolves.toBeUndefined();
    await expect(
      enqueueViralRenderJob({ enqueue: vi.fn().mockRejectedValue(new Error('boom')) } as unknown as JobQueuePort, ctx, 't' as TraceId, job),
    ).rejects.toThrow('boom');
  });
});
