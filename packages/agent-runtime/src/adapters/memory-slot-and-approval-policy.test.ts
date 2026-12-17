import type { TenantAgentMemoryRow } from '@lingshu/db';
import type { StoreId, TenantId, UserId } from '@lingshu/shared';
import { describe, expect, it } from 'vitest';
import { evaluateCanDecideApproval } from './approval-policy.js';
import { formatMemorySlotSummary } from './db-memory-slot.js';

function makeRow(partial: Partial<TenantAgentMemoryRow> & Pick<TenantAgentMemoryRow, 'id' | 'scope' | 'category' | 'memoryKey' | 'content'>): TenantAgentMemoryRow {
  const now = new Date('2026-12-17T00:00:00.000Z');
  return {
    tenantId: 'ten_test',
    storeId: null,
    ownerUserId: null,
    agentCode: null,
    weight: 100,
    trustState: null,
    sourceType: 'MANUAL',
    sourceRefId: null,
    enabled: true,
    createdBy: 'usr_owner',
    updatedBy: 'usr_owner',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

describe('Layer 3 三段式确定性记忆拼接（formatMemorySlotSummary）', () => {
  it('按 经营画像(门店覆写品牌) > 团队规范(含历史非标准PROFILE) > 个人偏好 三段稳定拼接，字节级可复现', () => {
    const rows: TenantAgentMemoryRow[] = [
      makeRow({ id: 'm1', scope: 'TENANT', category: 'PROFILE', memoryKey: 'profile.industry', content: '高端轻医美' }),
      makeRow({ id: 'm2', scope: 'TENANT', category: 'PROFILE', memoryKey: 'profile.priceBand', content: '3000-8000 元' }),
      makeRow({ id: 'm3', scope: 'STORE', storeId: 'sto_xihu', category: 'PROFILE', memoryKey: 'profile.priceBand', content: '5000-12000 元' }),
      makeRow({ id: 'm4', scope: 'TENANT', category: 'PROFILE', memoryKey: 'legacy_brand_story', content: '十年老店专注敏感肌修护' }),
      makeRow({ id: 'm5', scope: 'TENANT', category: 'TABOO', memoryKey: 'no_exaggeration', content: '禁止使用绝对第一等夸张词' }),
      makeRow({ id: 'm6', scope: 'USER', ownerUserId: 'usr_a', category: 'HABIT', memoryKey: 'pref.report', content: '汇报先给结论，最多 3 条' }),
    ];

    const out1 = formatMemorySlotSummary(rows, { currentAgentCode: 'copywriter' });
    const out2 = formatMemorySlotSummary([...rows].reverse(), { currentAgentCode: 'copywriter' });

    expect(out1).toBe(out2);
    expect(out1).toContain('[品牌与门店经营画像]');
    expect(out1).toContain('- 行业与品类：高端轻医美');
    expect(out1).toContain('- 客单价区间：5000-12000 元');
    expect(out1).not.toContain('3000-8000 元');
    expect(out1).toContain('[企业与门店偏好规范]');
    expect(out1).toContain('十年老店专注敏感肌修护');
    expect(out1).toContain('[当前用户工作偏好]');
    expect(out1).toContain('- 汇报先给结论，最多 3 条');
  });

  it('严格遵守 tokenBudget 上限，优先保底经营画像，超预算裁剪尾部个人偏好', () => {
    const rows: TenantAgentMemoryRow[] = [
      makeRow({ id: 'm1', scope: 'TENANT', category: 'PROFILE', memoryKey: 'profile.industry', content: '高端轻医美' }),
      makeRow({ id: 'm2', scope: 'USER', ownerUserId: 'usr_a', category: 'HABIT', memoryKey: 'pref.long', content: '这是一段非常非常长的个人偏好说明'.repeat(40) }),
    ];
    const out = formatMemorySlotSummary(rows, { tokenBudget: 60 });
    expect(out).toContain('[品牌与门店经营画像]');
    expect(out).toContain('高端轻医美');
    expect(out).not.toContain('[当前用户工作偏好]');
  });
});

describe('记忆作用域审批裁决防越权（evaluateCanDecideApproval）', () => {
  const future = new Date(Date.now() + 600_000);

  it('TENANT 级经营画像审批仅允许 tenant_owner 裁决，拦截 store_manager 与 store_operator', () => {
    const row = {
      status: 'PENDING' as const,
      storeId: 'sto_1',
      requestedBy: 'usr_owner',
      requiredPermission: 'agent.config.manage' as const,
      checkpointRef: { memoryScope: 'TENANT', targetStoreId: null },
      expiresAt: future,
    };
    expect(
      evaluateCanDecideApproval({ userId: 'usr_owner' as UserId, role: 'tenant_owner', storeId: 'sto_1' as StoreId }, row).canDecide,
    ).toBe(true);
    expect(
      evaluateCanDecideApproval({ userId: 'usr_mgr' as UserId, role: 'store_manager', storeId: 'sto_1' as StoreId }, row).canDecide,
    ).toBe(false);
    expect(
      evaluateCanDecideApproval({ userId: 'usr_op' as UserId, role: 'store_operator', storeId: 'sto_1' as StoreId }, row).canDecide,
    ).toBe(false);
  });

  it('STORE 级经营画像审批允许本店店长与老板，拦截他店店长', () => {
    const row = {
      status: 'PENDING' as const,
      storeId: 'sto_1',
      requestedBy: 'usr_mgr_1',
      requiredPermission: 'agent.config.manage' as const,
      checkpointRef: { memoryScope: 'STORE', targetStoreId: 'sto_1' },
      expiresAt: future,
    };
    expect(
      evaluateCanDecideApproval({ userId: 'usr_mgr_1' as UserId, role: 'store_manager', storeId: 'sto_1' as StoreId }, row).canDecide,
    ).toBe(true);
    expect(
      evaluateCanDecideApproval({ userId: 'usr_mgr_2' as UserId, role: 'store_manager', storeId: 'sto_2' as StoreId }, row).canDecide,
    ).toBe(false);
    expect(
      evaluateCanDecideApproval({ userId: 'usr_owner' as UserId, role: 'tenant_owner', storeId: 'sto_2' as StoreId }, row).canDecide,
    ).toBe(true);
  });
});
