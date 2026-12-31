import { describe, expect, it } from 'vitest';
import {
  isCloudMetadataOrLinkLocalIp,
  isLoopbackIpAddress,
  isPrivateOrReservedIpAddress,
} from './ssrf-ip.js';
import {
  decryptCredentialPayload,
  encryptCredentialPayload,
  resolveCredentialKeyRing,
} from './credential-cipher.js';
import { resolveEffectiveSkills, type SkillResolvableLike } from '../skill-resolution.js';

describe('Feature 898 @lingshu/shared 安全与技能真源单测', () => {
  it('拦截 IPv6 十六进制映射、SIIT、NAT64、IPv4-compatible 及非压缩环回等全部 SSRF 变体', () => {
    // 云元数据（含 Node URL 规范化后的十六进制形式）
    expect(isCloudMetadataOrLinkLocalIp('169.254.169.254')).toBe(true);
    expect(isCloudMetadataOrLinkLocalIp('::ffff:169.254.169.254')).toBe(true);
    expect(isCloudMetadataOrLinkLocalIp('::ffff:a9fe:a9fe')).toBe(true);
    expect(isCloudMetadataOrLinkLocalIp('::ffff:0:169.254.169.254')).toBe(true);
    expect(isCloudMetadataOrLinkLocalIp('64:ff9b::169.254.169.254')).toBe(true);
    expect(isCloudMetadataOrLinkLocalIp('fe80::1')).toBe(true);
    expect(isCloudMetadataOrLinkLocalIp('8.8.8.8')).toBe(false);

    // 私网与保留地址
    expect(isPrivateOrReservedIpAddress('::ffff:0:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIpAddress('::ffff:0:7f00:1')).toBe(true);
    expect(isPrivateOrReservedIpAddress('64:ff9b::10.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIpAddress('64:ff9b:1::1')).toBe(true);
    expect(isPrivateOrReservedIpAddress('::127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIpAddress('::7f00:1')).toBe(true);
    expect(isPrivateOrReservedIpAddress('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isPrivateOrReservedIpAddress('fec0::1')).toBe(true);
    expect(isPrivateOrReservedIpAddress('1.2.3.4::1')).toBe(true); // 非法 IPv6 Fail-Close
    expect(isPrivateOrReservedIpAddress('8.8.8.8')).toBe(false);
    expect(isPrivateOrReservedIpAddress('2606:4700:4700::1111')).toBe(false);

    expect(isLoopbackIpAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackIpAddress('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isLoopbackIpAddress('8.8.8.8')).toBe(false);
  });

  it('credential-cipher 支持 v2 AAD 绑定、防跨租户密文替换，并兼容 v1 存量密文与非 dev/test Fail-Fast', () => {
    const keyRing = { activeVersion: 'k1', keys: { k1: 'test-secret-key-length-at-least-32-chars' } };
    const v1 = encryptCredentialPayload({ secret: 'old' }, keyRing);
    expect(v1.encryptedPayload.startsWith('v1:')).toBe(true);
    expect(decryptCredentialPayload(v1.encryptedPayload, keyRing, 'tenantA:conn1')).toEqual({ secret: 'old' });

    const v2 = encryptCredentialPayload({ secret: 'new' }, keyRing, 'tenantA:conn1');
    expect(v2.encryptedPayload.startsWith('v2:')).toBe(true);
    expect(decryptCredentialPayload(v2.encryptedPayload, keyRing, 'tenantA:conn1')).toEqual({ secret: 'new' });
    expect(() => decryptCredentialPayload(v2.encryptedPayload, keyRing, 'tenantB:conn1')).toThrow();
    expect(() => decryptCredentialPayload(v2.encryptedPayload, keyRing)).toThrow();

    expect(() => resolveCredentialKeyRing({ NODE_ENV: 'staging' })).toThrow();
    expect(() => resolveCredentialKeyRing({ NODE_ENV: 'production' })).toThrow();
    expect(resolveCredentialKeyRing({ NODE_ENV: 'test' }).activeVersion).toBe('k1');
  });

  it('resolveEffectiveSkills 统一停用态跳过、仅 PLATFORM locked 生效与 industryCode 严格匹配', () => {
    const res = resolveEffectiveSkills<SkillResolvableLike>({
      industryCode: 'local_food',
      platformSkills: [
        { scope: 'PLATFORM', skillCode: 's_locked', enabled: true, locked: true },
        { scope: 'PLATFORM', skillCode: 's_disabled_locked', enabled: false, locked: true },
        { scope: 'PLATFORM', skillCode: 's_normal', enabled: true, locked: false },
      ],
      industrySkills: [
        { scope: 'INDUSTRY', skillCode: 's_locked', industryCode: 'local_food', enabled: true, locked: true },
        { scope: 'INDUSTRY', skillCode: 's_ind', industryCode: 'local_food', enabled: true, locked: true },
        { scope: 'INDUSTRY', skillCode: 's_null_ind', industryCode: null, enabled: true },
      ],
      tenantSkills: [
        { scope: 'TENANT', skillCode: 's_normal', enabled: false }, // 停用态租户技能不遮蔽启用态平台技能
        { scope: 'TENANT', skillCode: 's_ind', enabled: true }, // INDUSTRY.locked 不阻止租户覆写
        { scope: 'TENANT', skillCode: 's_disabled_locked', enabled: true }, // 停用态 locked 平台技能不阻止租户覆写
      ],
    });
    const byCode = new Map(res.map((s) => [s.skillCode, s]));
    expect(byCode.get('s_locked')?.scope).toBe('PLATFORM');
    expect(byCode.get('s_normal')?.scope).toBe('PLATFORM');
    expect(byCode.get('s_ind')?.scope).toBe('TENANT');
    expect(byCode.get('s_disabled_locked')?.scope).toBe('TENANT');
    expect(byCode.has('s_null_ind')).toBe(false);
  });
});
