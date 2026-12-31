import { describe, expect, it } from 'vitest';
import { PLATFORM_TENANT_ID, type ConnectorId, type TenantContext, type TenantId, type TraceId, type UserId } from '@lingshu/shared';
import type { ConnectorRow } from '@lingshu/db';
import { createSafeLookup } from '../security/ssrf-fetch.js';
import {
  assertSandboxRunAllowed,
  resolveConnectorCircuitTenantId,
  sanitizeAuthConfigForDto,
} from '../services/connector-sandbox.helpers.js';

describe('Feature 898 capability-hub 安全与运行期加固单测', () => {
  it('createSafeLookup 兼容 Node 24 options.all === true 返回 LookupAddress 数组且拦截私网/SSRF', async () => {
    const lookup = createSafeLookup(false, async (host) => {
      if (host === 'public.example.com') {
        return [
          { address: '93.184.216.34', family: 4 },
          { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
        ];
      }
      return [{ address: '::ffff:0:127.0.0.1', family: 6 }];
    });

    const allRes = await new Promise<unknown>((resolve, reject) => {
      lookup('public.example.com', { all: true }, (err, addresses) => {
        if (err) reject(err);
        else resolve(addresses);
      });
    });
    expect(Array.isArray(allRes)).toBe(true);
    expect(allRes).toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ]);

    const singleRes = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      lookup('public.example.com', { all: false }, (err, address, family) => {
        if (err) reject(err);
        else resolve({ address: String(address), family: Number(family) });
      });
    });
    expect(singleRes).toEqual({ address: '93.184.216.34', family: 4 });

    await expect(
      new Promise((resolve, reject) => {
        lookup('ssrf.example.com', { all: true }, (err, addresses) => {
          if (err) reject(err);
          else resolve(addresses);
        });
      }),
    ).rejects.toThrow();
  });

  it('sanitizeAuthConfigForDto 彻底剥离明文与密文 clientSecret 仅保留 hasClientSecret', () => {
    const sanitized = sanitizeAuthConfigForDto({
      clientId: 'cid_1',
      clientSecret: 'plain_secret_xxx',
      encryptedClientSecret: 'v2:k1:iv:tag:ct',
      defaultScopes: ['read'],
    });
    expect(sanitized).toEqual({
      clientId: 'cid_1',
      defaultScopes: ['read'],
      hasClientSecret: true,
    });
    expect('clientSecret' in sanitized).toBe(false);
    expect('encryptedClientSecret' in sanitized).toBe(false);
  });

  it('assertSandboxRunAllowed 拦截平台紧急下线、普通成员真实执行与高危外部写工具审批绕过', () => {
    const operatorCtx: TenantContext = {
      tenantId: 'ten_1' as TenantId,
      userId: 'usr_1' as UserId,
      role: 'store_operator',
      traceId: 'trc_1' as TraceId,
    };
    const ownerCtx: TenantContext = { ...operatorCtx, role: 'tenant_owner' };
    const baseRow = {
      id: 'con_1' as ConnectorId,
      ownerScope: 'PLATFORM',
      status: 'ACTIVE',
    } as unknown as ConnectorRow;
    const writeSnap = {
      rawToolName: 'delete_record',
      displayName: '删除记录',
      isWriteExternal: true,
      hitlLevel: 'L3_STRONG_APPROVAL',
    };

    // 平台下线一律拦截
    expect(() =>
      assertSandboxRunAllowed({
        ctx: ownerCtx,
        row: { ...baseRow, status: 'SUSPENDED_BY_PLATFORM' } as ConnectorRow,
        install: undefined,
        snap: writeSnap as never,
        dryRun: true,
      }),
    ).toThrow(/紧急下线/);

    // 普通成员真实执行被 403 拦截
    expect(() =>
      assertSandboxRunAllowed({
        ctx: operatorCtx,
        row: baseRow,
        install: undefined,
        snap: { ...writeSnap, isWriteExternal: false, hitlLevel: 'L1_AUTO' } as never,
        dryRun: false,
      }),
    ).toThrow(/管理权限/);

    // 老板也不得经沙箱绕过高危外部写工具审批
    expect(() =>
      assertSandboxRunAllowed({
        ctx: ownerCtx,
        row: baseRow,
        install: undefined,
        snap: writeSnap as never,
        dryRun: false,
      }),
    ).toThrow(/审批流/);

    // 平台连接器熔断维度统一为 PLATFORM_TENANT_ID
    expect(resolveConnectorCircuitTenantId(baseRow, 'ten_1' as TenantId)).toBe(PLATFORM_TENANT_ID);
    expect(
      resolveConnectorCircuitTenantId({ ownerScope: 'TENANT' }, 'ten_1' as TenantId),
    ).toBe('ten_1');
  });
});
