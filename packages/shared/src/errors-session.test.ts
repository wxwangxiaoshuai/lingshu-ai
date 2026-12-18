import { describe, expect, it } from 'vitest';
import { shouldEndPortalSession, shouldOpenForbiddenPage } from './errors.js';

describe('门户 401 / 403 去向', () => {
  it('401 回到登录页，密码错误留在表单', () => {
    expect(shouldEndPortalSession(401, 'AUTH_UNAUTHORIZED')).toBe(true);
    expect(shouldEndPortalSession(401, 'AUTH_SESSION_EXPIRED')).toBe(true);
    expect(shouldEndPortalSession(401, undefined)).toBe(true);
    expect(shouldEndPortalSession(401, 'AUTH_INVALID_CREDENTIALS')).toBe(false);
    expect(shouldEndPortalSession(401, 'AUTH_UNAUTHORIZED', true)).toBe(false);
    expect(shouldOpenForbiddenPage(401, 'AUTH_UNAUTHORIZED')).toBe(false);
  });

  it('403 只进入无权限页，不结束登录', () => {
    expect(shouldEndPortalSession(403, 'AUTH_FORBIDDEN')).toBe(false);
    expect(shouldEndPortalSession(403, 'AUTH_ACCOUNT_DISABLED')).toBe(false);
    expect(shouldEndPortalSession(403, undefined)).toBe(false);
    expect(shouldOpenForbiddenPage(403, 'AUTH_FORBIDDEN')).toBe(true);
    expect(shouldOpenForbiddenPage(403, 'AUTH_ACCOUNT_DISABLED')).toBe(true);
    expect(shouldOpenForbiddenPage(403, undefined)).toBe(true);
    expect(shouldOpenForbiddenPage(403, 'AUTH_FORBIDDEN', true)).toBe(false);
  });

  it('认证、冻结、额度与套餐拒绝留在当前页', () => {
    expect(shouldOpenForbiddenPage(403, 'TENANT_UNVERIFIED')).toBe(false);
    expect(shouldOpenForbiddenPage(403, 'STORE_FROZEN')).toBe(false);
    expect(shouldOpenForbiddenPage(403, 'KB_QUOTA_EXCEEDED')).toBe(false);
    expect(shouldOpenForbiddenPage(403, 'TENANT_FROZEN_READONLY')).toBe(false);
    expect(shouldEndPortalSession(500, 'SYS_INTERNAL_ERROR')).toBe(false);
    expect(shouldOpenForbiddenPage(500, 'SYS_INTERNAL_ERROR')).toBe(false);
  });

  it('连接器业务 403 留在当前页，不整页跳无权限', () => {
    expect(shouldOpenForbiddenPage(403, 'CONNECTOR_SSRF_BLOCKED')).toBe(false);
    expect(shouldOpenForbiddenPage(403, 'CONNECTOR_TRANSPORT_FORBIDDEN')).toBe(false);
    expect(shouldOpenForbiddenPage(403, 'CONNECTOR_L3_OVERRIDE_FORBIDDEN')).toBe(false);
    expect(shouldOpenForbiddenPage(403, 'CONNECTOR_PLATFORM_CREDENTIAL_FORBIDDEN')).toBe(false);
    expect(shouldOpenForbiddenPage(403, 'AGENT_SKILL_LOCKED')).toBe(false);
  });
});