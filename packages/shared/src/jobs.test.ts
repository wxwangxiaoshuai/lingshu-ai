import { describe, expect, it } from 'vitest';
import {
  hasPermission,
  IdFactory,
  JOB_DLQ_QUEUES,
  JOB_DLQ_TO_QUEUE,
  JOB_QUEUE_TO_DLQ,
  JOB_QUEUES,
  JobEnvelopeSchema,
  MAINTENANCE_JOB_DEFINITIONS,
  MAINTENANCE_JOB_NAMES,
} from './index.js';

describe('@lingshu/shared jobs contracts', () => {
  it('所有物理队列名与死信队列名均不含冒号且映射双向一致', () => {
    for (const queueName of Object.values(JOB_QUEUES)) {
      expect(queueName).not.toContain(':');
      const dlqName = JOB_QUEUE_TO_DLQ[queueName];
      expect(dlqName).not.toContain(':');
      expect(JOB_DLQ_TO_QUEUE[dlqName]).toBe(queueName);
    }
    for (const dlqName of Object.values(JOB_DLQ_QUEUES)) {
      expect(dlqName).not.toContain(':');
    }
  });

  it('全部周期守护任务元数据完整且全部采用东八区时区', () => {
    expect(MAINTENANCE_JOB_DEFINITIONS).toHaveLength(Object.keys(MAINTENANCE_JOB_NAMES).length);
    const definedNames = new Set(MAINTENANCE_JOB_DEFINITIONS.map((d) => d.jobName));
    for (const name of Object.values(MAINTENANCE_JOB_NAMES)) {
      expect(definedNames.has(name)).toBe(true);
    }
    for (const def of MAINTENANCE_JOB_DEFINITIONS) {
      expect(def.tz).toBe('Asia/Shanghai');
      expect(def.schedulerId).not.toContain(':');
    }
  });

  it('JobEnvelopeSchema 强制校验 traceId / tenantId / idempotencyKey / deliveryId', () => {
    const validSystem = JobEnvelopeSchema.safeParse({
      traceId: IdFactory.trace(),
      tenantId: 'SYSTEM',
      idempotencyKey: 'sweep_20261206',
      deliveryId: 'dlv_sweep_20261206',
      triggerSource: 'schedule',
      enqueuedAt: new Date().toISOString(),
      payload: {},
    });
    expect(validSystem.success).toBe(true);

    const validTenant = JobEnvelopeSchema.safeParse({
      traceId: IdFactory.trace(),
      tenantId: IdFactory.tenant(),
      idempotencyKey: 'kb_embed_001',
      deliveryId: 'dlv_kb_embed_001',
      triggerSource: 'event',
      enqueuedAt: new Date().toISOString(),
      payload: { docId: 'doc_1' },
    });
    expect(validTenant.success).toBe(true);

    const missingTenant = JobEnvelopeSchema.safeParse({
      traceId: IdFactory.trace(),
      tenantId: '',
      idempotencyKey: 'k1',
      deliveryId: 'dlv_k1',
      triggerSource: 'manual',
      enqueuedAt: new Date().toISOString(),
      payload: {},
    });
    expect(missingTenant.success).toBe(false);
  });

  it('admin.jobs.read / admin.jobs.manage / admin.kb.read / admin.kb.manage 仅授予 platform_admin', () => {
    expect(hasPermission('platform_admin', 'admin.jobs.read')).toBe(true);
    expect(hasPermission('platform_admin', 'admin.jobs.manage')).toBe(true);
    expect(hasPermission('platform_admin', 'admin.kb.read')).toBe(true);
    expect(hasPermission('platform_admin', 'admin.kb.manage')).toBe(true);
    for (const role of ['tenant_owner', 'store_manager', 'store_operator'] as const) {
      expect(hasPermission(role, 'admin.jobs.read')).toBe(false);
      expect(hasPermission(role, 'admin.jobs.manage')).toBe(false);
      expect(hasPermission(role, 'admin.kb.read')).toBe(false);
      expect(hasPermission(role, 'admin.kb.manage')).toBe(false);
    }
  });
});
