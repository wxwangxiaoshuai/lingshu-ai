import { describe, expect, it } from 'vitest';
import { IdFactory } from '@lingshu/shared';
import { resolveLockKey } from './index.js';

describe('@lingshu/redis 分布式锁与多租户命名空间', () => {
  it('resolveLockKey 应强制生成租户与系统隔离前缀', () => {
    const tenantId = IdFactory.tenant();
    expect(resolveLockKey({ scope: 'tenant', tenantId, resource: 'kyb:submit' })).toBe(
      `ls:${tenantId}:lock:kyb:submit`,
    );
    expect(resolveLockKey({ scope: 'system', resource: 'cron:reconcile' })).toBe('ls:sys:lock:cron:reconcile');
  });
});
