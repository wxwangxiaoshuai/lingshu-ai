import { describe, expect, it } from 'vitest';
import {
  ApiResult,
  AppError,
  assertPermission,
  CosPaths,
  CursorResult,
  hasAnyPermission,
  hasPermission,
  IdFactory,
  PagedResult,
  PlanCodeSchema,
  RedisKeys,
  SseEvent,
  TenantIdSchema,
  WsMessage,
} from './index.js';

describe('@lingshu/shared 基础协议与静态工厂', () => {
  it('ApiResult.ok 与 ApiResult.fail 应构造标准响应结构', () => {
    const traceId = IdFactory.trace();
    const okRes = ApiResult.ok({ name: '灵枢' }, traceId);
    expect(okRes.ok).toBe(true);
    expect(okRes.data.name).toBe('灵枢');
    expect(okRes.traceId).toBe(traceId);

    const err = AppError.insufficientCredits('积分不足');
    const failRes = ApiResult.fail(err, traceId);
    expect(failRes.ok).toBe(false);
    expect(failRes.error.code).toBe('BILLING_INSUFFICIENT_CREDITS');
    expect(failRes.error.action).toBe('TOPUP_CREDITS');
  });

  it('PagedResult 与 CursorResult 应正确计算分页元信息', () => {
    const page1 = PagedResult.of(['a', 'b'], { page: 1, pageSize: 2, total: 5 });
    expect(page1.pagination.totalPages).toBe(3);
    expect(page1.pagination.hasMore).toBe(true);

    const emptyPage = PagedResult.empty();
    expect(emptyPage.items).toHaveLength(0);
    expect(emptyPage.pagination.hasMore).toBe(false);

    const cursorRes = CursorResult.of([1, 2], 'cur_next');
    expect(cursorRes.hasMore).toBe(true);
    expect(CursorResult.empty().hasMore).toBe(false);
  });

  it('SseEvent 与 WsMessage 应生成标准实时通信帧', () => {
    const evt = SseEvent.textDelta('1-0', '你好');
    expect(SseEvent.format(evt)).toContain('event: text.delta');
    expect(WsMessage.ack('req_1').type).toBe('ack');
  });

  it('RedisKeys 与 CosPaths 应强制多租户命名空间隔离', () => {
    const tenantId = IdFactory.tenant();
    expect(RedisKeys.tenant(tenantId, 'billing', 'hold')).toBe(`ls:${tenantId}:billing:hold`);
    expect(CosPaths.tenantObject(tenantId, 'kyb', 'license.jpg')).toMatch(
      new RegExp(`^tenants/${tenantId}/kyb/\\d{4}/\\d{2}/license\\.jpg$`),
    );
  });

  it('SSOT 枚举 Schema、Branded ID 校验与单/多门店角色权限包应正确收敛', () => {
    expect(PlanCodeSchema.parse('STARTER')).toBe('STARTER');
    expect(() => TenantIdSchema.parse('bad_id')).toThrow();
    expect(TenantIdSchema.parse('tn_demo_01')).toBe('tn_demo_01');

    // 店长可审批发布与管理知识库，但不能修改套餐/认证与管理团队
    expect(hasPermission('store_manager', 'content.publish')).toBe(true);
    expect(hasPermission('store_manager', 'billing.manage')).toBe(false);
    expect(hasPermission('store_manager', 'kyb.submit')).toBe(false);

    // 运营专员不可直接对外发布，必须流转 HITL
    expect(hasPermission('store_operator', 'content.generate')).toBe(true);
    expect(hasPermission('store_operator', 'content.publish')).toBe(false);
    expect(() => assertPermission({ role: 'store_operator' }, 'content.publish')).toThrow('当前账号角色无权执行此操作');
  });

  it('hasAnyPermission 应正确覆盖 4 类角色及空权限列表放行语义', () => {
    expect(hasAnyPermission('store_operator')).toBe(true);
    expect(hasAnyPermission('store_operator', [])).toBe(true);

    expect(hasAnyPermission('platform_admin', ['admin.overview.read', 'admin.audit.read'])).toBe(true);
    expect(hasAnyPermission('platform_admin', ['workspace.chat', 'store.manage'])).toBe(false);

    expect(hasAnyPermission('tenant_owner', ['store.manage', 'team.manage', 'kyb.submit'])).toBe(true);
    expect(hasAnyPermission('tenant_owner', ['admin.overview.read'])).toBe(false);

    expect(hasAnyPermission('store_manager', ['store.manage', 'billing.view'])).toBe(true);
    expect(hasAnyPermission('store_manager', ['store.manage', 'team.manage', 'kyb.submit'])).toBe(false);

    expect(hasAnyPermission('store_operator', ['content.publish', 'lead.handoff'])).toBe(false);
    expect(hasAnyPermission('store_operator', ['content.publish', 'lead.follow'])).toBe(true);
  });
});
