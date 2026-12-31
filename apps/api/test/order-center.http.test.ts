import { createCipheriv, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AppError,
  IdFactory,
  type OrderId,
  type PaymentTransactionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createTestAppFixture } from './fixtures/build-test-app.js';
import { loadEnv, type ApiEnv } from '../src/config/env.js';
import { createInMemoryDatabaseState } from './fixtures/in-memory-db.js';
import {
  buildWechatAuthorizationHeader,
  createMockWechatGatewayState,
  createWechatPayAdapters,
  decryptWechatAesGcm,
  formatWechatRfc3339,
  MOCK_WECHAT_SIGNATURE_HEADER,
  MOCK_WECHAT_VALID_SIGNATURE,
  verifyWechatSignature,
} from '@lingshu/core-domains/infra/payment';
import { createLogger } from '@lingshu/shared';
import { hashPassword } from '../src/infra/security/password.js';
import { createInMemoryOrderStore } from './fixtures/stores/order.in-memory.store.js';
import {
  createOrderTimeoutSweepJob,
  OrderSnapshotConflictError,
} from '@lingshu/core-domains/order';
import {
  canRetryFulfillment,
  resolveOrderPaymentStatusAfterRefund,
  shouldAutoResolveFulfillmentOnFullRefund,
  validateChannelAmount,
  validatePriceTriple,
} from '@lingshu/core-domains/order';

const { buildApp, closeApp: closeTestApp, closeRemaining } = createTestAppFixture();
afterEach(closeRemaining);

const BASE_TEST_ENV: ApiEnv = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  COOKIE_SECRET: 'test-cookie-secret-123456',
  SMS_PROVIDER: 'dev',
  SMS_DEV_FIXED_CODE: '123456',
  WECHAT_PAY_MODE: 'mock',
  ORDER_SYNC_THROTTLE_MS: '5000',
});

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first ? (first.split(';')[0] ?? '') : '';
}

