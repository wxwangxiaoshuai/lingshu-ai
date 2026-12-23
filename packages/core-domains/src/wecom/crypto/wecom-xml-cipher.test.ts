import { describe, expect, it } from 'vitest';
import {
  decryptWecomMessage,
  encryptWecomMessage,
  extractXmlTag,
  signWecomCallback,
  verifyWecomSignature,
} from './wecom-xml-cipher.js';
import { createWecomMockGateway } from '../adapters/wecom-mock.gateway.js';

describe('T4 WeCom XML cipher & mock gateway', () => {
  const encodingAesKey = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
  const token = 'test_callback_token';
  const corpId = 'ww_test_corp_01';

  it('encrypts, signs, verifies, and decrypts WeCom XML payload and rejects mismatched corpId', () => {
    const xml = '<xml><Event><![CDATA[kf_msg_or_event]]></Event><Token><![CDATA[tok_123]]></Token><OpenKfId><![CDATA[wk_1]]></OpenKfId></xml>';
    const encrypted = encryptWecomMessage({ encodingAesKey, corpId, plaintext: xml });
    const timestamp = '1700000000';
    const nonce = 'nonce_1';
    const sig = signWecomCallback({ token, timestamp, nonce, encrypted });

    expect(verifyWecomSignature({ token, timestamp, nonce, encrypted, msgSignature: sig })).toBe(true);
    expect(verifyWecomSignature({ token, timestamp, nonce, encrypted, msgSignature: 'bad_sig' })).toBe(false);

    const decrypted = decryptWecomMessage({ encodingAesKey, expectedCorpId: corpId, encrypted });
    expect(decrypted).toBe(xml);
    expect(extractXmlTag(decrypted, 'Event')).toBe('kf_msg_or_event');
    expect(extractXmlTag(decrypted, 'Token')).toBe('tok_123');
    expect(extractXmlTag(decrypted, 'OpenKfId')).toBe('wk_1');

    // 跨企业 corpId 不匹配必须拒绝
    expect(() =>
      decryptWecomMessage({ encodingAesKey, expectedCorpId: 'ww_other_corp', encrypted }),
    ).toThrow(/CorpID/);
  });

  it('supports programmable fault injection in WecomMockGateway', async () => {
    const mock = createWecomMockGateway();
    const okProbe = await mock.gateway.probePermissions({
      corpId,
      agentId: 1000001,
      corpSecret: 'sec',
      callbackToken: token,
      encodingAesKey,
    });
    expect(okProbe.ok).toBe(true);

    mock.faults.probeMutexConflict = true;
    const failProbe = await mock.gateway.probePermissions({
      corpId,
      agentId: 1000001,
      corpSecret: 'sec',
      callbackToken: token,
      encodingAesKey,
    });
    expect(failProbe.ok).toBe(false);
    expect(failProbe.items.find((i) => i.key === 'kf_mutex')?.status).toBe('FAIL');
  });
});
