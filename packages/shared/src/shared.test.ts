import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  ApiResult,
  AppError,
  CatalogSkuPayloadSchema,
  assertPermission,
  CosPaths,
  CREDIT_ACCOUNT_STATUSES,
  CREDIT_BUCKET_CATEGORIES,
  CREDIT_BUCKET_STATUSES,
  CREDIT_HOLD_STATUSES,
  CREDIT_LEDGER_ENTRY_TYPES,
  CREDIT_REVOKE_MODES,
  CreditAccountStatusSchema,
  CreditBucketCategorySchema,
  CreditBucketStatusSchema,
  CreditHoldStatusSchema,
  CreditLedgerEntryTypeSchema,
  CreditRevokeModeSchema,
  createLogger,
  CursorResult,
  hasAnyPermission,
  hasPermission,
  IdFactory,
  LedgerAllocationIdSchema,
  ORDER_FULFILLMENT_STATUSES,
  ORDER_PAYMENT_STATUSES,
  OrderFulfillmentStatusSchema,
  OrderIdSchema,
  OrderPaymentStatusSchema,
  PagedResult,
  PAYMENT_CHANNEL_CODES,
  PAYMENT_TX_STATUSES,
  PaymentChannelCodeSchema,
  PaymentTransactionIdSchema,
  PaymentTxStatusSchema,
  PlanCodeSchema,
  PLAN_CODES,
  PLAN_CODE_RANKS,
  RedisKeys,
  REFUND_ORDER_STATUSES,
  RefundOrderIdSchema,
  RefundOrderStatusSchema,
  SessionScopeSchema,
  SmsSceneSchema,
  CATALOG_PURCHASE_CHANNELS,
  CATALOG_SKU_TYPES,
  CatalogPurchaseChannelSchema,
  SseEvent,
  SUBSCRIPTION_BIZ_DOMAIN,
  SUBSCRIPTION_CARRYOVER_STATUSES,
  SUBSCRIPTION_LIFECYCLE_JOBS,
  SUBSCRIPTION_ORDER_BIZ_TYPES,
  SUBSCRIPTION_REFUND_MODES,
  SUBSCRIPTION_STATUSES,
  SubscriptionCreditCarryoverIdSchema,
  SubscriptionCreditScheduleIdSchema,
  SubscriptionRefundRecordIdSchema,
  SubscriptionStatusSchema,
  SYSTEM_CREDIT_ACTOR_ID,
  SYSTEM_PAYMENT_ACTOR_ID,
  SYSTEM_SUBSCRIPTION_ACTOR_ID,
  TENANT_INDUSTRIES,
  TENANT_INDUSTRY_LABELS,
  TENANT_STATUSES,
  TenantIdSchema,
  TenantIndustrySchema,
  TenantStatusSchema,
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
    const committed = SseEvent.formatCommitted(12, 'turn.state', { status: 'RUNNING' });
    expect(committed).toContain('id: 12\n');
    expect(committed).toContain('event: turn.state\n');

    const preview = SseEvent.formatPreview({
      event: 'text.delta',
      turnId: IdFactory.agentTurn(),
      runId: IdFactory.agentRun(),
      data: { delta: '你好' },
    });
    expect(preview).toContain('event: text.delta\n');
    expect(preview).not.toContain('id:');
    expect(WsMessage.ack('req_1').type).toBe('ack');
  });

  it('RedisKeys 与 CosPaths 应强制多租户命名空间隔离', () => {
    const tenantId = IdFactory.tenant();
    const fileId = IdFactory.file();
    expect(RedisKeys.tenant(tenantId, 'billing', 'hold')).toBe(`ls:${tenantId}:billing:hold`);
    expect(RedisKeys.kybFaceSession(tenantId, 'face_123')).toBe(`ls:${tenantId}:kyb:face_session:face_123`);
    expect(
      CosPaths.tenantObject({
        tenantId,
        bizDomain: 'kyb',
        bizScene: 'business_license',
        fileId,
        ext: '.JPG',
      }),
    ).toMatch(new RegExp(`^tenants/${tenantId}/kyb/business_license/\\d{6}/${fileId}\\.jpg$`));
  });

  it('SSOT 枚举 Schema、Branded ID 校验与单/多门店角色权限包应正确收敛', () => {
    expect(PlanCodeSchema.parse('LITE')).toBe('LITE');
    expect(PlanCodeSchema.parse('ENTERPRISE')).toBe('ENTERPRISE');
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

  it('997 新增错误码工厂、短信与行业枚举及双端隔离 RedisKeys 应符合契约', () => {
    expect(AppError.sessionExpired().code).toBe('AUTH_SESSION_EXPIRED');
    expect(AppError.sessionExpired().action).toBe('REAUTH');
    expect(AppError.invalidCredentials().httpStatus).toBe(401);
    expect(AppError.accountDisabled().code).toBe('AUTH_ACCOUNT_DISABLED');
    expect(AppError.smsRateLimited('限流', 30).httpStatus).toBe(429);
    expect(AppError.smsInvalid().httpStatus).toBe(422);
    expect(AppError.tenantUnverified().code).toBe('TENANT_UNVERIFIED');
    expect(AppError.tenantUnverified().action).toBe('COMPLETE_KYB');

    expect(SmsSceneSchema.parse('register')).toBe('register');
    expect(SessionScopeSchema.parse('merchant')).toBe('merchant');
    expect(TENANT_INDUSTRIES).toHaveLength(8);
    expect(TenantIndustrySchema.parse('local_food')).toBe('local_food');
    expect(TENANT_INDUSTRY_LABELS.local_food).toBe('本地餐饮');

    const userId = IdFactory.user();
    expect(RedisKeys.scopedSession('merchant', 'sid_1')).toBe('ls:sys:session:merchant:sid_1');
    expect(RedisKeys.userSessions('admin', userId)).toBe(`ls:sys:user_sessions:admin:${userId}`);
    expect(RedisKeys.smsCode('login', '13800138001')).toBe('ls:sys:sms:code:login:13800138001');
    expect(RedisKeys.smsCooldown('register', '13800138001')).toBe('ls:sys:sms:cd:register:13800138001');
    expect(RedisKeys.smsDaily('13800138001', '20261201')).toBe('ls:sys:sms:day:13800138001:20261201');
    expect(RedisKeys.smsIp('127.0.0.1', '2026120112')).toBe('ls:sys:sms:ip:127.0.0.1:2026120112');
  });

  it('994 支付与订单中心正交状态枚举、权限、Branded ID 与日志脱敏应符合契约', () => {
    expect(ORDER_PAYMENT_STATUSES).toEqual(['UNPAID', 'PAID', 'CLOSED', 'PARTIAL_REFUNDED', 'REFUNDED']);
    expect(ORDER_FULFILLMENT_STATUSES).toEqual(['PENDING', 'SUCCEEDED', 'FAILED', 'CONFLICT', 'MANUAL_RESOLVED']);
    expect(PAYMENT_TX_STATUSES).toEqual(['PENDING', 'SUCCEEDED', 'CLOSED', 'FAILED', 'DUPLICATE_PAID']);
    expect(REFUND_ORDER_STATUSES).toEqual(['PENDING', 'SUCCEEDED', 'FAILED', 'CLOSED']);
    expect(PAYMENT_CHANNEL_CODES).toEqual(['WECHAT_NATIVE', 'WECHAT_JSAPI', 'ZERO_AMOUNT']);

    expect(OrderPaymentStatusSchema.parse('PARTIAL_REFUNDED')).toBe('PARTIAL_REFUNDED');
    expect(OrderFulfillmentStatusSchema.parse('MANUAL_RESOLVED')).toBe('MANUAL_RESOLVED');
    expect(PaymentTxStatusSchema.parse('DUPLICATE_PAID')).toBe('DUPLICATE_PAID');
    expect(RefundOrderStatusSchema.parse('SUCCEEDED')).toBe('SUCCEEDED');
    expect(PaymentChannelCodeSchema.parse('ZERO_AMOUNT')).toBe('ZERO_AMOUNT');

    // admin.orders.manage 仅授予 platform_admin
    expect(hasPermission('platform_admin', 'admin.orders.manage')).toBe(true);
    expect(hasPermission('tenant_owner', 'admin.orders.manage')).toBe(false);
    expect(hasPermission('store_manager', 'admin.orders.manage')).toBe(false);

    // 外部交易号与退款单号严格 <= 32 字符
    const ordId = IdFactory.order();
    const payId = IdFactory.paymentTx();
    const rfdId = IdFactory.refundOrder();
    expect(OrderIdSchema.parse(ordId)).toBe(ordId);
    expect(PaymentTransactionIdSchema.parse(payId)).toBe(payId);
    expect(RefundOrderIdSchema.parse(rfdId)).toBe(rfdId);
    expect(payId.startsWith('pay_')).toBe(true);
    expect(rfdId.startsWith('rfd_')).toBe(true);
    expect(payId.length).toBeLessThanOrEqual(32);
    expect(rfdId.length).toBeLessThanOrEqual(32);
    expect(SYSTEM_PAYMENT_ACTOR_ID).toBe('usr_system_payment');

    // 支付私钥、APIv3Key 与密文必须在结构化日志中被完全脱敏
    const chunks: string[] = [];
    const dest = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(String(chunk));
        cb();
      },
    });
    const logger = createLogger('test-order', 'info', dest);
    logger.info(
      {
        privateKey: 'SUPER_SECRET_PEM',
        apiV3Key: 'SUPER_SECRET_V3_KEY_32_BYTES_123',
        ciphertext: 'ENCRYPTED_BODY_PAYLOAD',
        nested: {
          wechatPrivateKey: 'NESTED_PEM',
          wechatPayApiV3Key: 'NESTED_V3_KEY',
          deep: { ciphertext: 'DEEP_CIPHER' },
        },
      },
      '支付脱敏自检',
    );
    const output = chunks.join('');
    expect(output).not.toContain('SUPER_SECRET_PEM');
    expect(output).not.toContain('SUPER_SECRET_V3_KEY');
    expect(output).not.toContain('ENCRYPTED_BODY_PAYLOAD');
    expect(output).not.toContain('NESTED_PEM');
    expect(output).not.toContain('NESTED_V3_KEY');
    expect(output).not.toContain('DEEP_CIPHER');
    expect(output).toContain('[REDACTED]');
  });

  it('995 独立积分中心枚举、权限、Branded ID 与 RedisKeys 应符合契约', () => {
    expect(CREDIT_ACCOUNT_STATUSES).toEqual(['ACTIVE', 'FROZEN']);
    expect(CREDIT_BUCKET_CATEGORIES).toEqual(['GIFT', 'SUBSCRIPTION', 'TOPUP', 'COMPENSATION', 'CUSTOM']);
    expect(CREDIT_BUCKET_STATUSES).toEqual(['ACTIVE', 'DEPLETED', 'EXPIRED', 'REVOKED']);
    expect(CREDIT_HOLD_STATUSES).toEqual(['HELD', 'COMMITTED', 'RELEASED', 'EXPIRED']);
    expect(CREDIT_LEDGER_ENTRY_TYPES).toEqual([
      'GRANT',
      'CONSUME',
      'REFUND',
      'REVOKE',
      'EXPIRE',
      'ADJUST',
      'OVERDRAFT_REPAY',
    ]);
    expect(CREDIT_REVOKE_MODES).toEqual(['STRICT_FULL', 'REVOKE_REMAINING']);

    expect(CreditAccountStatusSchema.parse('FROZEN')).toBe('FROZEN');
    expect(CreditBucketCategorySchema.parse('COMPENSATION')).toBe('COMPENSATION');
    expect(CreditBucketStatusSchema.parse('REVOKED')).toBe('REVOKED');
    expect(CreditHoldStatusSchema.parse('EXPIRED')).toBe('EXPIRED');
    expect(CreditLedgerEntryTypeSchema.parse('OVERDRAFT_REPAY')).toBe('OVERDRAFT_REPAY');
    expect(CreditRevokeModeSchema.parse('STRICT_FULL')).toBe('STRICT_FULL');

    expect(hasPermission('platform_admin', 'admin.billing.adjust')).toBe(true);
    expect(hasPermission('tenant_owner', 'admin.billing.adjust')).toBe(false);
    expect(hasPermission('store_manager', 'billing.view')).toBe(true);

    const alcId = IdFactory.ledgerAllocation();
    expect(LedgerAllocationIdSchema.parse(alcId)).toBe(alcId);
    expect(alcId.startsWith('alc_')).toBe(true);
    expect(SYSTEM_CREDIT_ACTOR_ID).toBe('usr_system_credit');

    const tid = IdFactory.tenant();
    expect(RedisKeys.creditAvail(tid)).toBe(`ls:${tid}:credit:avail`);
  });

  it('984/982 订阅中心商业模式 v2 枚举与契约应符合规范', () => {
    expect(PLAN_CODES).toEqual(['TRIAL', 'LITE', 'PRO', 'ENTERPRISE']);
    expect(PLAN_CODE_RANKS).toEqual({ TRIAL: 0, LITE: 1, PRO: 2, ENTERPRISE: 3 });
    expect(CATALOG_SKU_TYPES).toEqual(['PLAN', 'TRIAL_PACK', 'CREDIT_PACK']);
    expect(CATALOG_PURCHASE_CHANNELS).toEqual(['SELF_SERVE', 'CONTACT_SALES']);
    expect(CatalogPurchaseChannelSchema.parse('CONTACT_SALES')).toBe('CONTACT_SALES');
    expect(SUBSCRIPTION_STATUSES).toEqual([
      'INACTIVE',
      'TRIAL',
      'ACTIVE',
      'PENDING_DOWNGRADE',
      'GRACE_PERIOD',
      'FROZEN_READONLY',
      'ARCHIVED',
    ]);
    expect(TENANT_STATUSES).toEqual(['INACTIVE', 'TRIAL', 'ACTIVE', 'GRACE_PERIOD', 'FROZEN_READONLY', 'ARCHIVED']);
    expect(SubscriptionStatusSchema.parse('INACTIVE')).toBe('INACTIVE');
    expect(TenantStatusSchema.parse('TRIAL')).toBe('TRIAL');
    expect(SUBSCRIPTION_BIZ_DOMAIN).toBe('subscription');
    expect(SUBSCRIPTION_ORDER_BIZ_TYPES).toHaveLength(5);
    expect(SUBSCRIPTION_REFUND_MODES).toEqual(['STANDARD_REVOKE', 'GOODWILL_ALLOWANCE']);
    expect(SUBSCRIPTION_CARRYOVER_STATUSES).toEqual(['GRANTED', 'SKIPPED']);
    expect(SUBSCRIPTION_LIFECYCLE_JOBS).toEqual([
      'monthly_grant',
      'credit_carryover',
      'downgrade_switch',
      'lifecycle_expiry',
    ]);
    expect(SYSTEM_SUBSCRIPTION_ACTOR_ID).toBe('usr_system_subscription');

    const carryoverId = IdFactory.subscriptionCreditCarryover();
    const schedId = IdFactory.subscriptionCreditSchedule();
    const refRecId = IdFactory.subscriptionRefundRecord();
    expect(SubscriptionCreditCarryoverIdSchema.parse(carryoverId)).toBe(carryoverId);
    expect(SubscriptionCreditScheduleIdSchema.parse(schedId)).toBe(schedId);
    expect(SubscriptionRefundRecordIdSchema.parse(refRecId)).toBe(refRecId);
  });
});

it('旧组织套餐上限字段从目录契约删除，保留有效权益与扩展属性', () => {
  expect(CatalogSkuPayloadSchema.parse({ maxStores: 3, maxSubAccounts: 10, maxDesktopNodes: 20, freeStorageGb: 20, extraFeature: true })).toEqual({ maxDesktopNodes: 20, freeStorageGb: 20, extraFeature: true });
});
