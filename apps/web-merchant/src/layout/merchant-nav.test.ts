import { describe, expect, it } from 'vitest';
import { buildMerchantNav } from './merchant-nav';

const ALL_PATHS = ['/workbench', '/dashboard', '/agents', '/content', '/growth', '/reach', '/crm', '/approvals', '/knowledge', '/settings'];

function paths(result: ReturnType<typeof buildMerchantNav>): string[] {
  const all = [...result.groups, ...(result.footerGroup ? [result.footerGroup] : [])];
  return all.flatMap((g) => g.items.map((i) => i.path));
}

describe('buildMerchantNav：角色 × 权益矩阵（BR-06）', () => {
  it('老板：10 条路由全可达，设置固定在底部，reach 有权益时无锁', () => {
    const r = buildMerchantNav({ role: 'tenant_owner', tenant: { entitlementKeys: ['reach'] }, pendingApprovalCount: 0 });
    expect(paths(r).sort()).toEqual([...ALL_PATHS].sort());
    expect(r.footerGroup?.id).toBe('settings');
    expect(r.groups.map((g) => g.id)).toEqual(['hub', 'growth', 'reach', 'agents']);
    expect(r.groups.flatMap((g) => g.items).find((i) => i.id === 'reach')?.locked).toBe(false);
  });

  it('无 reach 权益：入口保留并带锁标与提示，路径不变', () => {
    const r = buildMerchantNav({ role: 'tenant_owner', tenant: { entitlementKeys: [] }, pendingApprovalCount: 0 });
    const reach = r.groups.flatMap((g) => g.items).find((i) => i.id === 'reach');
    expect(reach).toMatchObject({ path: '/reach', locked: true, lockHint: '需升级套餐开通' });
  });

  it('待审批数：徽标挂在审批中心；>99 显示 99+；为 0 时不显示', () => {
    const withBadge = buildMerchantNav({ role: 'tenant_owner', tenant: { entitlementKeys: [] }, pendingApprovalCount: 3 });
    const agents = withBadge.groups.find((g) => g.id === 'agents');
    expect(agents?.items.find((i) => i.id === 'approvals')?.badge).toBe(3);
    const capped = buildMerchantNav({ role: 'tenant_owner', tenant: { entitlementKeys: [] }, pendingApprovalCount: 120 });
    expect(capped.groups.find((g) => g.id === 'agents')?.items.find((i) => i.id === 'approvals')?.badge).toBe('99+');
    const none = buildMerchantNav({ role: 'tenant_owner', tenant: { entitlementKeys: [] }, pendingApprovalCount: 0 });
    expect(none.groups.flatMap((g) => g.items).every((i) => i.badge === undefined)).toBe(true);
  });

  it('店长：全部一级入口可见；运营：可见审批中心（我发起的审批），无知识库 / 设置，设置底部分组隐藏', () => {
    const manager = buildMerchantNav({ role: 'store_manager', tenant: { entitlementKeys: ['reach'] }, pendingApprovalCount: 0 });
    expect(paths(manager).sort()).toEqual([...ALL_PATHS].sort());

    const operator = buildMerchantNav({ role: 'store_operator', tenant: { entitlementKeys: ['reach'] }, pendingApprovalCount: 0 });
    expect(paths(operator)).toContain('/approvals');
    expect(paths(operator)).not.toContain('/knowledge');
    expect(paths(operator)).not.toContain('/settings');
    expect(operator.footerGroup).toBeUndefined();
    expect(operator.groups.every((g) => g.items.length > 0)).toBe(true);
  });
});