async function seedActorsAndLogin() {
  const memDb = createInMemoryDatabaseState();
  const mockWechat = createMockWechatGatewayState();
  const app = await buildApp({
    env: BASE_TEST_ENV,
    inMemoryDb: memDb,
    mockWechatGatewayState: mockWechat,
  });

  const now = new Date();
  const passwordHash = await hashPassword('Abc12345!');

  const tenantA = IdFactory.tenant();
  const storeA = IdFactory.store();
  const ownerA = IdFactory.user();
  const managerA = IdFactory.user();
  const tenantB = IdFactory.tenant();
  const storeB = IdFactory.store();
  const ownerB = IdFactory.user();
  const adminUser = IdFactory.user();

  memDb.tenants.set(tenantA, {
    id: tenantA,
    name: '测试租户 A',
    industry: 'retail',
    status: 'ACTIVE',
    kybStatus: 'UNSUBMITTED',
    isFrozen: false,
    frozenAt: null,
    frozenReason: null,
    entitlementsSnapshot: {},
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  memDb.stores.set(storeA, {
    id: storeA,
    tenantId: tenantA,
    name: '租户 A 总店',
    city: '上海',
    address: '静安区',
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  memDb.users.set(ownerA, {
    id: ownerA,
    tenantId: tenantA,
    storeId: storeA,
    mobile: '13800001001',
    displayName: '主理人 A',
    passwordHash,
    role: 'tenant_owner',
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  });
  memDb.users.set(managerA, {
    id: managerA,
    tenantId: tenantA,
    storeId: storeA,
    mobile: '13800001002',
    displayName: '店长 A',
    passwordHash,
    role: 'store_manager',
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  });

  memDb.tenants.set(tenantB, {
    id: tenantB,
    name: '测试租户 B',
    industry: 'retail',
    status: 'ACTIVE',
    kybStatus: 'UNSUBMITTED',
    isFrozen: false,
    frozenAt: null,
    frozenReason: null,
    entitlementsSnapshot: {},
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  memDb.stores.set(storeB, {
    id: storeB,
    tenantId: tenantB,
    name: '租户 B 总店',
    city: '北京',
    address: '朝阳区',
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  memDb.users.set(ownerB, {
    id: ownerB,
    tenantId: tenantB,
    storeId: storeB,
    mobile: '13800002001',
    displayName: '主理人 B',
    passwordHash,
    role: 'tenant_owner',
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  });

  memDb.users.set(adminUser, {
    id: adminUser,
    tenantId: 'tn_platform' as TenantId,
    storeId: null,
    mobile: '13900009999',
    displayName: '平台管理员',
    passwordHash,
    role: 'platform_admin',
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  });

  const login = async (url: string, mobile: string) => {
    const res = await app.inject({
      method: 'POST',
      url,
      payload: { mobile, password: 'Abc12345!' },
    });
    expect(res.statusCode).toBe(200);
    return extractCookie(res.headers['set-cookie']);
  };

  const ownerACookie = await login('/api/v1/merchant/auth/login/password', '13800001001');
  const managerACookie = await login('/api/v1/merchant/auth/login/password', '13800001002');
  const ownerBCookie = await login('/api/v1/merchant/auth/login/password', '13800002001');
  const adminCookie = await login('/api/v1/admin/auth/login', '13900009999');

  const ownerACtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantA,
    storeId: storeA as StoreId,
    userId: ownerA as UserId,
    role: 'tenant_owner',
  };

  return {
    app,
    memDb,
    mockWechat,
    tenantA,
    tenantB,
    ownerA,
    ownerB,
    ownerACtx,
    ownerACookie,
    managerACookie,
    ownerBCookie,
    adminCookie,
  };
}

describe('994 独立支付与订单中心模块：单元测试与全链路闭环验收', () => {
  it('TC-09 / P2-1：任意 NODE_ENV 下 WECHAT_PAY_MODE=prod 缺 8 项必填配置必须启动 Fail-Fast，生产环境 mock 路由物理 404', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const fullProdWechat: Record<string, string> = {
      WECHAT_PAY_MODE: 'prod',
      WECHAT_PAY_MCH_ID: '1900000109',
      WECHAT_PAY_APP_ID: 'wx1234567890abcdef',
      WECHAT_PAY_SERIAL_NO: '1DDE55AD98ED71D6EDD4A4A16996DE7B47773A8C',
      WECHAT_PAY_PRIVATE_KEY: privateKey,
      WECHAT_PAY_API_V3_KEY: '0123456789abcdef0123456789abcdef',
      WECHAT_PAY_PLATFORM_PUBLIC_KEY: publicKey,
      WECHAT_PAY_NOTIFY_URL: 'https://api.lingshu.ai/api/v1/public/payments/wechat/notify',
      WECHAT_PAY_REFUND_NOTIFY_URL: 'https://api.lingshu.ai/api/v1/public/payments/wechat/refund-notify',
    };

    // 1. 不限 NODE_ENV（test / development / production）均强制校验 8 项
    for (const nodeEnv of ['test', 'development', 'production'] as const) {
      const prodBase: Record<string, string> =
        nodeEnv === 'production'
          ? {
              NODE_ENV: 'production',
              COOKIE_SECRET: 'prod-cookie-secret-must-be-at-least-32-chars!',
              AGENT_INTERNAL_TOKEN: 'test-production-agent-token-32-characters',
              DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
              REDIS_URL: 'redis://localhost:6379',
              CORS_ALLOWED_ORIGINS: 'https://merchant.cyjhub.com,https://admin.cyjhub.com',
              GEO_PUBLIC_BASE_URL: 'https://geo.cyjhub.com',
              WECOM_PUBLIC_MEDIA_BASE_URL: 'https://merchant.cyjhub.com',
              WECOM_SIDEBAR_STATE_SECRET: 'prod-wecom-sidebar-state-secret-at-least-32-chars!',
              WECOM_PUBLIC_MEDIA_SECRET: 'prod-wecom-public-media-secret-at-least-32-chars!',
              SMS_PROVIDER: 'aliyun',
              ALIYUN_SMS_ACCESS_KEY_ID: 'ak',
              ALIYUN_SMS_ACCESS_KEY_SECRET: 'sk',
              ALIYUN_SMS_SIGN_NAME: '灵枢',
              ALIYUN_SMS_TEMPLATE_CODE: 'SMS_1',
              KYB_ID_HASH_SALT: 'prod-kyb-id-hash-salt-123456',
              MODEL_CREDENTIAL_SECRET: 'prod-model-credential-secret-at-least-32-chars!',
            }
          : { NODE_ENV: nodeEnv };

      // 完整 8 项通过
      expect(() => loadEnv({ ...prodBase, ...fullProdWechat })).not.toThrow();

      // 逐项缺失均 fail-fast
      for (const missingKey of Object.keys(fullProdWechat).filter((k) => k !== 'WECHAT_PAY_MODE')) {
        const broken = { ...prodBase, ...fullProdWechat };
        delete broken[missingKey];
        expect(() => loadEnv(broken)).toThrow();
      }

      // APIv3Key 非 32 字节或 URL 非 HTTPS 均 fail-fast
      expect(() =>
        loadEnv({ ...prodBase, ...fullProdWechat, WECHAT_PAY_API_V3_KEY: 'too-short' }),
      ).toThrow();
      expect(() =>
        loadEnv({ ...prodBase, ...fullProdWechat, WECHAT_PAY_NOTIFY_URL: 'http://insecure.example.com/notify' }),
      ).toThrow();
    }

    // 2. NODE_ENV=production 下 /mock-notify 与 /mock-refund-notify 物理 404
    const prodApp = await buildApp({
      env: {
        ...BASE_TEST_ENV,
        NODE_ENV: 'production',
        COOKIE_SECRET: 'prod-cookie-secret-must-be-at-least-32-chars!',
        AGENT_INTERNAL_TOKEN: 'test-production-agent-token-32-characters',
        WECHAT_PAY_MODE: 'mock',
      },
    });
    const mockPayRes = await prodApp.inject({
      method: 'POST',
      url: '/api/v1/public/payments/wechat/mock-notify',
      payload: { outTradeNo: 'pay_1', paidAmountMicros: 10_000 },
    });
    const mockRefundRes = await prodApp.inject({
      method: 'POST',
      url: '/api/v1/public/payments/wechat/mock-refund-notify',
      payload: { outRefundNo: 'rfd_1', status: 'SUCCEEDED' },
    });
    expect(mockPayRes.statusCode).toBe(404);
    expect(mockRefundRes.statusCode).toBe(404);
    await closeTestApp(prodApp);
  });

  it('微信支付 v3 RSA-SHA256 Raw Body 验签（含缩进换行 JSON）与 AEAD_AES_256_GCM 解密应准确无误', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const rawBody = '{\n  "id": "evt_1",\n  "resource": {\n    "algorithm": "AEAD_AES_256_GCM"\n  }\n}';
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = 'nonce_123456';
    const sig = sign('RSA-SHA256', Buffer.from(`${timestamp}\n${nonce}\n${rawBody}\n`, 'utf8'), privateKey).toString(
      'base64',
    );

    expect(
      verifyWechatSignature({ rawBody, timestamp, nonce, signatureBase64: sig, platformPublicKeyPem: publicKey }),
    ).toBe(true);
    // 二次序列化改变空白格式即验签失败，证明必须使用 Raw Body
    expect(
      verifyWechatSignature({
        rawBody: JSON.stringify(JSON.parse(rawBody)),
        timestamp,
        nonce,
        signatureBase64: sig,
        platformPublicKeyPem: publicKey,
      }),
    ).toBe(false);
    // 超过 5 分钟防重放窗口验签失败
    expect(
      verifyWechatSignature({
        rawBody,
        timestamp: String(Number(timestamp) - 400),
        nonce,
        signatureBase64: sig,
        platformPublicKeyPem: publicKey,
      }),
    ).toBe(false);

    // AEAD_AES_256_GCM 加密/解密闭环
    const apiV3Key = '0123456789abcdef0123456789abcdef';
    const gcmNonce = '123456789012';
    const aad = 'transaction';
    const plain = JSON.stringify({ out_trade_no: 'pay_demo_1', amount: { total: 990 } });
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(apiV3Key, 'utf8'), Buffer.from(gcmNonce, 'utf8'));
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    const decrypted = decryptWechatAesGcm({
      ciphertextBase64: encrypted.toString('base64'),
      nonce: gcmNonce,
      associatedData: aad,
      apiV3Key,
    });
    expect(decrypted).toBe(plain);

    const authHeader = buildWechatAuthorizationHeader({
      method: 'POST',
      urlPath: '/v3/pay/transactions/native',
      body: '{"amount":{"total":100}}',
      mchId: '1900000109',
      serialNo: 'SERIAL123',
      privateKeyPem: privateKey,
    });
    expect(authHeader).toContain('WECHATPAY2-SHA256-RSA2048');
    expect(authHeader).toContain('mchid="1900000109"');

    // 纯领域规则
    expect(() => validatePriceTriple(100_000, 20_000, 80_000)).not.toThrow();
    expect(() => validatePriceTriple(100_000, 20_000, 70_000)).toThrow();
    expect(() => validateChannelAmount(10_000, 10_000)).not.toThrow();
    expect(() => validateChannelAmount(10_500, 10_000)).toThrow();
    expect(() => validateChannelAmount(0, 0)).not.toThrow();
    expect(canRetryFulfillment({ paymentStatus: 'PAID', fulfillmentStatus: 'FAILED' })).toBe(true);
    expect(canRetryFulfillment({ paymentStatus: 'REFUNDED', fulfillmentStatus: 'FAILED' })).toBe(false);
    expect(resolveOrderPaymentStatusAfterRefund(100_000, 40_000)).toBe('PARTIAL_REFUNDED');
    expect(resolveOrderPaymentStatusAfterRefund(100_000, 100_000)).toBe('REFUNDED');
    expect(shouldAutoResolveFulfillmentOnFullRefund('CONFLICT', 'REFUNDED')).toBe(true);
    expect(shouldAutoResolveFulfillmentOnFullRefund('SUCCEEDED', 'REFUNDED')).toBe(false);
  });

  it('TC-01 / AC-01（含 P1-2 & P1-3）：业务无关下单、价格三元组、幂等补拉、互斥分组与零元单直通闭环', async () => {
    const { app, mockWechat, ownerACtx } = await seedActorsAndLogin();
    let paidCount = 0;
    let afterCommitCount = 0;
    app.orderCenter.fulfillmentRegistry.register('test_domain', 'TEST_PLAN', {
      async onOrderPaid() {
        paidCount += 1;
        return {
          async afterCommit() {
            afterCommitCount += 1;
          },
        };
      },
    });

    // 1. 未注册业务类型与非法价格三元组/非分整倍金额报错
    await expect(
      app.orderCenter.orderService.createOrder(ownerACtx, {
        bizDomain: 'test_domain',
        bizType: 'UNKNOWN',
        subject: '未知业务',
        originalAmountMicros: 100_000,
        payableAmountMicros: 100_000,
        idempotencyKey: 'idem_bad_1',
      }),
    ).rejects.toMatchObject({ code: 'ORDER_FULFILLMENT_NOT_REGISTERED', httpStatus: 400 });

    await expect(
      app.orderCenter.orderService.createOrder(ownerACtx, {
        bizDomain: 'test_domain',
        bizType: 'TEST_PLAN',
        subject: '三元组不一致',
        originalAmountMicros: 1_000_000,
        discountAmountMicros: 100_000,
        payableAmountMicros: 800_000,
        idempotencyKey: 'idem_bad_2',
      }),
    ).rejects.toMatchObject({ httpStatus: 400 });

    await expect(
      app.orderCenter.orderService.createOrder(ownerACtx, {
        bizDomain: 'test_domain',
        bizType: 'TEST_PLAN',
        subject: '非分整倍',
        originalAmountMicros: 10_500,
        payableAmountMicros: 10_500,
        idempotencyKey: 'idem_bad_3',
        initialChannelCode: 'WECHAT_NATIVE',
      }),
    ).rejects.toMatchObject({ httpStatus: 400 });

    // 2. P1-2：首次预下单失败释放 PENDING 槽位，相同 idempotencyKey 重试自动补拉成功，第三次重放返回快照
    mockWechat.nextPrepayError = AppError.of({
      code: 'PAYMENT_GATEWAY_FAILED',
      httpStatus: 503,
      message: '模拟微信预下单瞬时失败',
      retryable: true,
    });
    await expect(
      app.orderCenter.orderService.createOrder(ownerACtx, {
        bizDomain: 'test_domain',
        bizType: 'TEST_PLAN',
        subject: '预下单重试测试',
        originalAmountMicros: 9_900_000,
        payableAmountMicros: 9_900_000,
        idempotencyKey: 'idem_retry_o1',
        initialChannelCode: 'WECHAT_NATIVE',
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_GATEWAY_FAILED' });

    const retryOk = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'test_domain',
      bizType: 'TEST_PLAN',
      subject: '预下单重试测试',
      originalAmountMicros: 9_900_000,
      payableAmountMicros: 9_900_000,
      idempotencyKey: 'idem_retry_o1',
      initialChannelCode: 'WECHAT_NATIVE',
    });
    expect(retryOk.transaction?.status).toBe('PENDING');
    expect(retryOk.payParams?.codeUrl).toBeTruthy();

    const replay3 = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'test_domain',
      bizType: 'TEST_PLAN',
      subject: '预下单重试测试',
      originalAmountMicros: 9_900_000,
      payableAmountMicros: 9_900_000,
      idempotencyKey: 'idem_retry_o1',
      initialChannelCode: 'WECHAT_NATIVE',
    });
    expect(replay3.order.id).toBe(retryOk.order.id);
    expect(replay3.transaction?.id).toBe(retryOk.transaction?.id);

    // 参数篡改返回 409
    await expect(
      app.orderCenter.orderService.createOrder(ownerACtx, {
        bizDomain: 'test_domain',
        bizType: 'TEST_PLAN',
        subject: '篡改金额',
        originalAmountMicros: 8_800_000,
        payableAmountMicros: 8_800_000,
        idempotencyKey: 'idem_retry_o1',
      }),
    ).rejects.toMatchObject({ code: 'BILLING_IDEMPOTENCY_CONFLICT', httpStatus: 409 });

    // 3. 互斥分组并发下单仅存 1 笔 UNPAID
    const [ex1, ex2] = await Promise.all([
      app.orderCenter.orderService.createOrder(ownerACtx, {
        bizDomain: 'test_domain',
        bizType: 'TEST_PLAN',
        exclusiveGroup: 'sub',
        subject: '互斥单 1',
        originalAmountMicros: 1_000_000,
        payableAmountMicros: 1_000_000,
        idempotencyKey: 'idem_ex_1',
        initialChannelCode: 'WECHAT_NATIVE',
      }),
      app.orderCenter.orderService.createOrder(ownerACtx, {
        bizDomain: 'test_domain',
        bizType: 'TEST_PLAN',
        exclusiveGroup: 'sub',
        subject: '互斥单 2',
        originalAmountMicros: 1_000_000,
        payableAmountMicros: 1_000_000,
        idempotencyKey: 'idem_ex_2',
        initialChannelCode: 'WECHAT_NATIVE',
      }),
    ]);
    const listSub = await app.orderCenter.orderService.listMerchantOrders(ownerACtx, {
      page: 1,
      pageSize: 20,
      paymentStatus: 'UNPAID',
    });
    const unpaidEx = listSub.items.filter((o) => o.exclusiveGroup === 'sub');
    expect(unpaidEx).toHaveLength(1);
    const closedExId = unpaidEx[0]!.id === ex1.order.id ? ex2.order.id : ex1.order.id;
    const closedDetail = await app.orderCenter.orderService.getMerchantOrderDetail(ownerACtx, closedExId);
    expect(closedDetail.order.paymentStatus).toBe('CLOSED');
    expect(closedDetail.order.closeReason).toBe('EXCLUSIVE_SUPERSEDED');

    // 4. P1-3：零元单直通 ZERO_AMOUNT 并履约成功
    const zeroOrder = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'test_domain',
      bizType: 'TEST_PLAN',
      subject: '0 元全额抵扣单',
      originalAmountMicros: 1_000_000,
      discountAmountMicros: 1_000_000,
      payableAmountMicros: 0,
      idempotencyKey: 'idem_zero_o3',
    });
    expect(zeroOrder.order.paymentStatus).toBe('PAID');
    expect(zeroOrder.order.fulfillmentStatus).toBe('SUCCEEDED');
    expect(zeroOrder.transaction?.channelCode).toBe('ZERO_AMOUNT');
    expect(paidCount).toBe(1);
    expect(afterCommitCount).toBe(1);
    await closeTestApp(app);
  });

  it('TC-02 / AC-02：1:N 换渠道支付、幂等凭证重放、签名/金额校验与 10 并发回调幂等履约', async () => {
    const { app, ownerACtx, ownerACookie } = await seedActorsAndLogin();
    let paidCount = 0;
    let afterCommitCount = 0;
    app.orderCenter.fulfillmentRegistry.register('test_domain', 'SUB_99', {
      async onOrderPaid() {
        paidCount += 1;
        return {
          async afterCommit() {
            afterCommitCount += 1;
          },
        };
      },
    });

    const created = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'test_domain',
      bizType: 'SUB_99',
      subject: '9.9 元体验单',
      originalAmountMicros: 9_900_000,
      payableAmountMicros: 9_900_000,
      idempotencyKey: 'idem_ac02_o1',
    });

    // 发起 T1 (WECHAT_NATIVE)
    const pay1Res = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/orders/${created.order.id}/pay`,
      headers: { cookie: ownerACookie },
      payload: { channelCode: 'WECHAT_NATIVE', idempotencyKey: 'pay_t1_key' },
    });
    expect(pay1Res.statusCode).toBe(200);
    const pay1Body = pay1Res.json() as {
      data: { transaction: { id: string; outTradeNo: string }; payParams: { codeUrl: string } };
    };
    expect(pay1Body.data.transaction.outTradeNo.startsWith('pay_')).toBe(true);
    expect(pay1Body.data.transaction.outTradeNo.length).toBeLessThanOrEqual(32);

    // 同 idempotencyKey 重放返回原快照
    const pay1Replay = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/orders/${created.order.id}/pay`,
      headers: { cookie: ownerACookie },
      payload: { channelCode: 'WECHAT_NATIVE', idempotencyKey: 'pay_t1_key' },
    });
    expect(pay1Replay.statusCode).toBe(200);
    expect((pay1Replay.json() as { data: { transaction: { id: string } } }).data.transaction.id).toBe(
      pay1Body.data.transaction.id,
    );

    // 切换 T2 (WECHAT_JSAPI)
    const pay2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/orders/${created.order.id}/pay`,
      headers: { cookie: ownerACookie },
      payload: {
        channelCode: 'WECHAT_JSAPI',
        idempotencyKey: 'pay_t2_key',
        channelParams: { openid: 'ox_mock_openid' },
      },
    });
    expect(pay2Res.statusCode).toBe(200);
    const pay2Tx = (pay2Res.json() as { data: { transaction: { id: string; outTradeNo: string } } }).data.transaction;
    expect(pay2Tx.outTradeNo.length).toBeLessThanOrEqual(32);

    const midDetail = await app.orderCenter.orderService.getMerchantOrderDetail(ownerACtx, created.order.id);
    expect(midDetail.transactions.find((t) => t.id === pay1Body.data.transaction.id)?.status).toBe('CLOSED');
    expect(midDetail.transactions.find((t) => t.id === pay2Tx.id)?.status).toBe('PENDING');

    // 错误签名回调（401）与金额篡改回调（400）均拒绝履约
    const badSigRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/payments/WECHAT/notify',
      headers: { 'content-type': 'application/json', [MOCK_WECHAT_SIGNATURE_HEADER]: 'bad_sig' },
      payload: JSON.stringify({ outTradeNo: pay2Tx.outTradeNo, paidAmountMicros: 9_900_000 }),
    });
    expect(badSigRes.statusCode).toBe(401);

    const badAmtRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/payments/wechat/notify',
      headers: { 'content-type': 'application/json', [MOCK_WECHAT_SIGNATURE_HEADER]: MOCK_WECHAT_VALID_SIGNATURE },
      payload: JSON.stringify({ outTradeNo: pay2Tx.outTradeNo, paidAmountMicros: 9_800_000 }),
    });
    expect(badAmtRes.statusCode).toBe(400);
    expect(paidCount).toBe(0);

    // 10 并发合法回调
    const concurrentResults = await Promise.all(
      Array.from({ length: 10 }, () =>
        app.inject({
          method: 'POST',
          url: '/api/v1/public/payments/wechat/notify',
          headers: {
            'content-type': 'application/json',
            [MOCK_WECHAT_SIGNATURE_HEADER]: MOCK_WECHAT_VALID_SIGNATURE,
          },
          payload: JSON.stringify({
            outTradeNo: pay2Tx.outTradeNo,
            providerTransactionId: `wx_concurrent_${pay2Tx.id}`,
            paidAmountMicros: 9_900_000,
          }),
        }),
      ),
    );
    expect(concurrentResults.every((r) => r.statusCode === 200)).toBe(true);
    expect(paidCount).toBe(1);
    expect(afterCommitCount).toBe(1);

    const finalDetail = await app.orderCenter.orderService.getMerchantOrderDetail(ownerACtx, created.order.id);
    expect(finalDetail.order.paymentStatus).toBe('PAID');
    expect(finalDetail.order.fulfillmentStatus).toBe('SUCCEEDED');
    expect(finalDetail.order.paidTxId).toBe(pay2Tx.id);
    await closeTestApp(app);
  });

  it('TC-03 / AC-03：极端并发双付隔离（DUPLICATE_PAID）与指定双付交易独立原路退款', async () => {
    const { app, ownerACtx, adminCookie } = await seedActorsAndLogin();
    let paidCount = 0;
    let refundHookCount = 0;
    app.orderCenter.fulfillmentRegistry.register('test_domain', 'DUP_TEST', {
      async onOrderPaid() {
        paidCount += 1;
      },
      async onOrderRefunded() {
        refundHookCount += 1;
      },
    });

    const created = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'test_domain',
      bizType: 'DUP_TEST',
      subject: '双付测试单',
      originalAmountMicros: 9_900_000,
      payableAmountMicros: 9_900_000,
      idempotencyKey: 'idem_dup_o1',
      initialChannelCode: 'WECHAT_NATIVE',
    });
    const t1 = created.transaction!;
    const t2Res = await app.orderCenter.orderService.initiatePayment(ownerACtx, {
      orderId: created.order.id,
      channelCode: 'WECHAT_JSAPI',
      idempotencyKey: 'idem_dup_t2',
    });
    const t2 = t2Res.transaction;

    // 同时并发投递 T1 与 T2 的支付成功回调
    const [r1, r2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v1/public/payments/wechat/mock-notify',
        payload: { outTradeNo: t1.outTradeNo, providerTransactionId: 'wx_dup_1', paidAmountMicros: 9_900_000 },
      }),
      app.inject({
        method: 'POST',
        url: '/api/v1/public/payments/wechat/mock-notify',
        payload: { outTradeNo: t2.outTradeNo, providerTransactionId: 'wx_dup_2', paidAmountMicros: 9_900_000 },
      }),
    ]);
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(paidCount).toBe(1);

    // 管理端按 hasDuplicatePaid=true 检索
    const dupListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/orders?hasDuplicatePaid=true',
      headers: { cookie: adminCookie },
    });
    expect(dupListRes.statusCode).toBe(200);
    const dupItems = (dupListRes.json() as { data: { items: Array<{ id: string }> } }).data.items;
    expect(dupItems.some((o) => o.id === created.order.id)).toBe(true);

    const detail = await app.orderCenter.orderService.getAdminOrderDetail(created.order.id);
    const dupTx = detail.transactions.find((t) => t.status === 'DUPLICATE_PAID');
    expect(dupTx).toBeDefined();

    // 针对 DUPLICATE_PAID 交易发起独立原路退款
    const rfdRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${created.order.id}/refunds`,
      headers: { cookie: adminCookie },
      payload: {
        paymentTransactionId: dupTx!.id,
        amountMicros: 9_900_000,
        reason: '退回重复扣款',
        idempotencyKey: 'idem_rfd_dup_1',
      },
    });
    expect(rfdRes.statusCode).toBe(200);
    const refund = (rfdRes.json() as { data: { refund: { id: string; outRefundNo: string; isDuplicatePaymentRefund: boolean } } }).data.refund;
    expect(refund.isDuplicatePaymentRefund).toBe(true);
    expect(refund.outRefundNo.startsWith('rfd_')).toBe(true);
    expect(refund.outRefundNo.length).toBeLessThanOrEqual(32);

    const rfdNotify = await app.inject({
      method: 'POST',
      url: '/api/v1/public/payments/wechat/mock-refund-notify',
      payload: { outRefundNo: refund.outRefundNo, status: 'SUCCEEDED', refundAmountMicros: 9_900_000 },
    });
    expect(rfdNotify.statusCode).toBe(200);

    // 原正常订单保持 PAID/SUCCEEDED 且 refundedAmountMicros === 0，不触发 onOrderRefunded
    const afterDetail = await app.orderCenter.orderService.getAdminOrderDetail(created.order.id);
    expect(afterDetail.order.paymentStatus).toBe('PAID');
    expect(afterDetail.order.fulfillmentStatus).toBe('SUCCEEDED');
    expect(afterDetail.order.refundedAmountMicros).toBe(0);
    expect(afterDetail.refunds[0]?.status).toBe('SUCCEEDED');
    expect(refundHookCount).toBe(0);
    await closeTestApp(app);
  });

  it('TC-04 / AC-04（含 P0-2）：合法延迟回调 vs 真超时/快照冲突、瞬时失败与管理端重试/人工处置/退款收敛闭环', async () => {
    const { app, memDb, ownerACtx, adminCookie } = await seedActorsAndLogin();
    const attempts = new Map<string, number>();

    app.orderCenter.fulfillmentRegistry.register('test_domain', 'STATE_MATRIX', {
      async onOrderPaid({ order }) {
        const mode = String(order.bizPayload.mode ?? 'ok');
        const n = (attempts.get(order.id) ?? 0) + 1;
        attempts.set(order.id, n);
        if (mode === 'conflict') {
          throw new OrderSnapshotConflictError('套餐版本已变更');
        }
        if (mode === 'transient_then_ok' && n === 1) {
          throw AppError.internal('模拟瞬时 DB 连接抖动');
        }
        if (mode === 'transient_then_conflict') {
          if (n === 1) throw AppError.internal('首次瞬时异常');
          throw new OrderSnapshotConflictError('重试时发现快照冲突');
        }
      },
    });

    const makeOrder = async (key: string, mode: string, expiresOffsetMs = 30 * 60_000) => {
      const res = await app.orderCenter.orderService.createOrder(ownerACtx, {
        bizDomain: 'test_domain',
        bizType: 'STATE_MATRIX',
        subject: `状态矩阵-${mode}`,
        originalAmountMicros: 500_000,
        payableAmountMicros: 500_000,
        bizPayload: { mode },
        idempotencyKey: key,
        initialChannelCode: 'WECHAT_NATIVE',
      });
      if (expiresOffsetMs < 0) {
        const rec = memDb.orders.get(res.order.id)!;
        memDb.orders.set(res.order.id, { ...rec, expiresAt: new Date(Date.now() + expiresOffsetMs) });
      }
      return res;
    };

    const o1 = await makeOrder('o_valid_late', 'ok', -60_000);
    const o2 = await makeOrder('o_true_timeout', 'ok', -60_000);
    const o3 = await makeOrder('o_snap_conflict', 'conflict');
    const o4 = await makeOrder('o_transient_ok', 'transient_then_ok');
    const o4b = await makeOrder('o_transient_conflict', 'transient_then_conflict');

    // O1：paidAt <= expiresAt（合法付款延迟回调）-> 正常 PAID/SUCCEEDED
    const o1Expires = memDb.orders.get(o1.order.id)!.expiresAt;
    await app.inject({
      method: 'POST',
      url: '/api/v1/public/payments/wechat/mock-notify',
      payload: {
        outTradeNo: o1.transaction!.outTradeNo,
        paidAmountMicros: 500_000,
        paidAt: new Date(o1Expires.getTime() - 1000).toISOString(),
      },
    });
    expect((await app.orderCenter.orderService.getAdminOrderDetail(o1.order.id)).order.fulfillmentStatus).toBe('SUCCEEDED');

    // O2：paidAt > expiresAt（真超时）-> PAID/CONFLICT
    await app.inject({
      method: 'POST',
      url: '/api/v1/public/payments/wechat/mock-notify',
      payload: {
        outTradeNo: o2.transaction!.outTradeNo,
        paidAmountMicros: 500_000,
        paidAt: new Date().toISOString(),
      },
    });
    expect((await app.orderCenter.orderService.getAdminOrderDetail(o2.order.id)).order.fulfillmentStatus).toBe('CONFLICT');

    // O3：快照冲突 -> PAID/CONFLICT；人工处置 -> MANUAL_RESOLVED
    await app.inject({
      method: 'POST',
      url: '/api/v1/public/payments/wechat/mock-notify',
      payload: { outTradeNo: o3.transaction!.outTradeNo, paidAmountMicros: 500_000 },
    });
    expect((await app.orderCenter.orderService.getAdminOrderDetail(o3.order.id)).order.fulfillmentStatus).toBe('CONFLICT');

    const resolveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o3.order.id}/resolve-conflict`,
      headers: { cookie: adminCookie },
      payload: { resolutionNote: '已人工核查并完成线下补发' },
    });
    expect(resolveRes.statusCode).toBe(200);
    expect((await app.orderCenter.orderService.getAdminOrderDetail(o3.order.id)).order.fulfillmentStatus).toBe(
      'MANUAL_RESOLVED',
    );

    // O4 & O4b：首次失败 -> PAID/FAILED；重试后分别流转 SUCCEEDED 与 CONFLICT
    for (const o of [o4, o4b]) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/public/payments/wechat/mock-notify',
        payload: { outTradeNo: o.transaction!.outTradeNo, paidAmountMicros: 500_000 },
      });
      expect((await app.orderCenter.orderService.getAdminOrderDetail(o.order.id)).order.fulfillmentStatus).toBe('FAILED');
    }

    const retry4 = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o4.order.id}/retry-fulfillment`,
      headers: { cookie: adminCookie },
      payload: { reason: 'DB 恢复后重试' },
    });
    expect(retry4.statusCode).toBe(200);
    expect((await app.orderCenter.orderService.getAdminOrderDetail(o4.order.id)).order.fulfillmentStatus).toBe('SUCCEEDED');

    const retry4b = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o4b.order.id}/retry-fulfillment`,
      headers: { cookie: adminCookie },
      payload: { reason: '重试检测冲突' },
    });
    expect(retry4b.statusCode).toBe(200);
    expect((await app.orderCenter.orderService.getAdminOrderDetail(o4b.order.id)).order.fulfillmentStatus).toBe('CONFLICT');

    // O2（PAID/CONFLICT）全额退款成功 -> 自动收敛 MANUAL_RESOLVED，且严禁再 retry-fulfillment（409）
    const rfdO2 = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o2.order.id}/refunds`,
      headers: { cookie: adminCookie },
      payload: { amountMicros: 500_000, reason: '超时延迟支付全额原路退回', idempotencyKey: 'idem_rfd_o2' },
    });
    const outRefundNoO2 = (rfdO2.json() as { data: { refund: { outRefundNo: string } } }).data.refund.outRefundNo;
    await app.inject({
      method: 'POST',
      url: '/api/v1/public/payments/wechat/mock-refund-notify',
      payload: { outRefundNo: outRefundNoO2, status: 'SUCCEEDED', refundAmountMicros: 500_000 },
    });
    const o2After = (await app.orderCenter.orderService.getAdminOrderDetail(o2.order.id)).order;
    expect(o2After.paymentStatus).toBe('REFUNDED');
    expect(o2After.fulfillmentStatus).toBe('MANUAL_RESOLVED');

    const retryRefunded = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o2.order.id}/retry-fulfillment`,
      headers: { cookie: adminCookie },
      payload: {},
    });
    expect(retryRefunded.statusCode).toBe(409);
    await closeTestApp(app);
  });

  it('TC-05 / AC-05（含 P0-1）：主动查单补单（含节流）、关单/换渠道遇已支付转补单无锁死与超时自动关单治理', async () => {
    const { app, memDb, mockWechat, ownerACtx, ownerACookie } = await seedActorsAndLogin();
    app.orderCenter.fulfillmentRegistry.register('test_domain', 'SWEEP_TEST', {
      async onOrderPaid() {},
    });

    const mk = (key: string) =>
      app.orderCenter.orderService.createOrder(ownerACtx, {
        bizDomain: 'test_domain',
        bizType: 'SWEEP_TEST',
        subject: key,
        originalAmountMicros: 300_000,
        payableAmountMicros: 300_000,
        idempotencyKey: key,
        initialChannelCode: 'WECHAT_NATIVE',
      });

    const o5 = await mk('o5_sync');
    const o5b = await mk('o5b_close_paid');
    const o5c = await mk('o5c_pay_paid');
    const o6 = await mk('o6_timeout_unpaid');
    const o6b = await mk('o6b_timeout_paid');

    // 1. O5 主动查单补单 + 5 秒节流
    mockWechat.markPaid(o5.transaction!.outTradeNo);
    const callsBefore = mockWechat.calls.queryTransaction;
    const sync1 = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/orders/${o5.order.id}/sync-status`,
      headers: { cookie: ownerACookie },
    });
    expect(sync1.statusCode).toBe(200);
    expect((sync1.json() as { data: { synced: boolean; throttled: boolean; order: { paymentStatus: string } } }).data).toMatchObject({
      synced: true,
      throttled: false,
      order: { paymentStatus: 'PAID' },
    });
    expect(mockWechat.calls.queryTransaction).toBe(callsBefore + 1);

    const sync2 = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/orders/${o5.order.id}/sync-status`,
      headers: { cookie: ownerACookie },
    });
    expect(sync2.statusCode).toBe(200);
    expect((sync2.json() as { data: { throttled: boolean } }).data.throttled).toBe(true);
    expect(mockWechat.calls.queryTransaction).toBe(callsBefore + 1);

    // 2. P0-1：O5b 主动关单遇渠道已支付 -> 无自死锁自动补单并返 409 ORDER_ALREADY_PAID
    mockWechat.markPaid(o5b.transaction!.outTradeNo);
    const closePaidRes = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/orders/${o5b.order.id}/close`,
      headers: { cookie: ownerACookie },
      payload: { reason: '用户取消' },
    });
    expect(closePaidRes.statusCode).toBe(409);
    expect((closePaidRes.json() as { error: { code: string } }).error.code).toBe('ORDER_ALREADY_PAID');
    expect((await app.orderCenter.orderService.getMerchantOrderDetail(ownerACtx, o5b.order.id)).order.paymentStatus).toBe('PAID');

    // 3. P0-1：O5c 换渠道支付遇渠道已支付 -> 无自死锁自动补单并返 409 ORDER_ALREADY_PAID
    mockWechat.markPaid(o5c.transaction!.outTradeNo);
    const payPaidRes = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/orders/${o5c.order.id}/pay`,
      headers: { cookie: ownerACookie },
      payload: { channelCode: 'WECHAT_JSAPI', idempotencyKey: 'o5c_switch_jsapi' },
    });
    expect(payPaidRes.statusCode).toBe(409);
    expect((payPaidRes.json() as { error: { code: string } }).error.code).toBe('ORDER_ALREADY_PAID');
    expect((await app.orderCenter.orderService.getMerchantOrderDetail(ownerACtx, o5c.order.id)).order.paymentStatus).toBe('PAID');

    // 4. 超时自动关单任务扫描 O6（未付关单）与 O6b（已付转补单）
    const past = new Date(Date.now() - 60_000);
    memDb.orders.set(o6.order.id, { ...memDb.orders.get(o6.order.id)!, expiresAt: past });
    memDb.orders.set(o6b.order.id, { ...memDb.orders.get(o6b.order.id)!, expiresAt: past });
    mockWechat.markPaid(o6b.transaction!.outTradeNo, { paidAt: new Date(past.getTime() - 1000) });

    const timeoutSweepJob = createOrderTimeoutSweepJob({
      orderStore: createInMemoryOrderStore(memDb),
      orderService: app.orderCenter.orderService,
      lock: app.testLock,
      logger: createLogger('test-order-sweep', 'silent'),
    });
    const sweep = await timeoutSweepJob.sweepExpiredOrders();
    expect(sweep).toMatchObject({ scanned: 2, closed: 1, compensatedPaid: 1, failed: 0 });
    expect((await app.orderCenter.orderService.getAdminOrderDetail(o6.order.id)).order.paymentStatus).toBe('CLOSED');
    expect((await app.orderCenter.orderService.getAdminOrderDetail(o6b.order.id)).order.paymentStatus).toBe('PAID');
    await closeTestApp(app);
  });

  it('TC-06 / AC-06（含 P1-4）：管理端原路退款、退款主动同步、前置约束、同步终态无锁死与 onOrderRefunded 异常隔离', async () => {
    const { app, mockWechat, ownerACtx, adminCookie } = await seedActorsAndLogin();
    let throwRefundHook = false;
    app.orderCenter.fulfillmentRegistry.register('test_domain', 'REFUND_TEST', {
      async onOrderPaid() {},
      async onOrderRefunded() {
        if (throwRefundHook) throw AppError.internal('模拟下游退款扣减异常');
      },
    });

    const o7 = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'test_domain',
      bizType: 'REFUND_TEST',
      subject: '10 元微信单',
      originalAmountMicros: 10_000_000,
      payableAmountMicros: 10_000_000,
      idempotencyKey: 'idem_o7',
      initialChannelCode: 'WECHAT_NATIVE',
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/public/payments/wechat/mock-notify',
      payload: { outTradeNo: o7.transaction!.outTradeNo, paidAmountMicros: 10_000_000 },
    });

    const o8Zero = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'test_domain',
      bizType: 'REFUND_TEST',
      subject: '0 元单',
      originalAmountMicros: 1_000_000,
      discountAmountMicros: 1_000_000,
      payableAmountMicros: 0,
      idempotencyKey: 'idem_o8_zero',
    });

    // 1. 零元单禁退 + 非分整倍金额禁退
    const rfdZero = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o8Zero.order.id}/refunds`,
      headers: { cookie: adminCookie },
      payload: { amountMicros: 10_000, reason: '尝试退零元单', idempotencyKey: 'rfd_zero_1' },
    });
    expect(rfdZero.statusCode).toBe(400);
    expect((rfdZero.json() as { error: { code: string } }).error.code).toBe('REFUND_NOT_ALLOWED');

    const rfdBadUnit = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o7.order.id}/refunds`,
      headers: { cookie: adminCookie },
      payload: { amountMicros: 1_500, reason: '非分整倍', idempotencyKey: 'rfd_bad_unit' },
    });
    expect(rfdBadUnit.statusCode).toBe(400);

    // 2. 部分退款 R1（4,000,000）+ 幂等重放 + 5 并发退款回调
    const r1Res = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o7.order.id}/refunds`,
      headers: { cookie: adminCookie },
      payload: { amountMicros: 4_000_000, reason: '部分退款 4 元', idempotencyKey: 'rfd_o7_1' },
    });
    expect(r1Res.statusCode).toBe(200);
    const r1 = (r1Res.json() as { data: { refund: { id: string; outRefundNo: string } } }).data.refund;

    const r1Replay = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o7.order.id}/refunds`,
      headers: { cookie: adminCookie },
      payload: { amountMicros: 4_000_000, reason: '部分退款 4 元', idempotencyKey: 'rfd_o7_1' },
    });
    expect((r1Replay.json() as { data: { refund: { id: string } } }).data.refund.id).toBe(r1.id);

    const r1Callbacks = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.inject({
          method: 'POST',
          url: '/api/v1/public/payments/wechat/refund-notify',
          headers: {
            'content-type': 'application/json',
            [MOCK_WECHAT_SIGNATURE_HEADER]: MOCK_WECHAT_VALID_SIGNATURE,
          },
          payload: JSON.stringify({ outRefundNo: r1.outRefundNo, status: 'SUCCEEDED', refundAmountMicros: 4_000_000 }),
        }),
      ),
    );
    expect(r1Callbacks.every((r) => r.statusCode === 200)).toBe(true);
    const o7Mid = (await app.orderCenter.orderService.getAdminOrderDetail(o7.order.id)).order;
    expect(o7Mid.paymentStatus).toBe('PARTIAL_REFUNDED');
    expect(o7Mid.refundedAmountMicros).toBe(4_000_000);

    // 3. 超额退款（7,000,000）被拒
    const rfdOver = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o7.order.id}/refunds`,
      headers: { cookie: adminCookie },
      payload: { amountMicros: 7_000_000, reason: '超额退款', idempotencyKey: 'rfd_o7_over' },
    });
    expect(rfdOver.statusCode).toBe(400);
    expect((rfdOver.json() as { error: { code: string } }).error.code).toBe('REFUND_AMOUNT_EXCEEDED');

    // 4. 剩余 6,000,000 退款 R2（回调丢失 + onOrderRefunded 抛异常）经管理端 sync-status 补偿成功且不回滚终态
    throwRefundHook = true;
    const r2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o7.order.id}/refunds`,
      headers: { cookie: adminCookie },
      payload: { amountMicros: 6_000_000, reason: '退清尾款 6 元', idempotencyKey: 'rfd_o7_2' },
    });
    const r2 = (r2Res.json() as { data: { refund: { id: string; outRefundNo: string } } }).data.refund;
    mockWechat.markRefunded(r2.outRefundNo, { status: 'SUCCEEDED' });

    const syncR2 = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o7.order.id}/refunds/${r2.id}/sync-status`,
      headers: { cookie: adminCookie },
    });
    expect(syncR2.statusCode).toBe(200);
    const o7Final = (await app.orderCenter.orderService.getAdminOrderDetail(o7.order.id)).order;
    expect(o7Final.paymentStatus).toBe('REFUNDED');
    expect(o7Final.refundedAmountMicros).toBe(10_000_000);

    // 5. P1-4：渠道同步返回退款终态时无自死锁直接收敛
    throwRefundHook = false;
    mockWechat.syncRefundTerminal = true;
    const o9 = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'test_domain',
      bizType: 'REFUND_TEST',
      subject: '同步退款单',
      originalAmountMicros: 2_000_000,
      payableAmountMicros: 2_000_000,
      idempotencyKey: 'idem_o9_sync',
      initialChannelCode: 'WECHAT_NATIVE',
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/public/payments/wechat/mock-notify',
      payload: { outTradeNo: o9.transaction!.outTradeNo, paidAmountMicros: 2_000_000 },
    });
    const r3Res = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${o9.order.id}/refunds`,
      headers: { cookie: adminCookie },
      payload: { amountMicros: 2_000_000, reason: '同步渠道全额退', idempotencyKey: 'rfd_o9_sync' },
    });
    expect(r3Res.statusCode).toBe(200);
    expect((r3Res.json() as { data: { order: { paymentStatus: string }; refund: { status: string } } }).data).toMatchObject({
      order: { paymentStatus: 'REFUNDED' },
      refund: { status: 'SUCCEEDED' },
    });
    await closeTestApp(app);
  });

  it('TC-07 & TC-08 / AC-07（含 P1-1）：FROZEN_READONLY 续费放行 vs isFrozen 拦截、三域 RBAC 与 OrderQueryPort 有效付费语义', async () => {
    const { app, memDb, tenantA, tenantB, ownerACtx, ownerACookie, managerACookie, ownerBCookie } =
      await seedActorsAndLogin();
    app.orderCenter.fulfillmentRegistry.register('subscription', 'PLAN_BUY', {
      async onOrderPaid({ order }) {
        if (order.bizRefId === 'ref_conflict') throw new OrderSnapshotConflictError('冲突');
        if (order.bizRefId === 'ref_failed') throw AppError.internal('失败');
      },
    });

    // 1. OrderQueryPort.hasPaidOrder 默认仅认定 PAID + SUCCEEDED
    const oOk = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'subscription',
      bizType: 'PLAN_BUY',
      bizRefId: 'ref_ok',
      subject: '正常套餐',
      originalAmountMicros: 100_000,
      payableAmountMicros: 100_000,
      idempotencyKey: 'q_ok',
      initialChannelCode: 'WECHAT_NATIVE',
    });
    const oConf = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'subscription',
      bizType: 'PLAN_BUY',
      bizRefId: 'ref_conflict',
      subject: '冲突套餐',
      originalAmountMicros: 100_000,
      payableAmountMicros: 100_000,
      idempotencyKey: 'q_conf',
      initialChannelCode: 'WECHAT_NATIVE',
    });
    const oFail = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'subscription',
      bizType: 'PLAN_BUY',
      bizRefId: 'ref_failed',
      subject: '失败套餐',
      originalAmountMicros: 100_000,
      payableAmountMicros: 100_000,
      idempotencyKey: 'q_fail',
      initialChannelCode: 'WECHAT_NATIVE',
    });
    for (const o of [oOk, oConf, oFail]) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/public/payments/wechat/mock-notify',
        payload: { outTradeNo: o.transaction!.outTradeNo, paidAmountMicros: 100_000 },
      });
    }

    expect(
      await app.orderCenter.orderQueryPort.hasPaidOrder(tenantA, { bizDomain: 'subscription', bizRefId: 'ref_ok' }),
    ).toBe(true);
    expect(
      await app.orderCenter.orderQueryPort.hasPaidOrder(tenantA, { bizDomain: 'subscription', bizRefId: 'ref_conflict' }),
    ).toBe(false);
    expect(
      await app.orderCenter.orderQueryPort.hasPaidOrder(tenantA, { bizDomain: 'subscription', bizRefId: 'ref_failed' }),
    ).toBe(false);
    expect(
      await app.orderCenter.orderQueryPort.hasPaidOrder(tenantA, {
        bizDomain: 'subscription',
        bizRefId: 'ref_conflict',
        fulfillmentStatuses: ['CONFLICT'],
      }),
    ).toBe(true);
    expect(await app.orderCenter.orderQueryPort.listOrdersByBizRef(tenantA, 'subscription', 'ref_ok')).toHaveLength(1);
    expect(await app.orderCenter.orderQueryPort.hasPaidOrder(tenantB, { bizDomain: 'subscription' })).toBe(false);

    // 2. 跨租户商家查单返回 404
    const crossRes = await app.inject({
      method: 'GET',
      url: `/api/v1/merchant/orders/${oOk.order.id}`,
      headers: { cookie: ownerBCookie },
    });
    expect(crossRes.statusCode).toBe(404);

    // 3. RBAC：store_manager 可查单与刷新，不可发起支付与关单；商家不可访问管理端
    const oUnpaid = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'subscription',
      bizType: 'PLAN_BUY',
      subject: '待付续费单',
      originalAmountMicros: 100_000,
      payableAmountMicros: 100_000,
      idempotencyKey: 'q_unpaid',
    });
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/merchant/orders', headers: { cookie: managerACookie } })).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/merchant/orders/${oUnpaid.order.id}/sync-status`,
          headers: { cookie: managerACookie },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/merchant/orders/${oUnpaid.order.id}/pay`,
          headers: { cookie: managerACookie },
          payload: { channelCode: 'WECHAT_NATIVE', idempotencyKey: 'mgr_pay_deny' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/merchant/orders/${oUnpaid.order.id}/close`,
          headers: { cookie: managerACookie },
          payload: {},
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/admin/orders', headers: { cookie: ownerACookie } })).statusCode,
    ).toBe(401);

    // 4. P1-1：欠费只读租户（FROZEN_READONLY）放行 /pay 与 /close；平台风控冻结（isFrozen=true）严格 403 拦截
    memDb.tenants.get(tenantA)!.status = 'FROZEN_READONLY';
    memDb.tenants.get(tenantA)!.isFrozen = false;
    const frozenReadonlyPay = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/orders/${oUnpaid.order.id}/pay`,
      headers: { cookie: ownerACookie },
      payload: { channelCode: 'WECHAT_NATIVE', idempotencyKey: 'frozen_ro_pay' },
    });
    expect(frozenReadonlyPay.statusCode).toBe(200);

    memDb.tenants.get(tenantA)!.isFrozen = true;
    const riskFrozenClose = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/orders/${oUnpaid.order.id}/close`,
      headers: { cookie: ownerACookie },
      payload: {},
    });
    expect(riskFrozenClose.statusCode).toBe(403);

    void (0 as unknown as OrderId);
    void (0 as unknown as PaymentTransactionId);
    void randomBytes;
    await closeTestApp(app);
  });

  it('代码评审复核回归（P0-1 / P1-1 ~ P1-4）：非 PAID 回调拦截、RFC3339 无毫秒、禁退历史 CLOSED 交易、429 可重试、退款金额校验与并发幂等建单', async () => {
    const { app, ownerACtx, adminCookie } = await seedActorsAndLogin();
    let paidCount = 0;
    app.orderCenter.fulfillmentRegistry.register('review_reg', 'CHECK', {
      async onOrderPaid() {
        paidCount += 1;
      },
    });

    // 1. P0-1：非 PAID 状态（CLOSED / FAILED）且金额一致的回调必须被忽略，绝不触发入账履约
    const oP0 = await app.orderCenter.orderService.createOrder(ownerACtx, {
      bizDomain: 'review_reg',
      bizType: 'CHECK',
      subject: 'P0-1 回调状态守门测试',
      originalAmountMicros: 500_000,
      payableAmountMicros: 500_000,
      idempotencyKey: 'reg_p0_1',
      initialChannelCode: 'WECHAT_NATIVE',
    });
    for (const tradeState of ['CLOSED', 'FAILED', 'PENDING'] as const) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/public/payments/wechat/notify',
        headers: {
          'content-type': 'application/json',
          [MOCK_WECHAT_SIGNATURE_HEADER]: MOCK_WECHAT_VALID_SIGNATURE,
        },
        payload: JSON.stringify({
          outTradeNo: oP0.transaction!.outTradeNo,
          paidAmountMicros: 500_000,
          tradeState,
        }),
      });
      expect(res.statusCode).toBe(200);
    }
    expect(paidCount).toBe(0);
    expect((await app.orderCenter.orderService.getMerchantOrderDetail(ownerACtx, oP0.order.id)).order.paymentStatus).toBe(
      'UNPAID',
    );

    // 2. P1-2：换渠道后对历史 CLOSED 交易 T1 发起退款必须返回 400 REFUND_NOT_ALLOWED
    const t1 = oP0.transaction!;
    const t2 = (
      await app.orderCenter.orderService.initiatePayment(ownerACtx, {
        orderId: oP0.order.id,
        channelCode: 'WECHAT_JSAPI',
        idempotencyKey: 'reg_p1_2_t2',
      })
    ).transaction;
    await app.inject({
      method: 'POST',
      url: '/api/v1/public/payments/wechat/mock-notify',
      payload: { outTradeNo: t2.outTradeNo, paidAmountMicros: 500_000 },
    });
    expect(paidCount).toBe(1);

    const badRefundOnClosedTx = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${oP0.order.id}/refunds`,
      headers: { cookie: adminCookie },
      payload: {
        paymentTransactionId: t1.id,
        amountMicros: 500_000,
        reason: '误选已关闭交易',
        idempotencyKey: 'reg_p1_2_rfd_bad',
      },
    });
    expect(badRefundOnClosedTx.statusCode).toBe(400);
    expect((badRefundOnClosedTx.json() as { error: { code: string } }).error.code).toBe('REFUND_NOT_ALLOWED');

    // 3. P1-4a：退款回调实退金额不匹配必须拒绝入账返回 400
    const okRfdRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${oP0.order.id}/refunds`,
      headers: { cookie: adminCookie },
      payload: { amountMicros: 500_000, reason: '正常退款', idempotencyKey: 'reg_p1_4_rfd' },
    });
    const okOutRefundNo = (okRfdRes.json() as { data: { refund: { outRefundNo: string } } }).data.refund.outRefundNo;
    const mismatchRfdNotify = await app.inject({
      method: 'POST',
      url: '/api/v1/public/payments/wechat/refund-notify',
      headers: {
        'content-type': 'application/json',
        [MOCK_WECHAT_SIGNATURE_HEADER]: MOCK_WECHAT_VALID_SIGNATURE,
      },
      payload: JSON.stringify({ outRefundNo: okOutRefundNo, status: 'SUCCEEDED', refundAmountMicros: 400_000 }),
    });
    expect(mismatchRfdNotify.statusCode).toBe(400);

    // 4. P1-4b：无 exclusiveGroup 并发同 idempotencyKey 下单均幂等返回同一订单
    const [c1, c2, c3] = await Promise.all(
      Array.from({ length: 3 }, () =>
        app.orderCenter.orderService.createOrder(ownerACtx, {
          bizDomain: 'review_reg',
          bizType: 'CHECK',
          subject: '并发幂等建单',
          originalAmountMicros: 100_000,
          payableAmountMicros: 100_000,
          idempotencyKey: 'reg_p1_4_idem_concurrent',
        }),
      ),
    );
    expect(c1!.order.id).toBe(c2!.order.id);
    expect(c2!.order.id).toBe(c3!.order.id);

    // 5. P1-1 & P1-3：微信 RFC3339 无毫秒格式化、解密失败抛 AppError(400)、429 映射为 retryable: true
    expect(formatWechatRfc3339(new Date('2026-12-02T14:30:45.123Z'))).toBe('2026-12-02T22:30:45+08:00');
    expect(() =>
      decryptWechatAesGcm({
        ciphertextBase64: Buffer.alloc(32, 1).toString('base64'),
        nonce: '123456789012',
        associatedData: 'transaction',
        apiV3Key: '0123456789abcdef0123456789abcdef',
      }),
    ).toThrow(AppError);

    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const prodAdapters = createWechatPayAdapters({
      mode: 'prod',
      prodConfig: {
        mchId: '1900000109',
        appId: 'wx1234567890abcdef',
        serialNo: 'SERIAL',
        privateKey,
        apiV3Key: '0123456789abcdef0123456789abcdef',
        platformPublicKey: publicKey,
        notifyUrl: 'https://api.lingshu.ai/notify',
        refundNotifyUrl: 'https://api.lingshu.ai/refund-notify',
      },
      logger: createLogger('test-wechat-prod', 'silent'),
    });

    const origFetch = globalThis.fetch;
    try {
      let capturedBody = '';
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        capturedBody = String(init?.body ?? '');
        return new Response(JSON.stringify({ code: 'FREQUENCY_LIMITED', message: '请求过于频繁' }), { status: 429 });
      }) as typeof fetch;

      await expect(
        prodAdapters.nativeAdapter.createPrepay({
          outTradeNo: 'pay_prod_429',
          amountMicros: 100_000,
          subject: 'prod测试',
          expiresAt: new Date('2026-12-02T14:30:45.987Z'),
        }),
      ).rejects.toMatchObject({ code: 'PAYMENT_GATEWAY_FAILED', httpStatus: 429, retryable: true });

      const sent = JSON.parse(capturedBody) as { time_expire: string };
      expect(sent.time_expire).toBe('2026-12-02T22:30:45+08:00');
      expect(sent.time_expire).not.toContain('.');
    } finally {
      globalThis.fetch = origFetch;
    }

    await closeTestApp(app);
  });
});
