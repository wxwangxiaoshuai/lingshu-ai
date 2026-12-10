import { describe, expect, it } from 'vitest';
import { ADMIN_DEV_PORTAL_HOST, resolveDevPortalRedirect } from './dev-portal-host';

describe('管理端开发主机重定向', () => {
  it('把共用回环主机转到 admin.localhost，并保留端口与路径', () => {
    expect(resolveDevPortalRedirect('localhost:5174', '/login', ADMIN_DEV_PORTAL_HOST)).toBe(
      'http://admin.localhost:5174/login',
    );
    expect(resolveDevPortalRedirect('127.0.0.1:5174', '/overview', ADMIN_DEV_PORTAL_HOST)).toBe(
      'http://admin.localhost:5174/overview',
    );
  });

  it('目标主机不重定向', () => {
    expect(resolveDevPortalRedirect('admin.localhost:5174', '/overview', ADMIN_DEV_PORTAL_HOST)).toBeNull();
  });
});
