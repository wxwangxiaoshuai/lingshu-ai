import { describe, expect, it } from 'vitest';
import {
  ApiResult,
  AppError,
  CosPaths,
  CursorResult,
  IdFactory,
  PagedResult,
  RedisKeys,
  SseEvent,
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
});
