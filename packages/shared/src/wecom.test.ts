import { describe, expect, it } from 'vitest';
import {
  assertWecomTenantConfigPermission,
  buildMerchantDeepLink,
  IdFactory,
  isAllowedMerchantPath,
  matchHandoffTerms,
  renderWelcomeTemplate,
  validateWelcomeTemplate,
  WecomCodeConfirmCardPropsSchema,
  WecomDailyBriefCardPropsSchema,
  WecomOpsConfirmCardPropsSchema,
} from './index.js';
import {
  decryptCredentialPayload,
  encryptCredentialPayload,
  resolveCredentialKeyRing,
} from './security/credential-cipher.js';

describe('Feature 930 T1 shared contracts & helpers', () => {
  it('supports /scrm route whitelist and deep links', () => {
    expect(isAllowedMerchantPath('/scrm')).toBe(true);
    expect(isAllowedMerchantPath('/scrm?tab=hosting')).toBe(true);
    expect(buildMerchantDeepLink('scrm_hosting', { sessionId: 'wsess_123' })).toBe(
      '/scrm?tab=hosting&sessionId=wsess_123',
    );
    expect(buildMerchantDeepLink('scrm_codes')).toBe('/scrm?tab=codes');
    expect(buildMerchantDeepLink('scrm_settings')).toBe('/scrm?tab=settings');
  });

  it('matches handoff terms with NFKC normalization, system-first order, and all matches', () => {
    const matches = matchHandoffTerms('我要找你们老板投诉！还要加急开发票', ['开发票', '加急']);
    expect(matches.map((m) => `${m.layer}:${m.term}`)).toEqual([
      'SYSTEM:找你们老板',
      'SYSTEM:投诉',
      'CUSTOM:开发票',
      'CUSTOM:加急',
    ]);

    expect(matchHandoffTerms('能给个底价吗？').some((m) => m.layer === 'SYSTEM' && m.term === '底价')).toBe(
      true,
    );
    expect(matchHandoffTerms('我要找人工').some((m) => m.layer === 'SYSTEM' && m.term === '找人工')).toBe(
      true,
    );
  });

  it('validates and renders welcome template without recursive interpolation or broken sentences', () => {
    expect(validateWelcomeTemplate('你好{customerName}！送您{promisedOffer}。').valid).toBe(true);
    expect(validateWelcomeTemplate('你好{customerName}，送您{promisedOffer}。').valid).toBe(false);
    expect(validateWelcomeTemplate('你好{unknownVar}').valid).toBe(false);

    const renderedWithOffer = renderWelcomeTemplate(
      '你好{customerName}！欢迎咨询{storeName}。\n预约福利：{promisedOffer}。',
      {
        customerName: '{promisedOffer}张三',
        storeName: '徐汇旗舰店',
        promisedOffer: '免费体验一次',
      },
      true,
    );
    // 单次替换：昵称里的花括号被过滤且不递归解析
    expect(renderedWithOffer).toContain('张三');
    expect(renderedWithOffer).toContain('免费体验一次');

    const renderedWithoutOffer = renderWelcomeTemplate(
      '你好{customerName}！\n预约福利：{promisedOffer}。',
      { customerName: '李四', promisedOffer: null },
      true,
    );
    expect(renderedWithoutOffer).toBe('你好李四！');

    const invalidEntryRendered = renderWelcomeTemplate(
      '你好{customerName}！',
      { customerName: '李四' },
      false,
    );
    expect(invalidEntryRendered).toContain('欢迎咨询');
  });

  it('enforces multi-store tenant_owner only and single-store store_manager allowed', () => {
    expect(() =>
      assertWecomTenantConfigPermission({ role: 'tenant_owner', activeStoreCount: 3 }),
    ).not.toThrow();
    expect(() =>
      assertWecomTenantConfigPermission({ role: 'store_manager', activeStoreCount: 1 }),
    ).not.toThrow();
    expect(() =>
      assertWecomTenantConfigPermission({ role: 'store_manager', activeStoreCount: 2 }),
    ).toThrow();
  });

  it('validates 3 sys_wecom A2UI business card schemas strictly', () => {
    const brief = WecomDailyBriefCardPropsSchema.parse({
      dateLabel: '今日',
      aiHostedCount: 12,
      pendingHumanCount: 2,
      todayLeadsCount: 5,
      topHandoffReason: '客户要求退款',
      deepLinkPath: '/scrm?tab=hosting',
    });
    expect(brief.deepLinkPath).toBe('/scrm?tab=hosting');

    const codeCard = WecomCodeConfirmCardPropsSchema.parse({
      approvalId: IdFactory.hitlApproval(),
      canDecide: true,
      name: '抖音探店活码',
      entryType: 'CONTACT_WAY',
      storeId: IdFactory.store(),
      storeName: '徐汇店',
      sourceChannel: 'DOUYIN',
      kfAccountId: null,
      servicerWecomUserIds: ['zhangsan'],
      targetServicerName: '张三',
      promisedOffer: '到店领小样',
    });
    expect(codeCard.entryType).toBe('CONTACT_WAY');

    const opsCard = WecomOpsConfirmCardPropsSchema.parse({
      approvalId: IdFactory.hitlApproval(),
      canDecide: true,
      opKind: 'ADD_HANDOFF_KEYWORD',
      targetLabel: '新增转人工词',
      keyword: '要发票',
      reasonSummary: '匹配开票咨询转人工',
    });
    expect(opsCard.opKind).toBe('ADD_HANDOFF_KEYWORD');
  });

  it('encrypts and decrypts credentials with key rotation via subpath cipher', () => {
    const ring = resolveCredentialKeyRing({
      CAPABILITY_CREDENTIAL_KEY_RING: JSON.stringify({
        k1: 'secret-key-version-1-very-long',
        k2: 'secret-key-version-2-very-long',
      }),
      CAPABILITY_CREDENTIAL_ACTIVE_KEY_VERSION: 'k2',
    });
    const { encryptedPayload, keyVersion } = encryptCredentialPayload(
      { corpSecret: 'my-secret-123' },
      ring,
    );
    expect(keyVersion).toBe('k2');
    const decrypted = decryptCredentialPayload<{ corpSecret: string }>(encryptedPayload, ring);
    expect(decrypted.corpSecret).toBe('my-secret-123');
  });
});
