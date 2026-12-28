import { describe, expect, it } from 'vitest';
import { buildMerchantNav } from './merchant-nav';

const ACTIVE_PATHS = ['/workbench', '/agents', '/reach', '/approvals', '/assets', '/geo', '/viral', '/knowledge', '/crm', '/scrm', '/settings'];
const COMING_SOON_PATHS = ['/dashboard'];

function activePaths(result: ReturnType<typeof buildMerchantNav>): string[] {
  const all = [...result.groups, ...(result.footerGroup ? [result.footerGroup] : [])];
  return all.flatMap((g) => g.items.map((i) => i.path));
}

describe('buildMerchantNav：角色 × 权益矩阵与即将上线收敛（BR-06 / FR-02）', () => {
  it('老板：11 条已上线路由位于主侧栏，未上线路由收敛至 comingSoonItems，设置固定底部', () => {
    const r = buildMerchantNav({ role: 'tenant_owner', tenant: { entitlementKeys: ['reach'] }, pendingApprovalCount: 0 });
    expect(activePaths(r).sort()).toEqual([...ACTIVE_PATHS].sort());
    expect(r.comingSoonItems.map((i) => i.path).sort()).toEqual([...COMING_SOON_PATHS].sort());
    expect(r.footerGroup?.id).toBe('settings');
    expect(r.groups.map((g) => g.id)).toEqual(['workspace', 'tools']);
    expect(r.groups.flatMap((g) => g.items).find((i) => i.id === 'reach')?.locked).toBe(false);
  });

  it('无 reach 权益：入口保留并带锁标与提示，路径不变', () => {
    const r = buildMerchantNav({ role: 'tenant_owner', tenant: { entitlementKeys: [] }, pendingApprovalCount: 0 });
    const reach = r.groups.flatMap((g) => g.items).find((i) => i.id === 'reach');
    expect(reach).toMatchObject({ path: '/reach', locked: true, lockHint: '需升级套餐开通' });
  });

  it('待审批数：徽标挂在审批中心；>99 显示 99+；为 0 时不显示', () => {
    const withBadge = buildMerchantNav({ role: 'tenant_owner', tenant: { entitlementKeys: [] }, pendingApprovalCount: 3 });
    const workspace = withBadge.groups.find((g) => g.id === 'workspace');
    expect(workspace?.items.find((i) => i.id === 'approvals')?.badge).toBe(3);
    const capped = buildMerchantNav({ role: 'tenant_owner', tenant: { entitlementKeys: [] }, pendingApprovalCount: 120 });
    expect(capped.groups.find((g) => g.id === 'workspace')?.items.find((i) => i.id === 'approvals')?.badge).toBe('99+');
    const none = buildMerchantNav({ role: 'tenant_owner', tenant: { entitlementKeys: [] }, pendingApprovalCount: 0 });
    expect(none.groups.flatMap((g) => g.items).every((i) => i.badge === undefined)).toBe(true);
  });

  it('店长：已上线与即将上线均完整可达；运营：无知识库/设置，设置底部分组隐藏，未上线项仍按权限过滤', () => {
    const manager = buildMerchantNav({ role: 'store_manager', tenant: { entitlementKeys: ['reach'] }, pendingApprovalCount: 0 });
    expect(activePaths(manager).sort()).toEqual([...ACTIVE_PATHS].sort());
    expect(manager.comingSoonItems.map((i) => i.path).sort()).toEqual([...COMING_SOON_PATHS].sort());

    const operator = buildMerchantNav({ role: 'store_operator', tenant: { entitlementKeys: ['reach'] }, pendingApprovalCount: 0 });
    expect(activePaths(operator)).toContain('/approvals');
    expect(activePaths(operator)).not.toContain('/knowledge');
    expect(activePaths(operator)).not.toContain('/settings');
    expect(operator.footerGroup).toBeUndefined();
    expect(operator.groups.every((g) => g.items.length > 0)).toBe(true);
  });
});
