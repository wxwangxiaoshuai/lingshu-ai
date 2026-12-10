import { describe, expect, it } from 'vitest';
import { MERCHANT_DEV_PORTAL_HOST, resolveDevPortalRedirect } from './dev-portal-host';

describe('商家端开发主机重定向', () => {
  it('把共用回环主机转到 merchant.localhost，并保留端口与路径', () => {
    expect(resolveDevPortalRedirect('localhost:5173', '/login?from=home', MERCHANT_DEV_PORTAL_HOST)).toBe(
      'http://merchant.localhost:5173/login?from=home',
    );
    expect(resolveDevPortalRedirect('127.0.0.1:5173', '/workbench', MERCHANT_DEV_PORTAL_HOST)).toBe(
      'http://merchant.localhost:5173/workbench',
    );
    expect(resolveDevPortalRedirect('[::1]:5173', '/', MERCHANT_DEV_PORTAL_HOST)).toBe(
      'http://merchant.localhost:5173/',
    );
  });

  it('目标主机与非回环主机不重定向，并拒绝协议相对路径', () => {
    expect(resolveDevPortalRedirect('merchant.localhost:5173', '/login', MERCHANT_DEV_PORTAL_HOST)).toBeNull();
    expect(resolveDevPortalRedirect('192.168.1.8:5173', '/login', MERCHANT_DEV_PORTAL_HOST)).toBeNull();
    expect(resolveDevPortalRedirect('localhost:5173', '//evil.example/phish', MERCHANT_DEV_PORTAL_HOST)).toBe(
      'http://merchant.localhost:5173/',
    );
  });
});
