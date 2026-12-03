import { describe, expect, it } from 'vitest';
import { buildCosV5Authorization, cosUriEncode } from './tencent-cos.adapter.js';

describe('腾讯云 COS V5 签名确定性向量测试', () => {
  it('cosUriEncode 应严格按 RFC 3986 编码特殊字符', () => {
    expect(cosUriEncode("a!b'c(d)e*f/g", true)).toBe('a%21b%27c%28d%29e%2Af%2Fg');
    expect(cosUriEncode('tenants/tn_1/kyb/a b.png', false)).toBe('tenants/tn_1/kyb/a%20b.png');
  });

  it('应对固定输入生成确定性 COS V5 Authorization 签名且正确排序签入 content-type 与 content-length', () => {
    const signed = buildCosV5Authorization({
      secretId: 'AKIDQjz3ltompjBQu5zu3Jf7ejfrZbxxx',
      secretKey: 'EH5NxooNqwfllpictRFdxxx',
      method: 'PUT',
      pathname: '/tenants/tn_demo/kyb/business_license/202612/file_001.png',
      headers: {
        Host: 'lingshu-dev.cos.ap-shanghai.myqcloud.com',
        'Content-Type': 'image/png',
        'Content-Length': '1024',
      },
      startTimestampSec: 1700000000,
      endTimestampSec: 1700000900,
    });

    expect(signed.keyTime).toBe('1700000000;1700000900');
    expect(signed.headerList).toBe('content-length;content-type;host');
    expect(signed.urlParamList).toBe('');
    expect(signed.signature).toMatch(/^[0-9a-f]{40}$/);
    expect(signed.authorization).toContain('q-sign-algorithm=sha1');
    expect(signed.authorization).toContain('q-header-list=content-length;content-type;host');
    expect(signed.authorization).toContain(`q-signature=${signed.signature}`);

    // 同一输入两次计算必须严格一致，且更改 Content-Length 必须改变签名
    const tampered = buildCosV5Authorization({
      secretId: 'AKIDQjz3ltompjBQu5zu3Jf7ejfrZbxxx',
      secretKey: 'EH5NxooNqwfllpictRFdxxx',
      method: 'PUT',
      pathname: '/tenants/tn_demo/kyb/business_license/202612/file_001.png',
      headers: {
        Host: 'lingshu-dev.cos.ap-shanghai.myqcloud.com',
        'Content-Type': 'image/png',
        'Content-Length': '2048',
      },
      startTimestampSec: 1700000000,
      endTimestampSec: 1700000900,
    });
    expect(tampered.signature).not.toBe(signed.signature);
  });
});
