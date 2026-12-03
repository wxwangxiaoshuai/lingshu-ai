# 993 供评审代码设计附录（CODE_DESIGN）

> 返回主文：[TECH_DESIGN.md](TECH_DESIGN.md) | 性质：设计示意骨架（**未写入生产源码、未执行编译测试**），用于架构与逻辑评审。

---

## 1. 跨包契约与路径/短信场景变更

**涉及文件**：`packages/shared/src/enums.ts`、`packages/shared/src/tenant.ts`、`apps/api/src/modules/auth/merchant-auth.routes.ts`

```ts
// [拟议变更] packages/shared/src/enums.ts
// 1. 移除 VERIFYING 瞬时态，精简为 6 态
export const KYB_STATUSES = [
  'UNSUBMITTED',
  'MANUAL_REVIEW_PENDING',
  'WITHDRAWN',
  'APPROVED',
  'REJECTED',
  'REVOKED',
] as const;

// 2. 拆分公开免登录短信场景与全量短信场景，杜绝 /auth/sms/send 被刷 kyb_revoke
export const PUBLIC_AUTH_SMS_SCENES = ['register', 'login', 'reset_password', 'invite_join'] as const;
export const PublicAuthSmsSceneSchema = z.enum(PUBLIC_AUTH_SMS_SCENES);
export type PublicAuthSmsScene = z.infer<typeof PublicAuthSmsSceneSchema>;

export const SMS_SCENES = [...PUBLIC_AUTH_SMS_SCENES, 'kyb_revoke'] as const;
export const SmsSceneSchema = z.enum(SMS_SCENES);
export type SmsScene = z.infer<typeof SmsSceneSchema>;
```

```ts
// [拟议变更] packages/shared/src/tenant.ts
export const CosPaths = {
  /** 租户物理隔离对象键：tenants/{tenantId}/{bizDomain}/{bizScene}/{yyyyMM}/{fileId}.{ext} */
  tenantObject(input: {
    tenantId: TenantId;
    bizDomain: string;
    bizScene: string;
    fileId: FileId;
    ext: string;
    now?: Date;
  }): string {
    const d = input.now ?? new Date();
    const yyyyMM = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const safeExt = input.ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
    return `tenants/${input.tenantId}/${input.bizDomain}/${input.bizScene}/${yyyyMM}/${input.fileId}.${safeExt}`;
  },
} as const;

// RedisKeys 新增人脸会话 Key（租户隔离命名空间）
// kybFaceSession(tenantId: TenantId, faceSessionId: string): string => `ls:${tenantId}:kyb:face_session:${faceSessionId}`
```

- **待审问题**：`PublicAuthSmsSceneSchema` 替换 `merchant-auth.routes.ts` 中 `SendSmsBodySchema.scene` 后，未登录调用 `/auth/sms/send` 传 `kyb_revoke` 将由 Zod 拦截返回 `422 VALIDATION_FAILED`，是否符合预期？

---

## 2. 对象存储与 KYB 双供应商 Port 抽象

**涉及文件**：`apps/api/src/infra/storage/storage-provider.port.ts`、`apps/api/src/infra/kyb/kyb-provider.port.ts`

```ts
// [拟议新增] apps/api/src/infra/storage/storage-provider.port.ts
export interface PresignUploadInput {
  readonly objectKey: string;
  readonly contentType: string;
  readonly contentLength: number; // 必须签入预签名 Header，由云网关阻断超大上传
  readonly expiresInSeconds: number;
}

export interface StorageProviderPort {
  getProviderCode(): StorageProviderCode;
  getBucketName(): string;
  presignUpload(input: PresignUploadInput): Promise<{
    uploadUrl: string;
    method: 'PUT';
    headers: Record<string, string>;
    expiresAt: Date;
  }>;
  headObject(objectKey: string): Promise<{
    exists: boolean;
    contentLength?: number;
    contentType?: string;
    etag?: string;
  }>;
  presignDownload(input: { objectKey: string; expiresInSeconds: number }): Promise<{
    downloadUrl: string;
    expiresAt: Date;
  }>;
  deleteObject(objectKey: string): Promise<void>;
}
```

```ts
// [拟议新增] apps/api/src/infra/kyb/kyb-provider.port.ts
/** 上游 5xx / 网络超时 / 限流异常：触发 503，严禁扣减商家免费额度与消费人脸会话 */
export class KybProviderUnavailableError extends Error {
  constructor(
    public readonly providerCode: string,
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'KybProviderUnavailableError';
  }
}

export interface EnterpriseVerifyProviderPort {
  getProviderCode(): string;
  verifyEnterpriseFourFactors(input: {
    companyName: string;
    creditCode: string;
    legalPersonName: string;
    legalPersonIdNo: string; // 瞬时透传，严禁落明文日志
    traceId: TraceId;
  }): Promise<{ passed: boolean; reason?: string; rawMeta?: Record<string, unknown> }>;
}

export interface FaceVerifyProviderPort {
  getProviderCode(): string;
  initFaceSession(input: {
    legalPersonName: string;
    legalPersonIdNo: string;
    redirectUrl: string; // 默认 TENCENT_HUIYAN_REDIRECT_URL，或白名单覆盖
    traceId: TraceId;
  }): Promise<{ faceSessionId: string; verifyUrl: string; sdkToken: string; expiresAt: Date }>;
  queryFaceResult(input: {
    faceSessionId: string;
    legalPersonName: string;
    traceId: TraceId;
  }): Promise<
    | { status: 'PENDING' }
    | { status: 'PASSED'; rawMeta?: Record<string, unknown> }
    | { status: 'FAILED'; reason: string; rawMeta?: Record<string, unknown> }
  >;
}
```

---

## 3. 人脸核身会话防重放与 PC 扫码轮询缓存存储

**涉及文件**：`apps/api/src/modules/kyb/face-session.store.ts`

```ts
// [拟议新增] apps/api/src/modules/kyb/face-session.store.ts（仅真实 Redis 7 实现）
export type FaceSessionPollStatus = 'PENDING' | 'PASSED' | 'FAILED';

export interface FaceSessionRecord {
  readonly faceSessionId: string;
  readonly tenantId: TenantId;
  readonly legalPersonName: string;
  readonly legalPersonIdHash: string; // sha256(salt + idNo)
  readonly providerCode: string;
  readonly status: FaceSessionPollStatus; // 缓存终态，避免 PC 轮询重复打三方查单
  readonly failureReason?: string;
  readonly lastPolledAt: string | null; // 2 秒服务端节流防打爆腾讯 QPS
  readonly expiresAt: string; // ISO-8601
  readonly consumedAt: string | null;
}

export interface FaceSessionStore {
  save(record: FaceSessionRecord, ttlSeconds: number): Promise<void>;
  get(tenantId: TenantId, faceSessionId: string): Promise<FaceSessionRecord | null>;
  updatePollState(
    tenantId: TenantId,
    faceSessionId: string,
    patch: { status: FaceSessionPollStatus; failureReason?: string; lastPolledAt: Date },
  ): Promise<void>;
  markConsumed(tenantId: TenantId, faceSessionId: string, consumedAt: Date): Promise<void>;
}
```

- **安全边界**：`get` 强制按 `RedisKeys.kybFaceSession(tenantId, faceSessionId)` 读取，天然阻止跨租户引用；`submit` 额外比对 `record.legalPersonName === input.legalPersonName` 与 `record.legalPersonIdHash === hashIdNo(input.legalPersonIdNo)` 及 `record.consumedAt === null`。

---

## 4. KYB 核心用例编排（无 `VERIFYING` 态 + 人脸防重放 + `503` 重试）

**涉及文件**：`apps/api/src/modules/kyb/kyb.service.ts`

```ts
// [设计示意] 自动核验核心编排（统一互斥锁 kyb:mutate + 无 VERIFYING + PG 唯一索引防重放）
async function submitAutoVerification(ctx: TenantContext, input: SubmitKybInput) {
  return deps.lock.withLock(
    { target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'kyb:mutate' }, ttlMs: 25_000, traceId: ctx.traceId },
    async () => {
      const normalizedCreditCode = normalizeCreditCode(input.creditCode);
      const idHash = hashLegalPersonId(input.legalPersonIdNo, deps.idHashSalt);
      const idMasked = maskLegalPersonId(input.legalPersonIdNo);

      // 1. 事务前只读前置检查（含非 ERROR 幂等命中、状态、次数）
      const precheck = await deps.kybStore.runInTenantTx(ctx.tenantId, async (tx) => {
        const hit = await deps.kybStore.findNonErrorAttemptByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
        if (hit) return { type: 'IDEMPOTENT_HIT' as const, record: await deps.kybStore.findByTenant(tx, ctx.tenantId) };

        const existing = await deps.kybStore.findByTenant(tx, ctx.tenantId);
        assertCanSubmitAuto(existing); // 仅允许 UNSUBMITTED/REJECTED/REVOKED 且 remainingFreeAttempts > 0
        return { type: 'PROCEED' as const, existing };
      });
      if (precheck.type === 'IDEMPOTENT_HIT') return precheck.record!;

      // 2. 校验开通准入门槛（994 OrderQueryPort，排除 0 元单与退款/异常单）
      const hasPaid = await deps.orderQueryPort.hasPaidOrder(ctx.tenantId, { minPayableAmountMicros: 1 });
      if (!hasPaid) throw AppError.of({ code: 'KYB_PAYMENT_REQUIRED', httpStatus: 403, action: 'UPGRADE_PLAN', message: COPY_02 });

      // 3. 校验营业执照已确认且归属本租户/场景
      await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, input.licenseFileId, {
        bizDomain: 'kyb',
        bizScene: 'business_license',
      });

      // 4. 校验人脸会话绑定（Redis 查租户归属/姓名+身份证哈希一致/未过期/未消费）
      const faceSession = await deps.faceSessionStore.get(ctx.tenantId, input.faceSessionId);
      if (
        !faceSession ||
        faceSession.consumedAt !== null ||
        new Date(faceSession.expiresAt).getTime() <= Date.now() ||
        faceSession.legalPersonName !== input.legalPersonName ||
        faceSession.legalPersonIdHash !== idHash
      ) {
        throw AppError.of({ code: 'KYB_FACE_SESSION_INVALID', httpStatus: 422, message: '人脸核身会话无效或已过期，请重新核验' });
      }

      // 5. 前置跨租户检查信用代码是否已被其他已认证租户占用（经极窄 withPlatformAdminTransaction 仅返布尔值）
      const occupied = await deps.kybStore.isCreditCodeOccupiedByOtherTenant(normalizedCreditCode, ctx.tenantId);
      if (occupied) throw AppError.conflict('该统一社会信用代码已被其他企业完成实名认证', 'KYB_CREDIT_CODE_OCCUPIED');

      // 6. 事务外依次调用四要素与人脸查验（单次严格 <= 5s 超时，不落主表 VERIFYING）
      let fourFactorRes: { passed: boolean; reason?: string; rawMeta?: Record<string, unknown> };
      let faceRes: Awaited<ReturnType<FaceVerifyProviderPort['queryFaceResult']>> | null = null;
      try {
        fourFactorRes = await deps.enterpriseProvider.verifyEnterpriseFourFactors({
          companyName: input.companyName,
          creditCode: normalizedCreditCode,
          legalPersonName: input.legalPersonName,
          legalPersonIdNo: input.legalPersonIdNo,
          traceId: ctx.traceId,
        });
        if (fourFactorRes.passed) {
          faceRes = await deps.faceProvider.queryFaceResult({
            faceSessionId: input.faceSessionId,
            legalPersonName: input.legalPersonName,
            traceId: ctx.traceId,
          });
        }
      } catch (err) {
        if (err instanceof KybProviderUnavailableError) {
          // 仅落 PROVIDER_ERROR 流水留痕，主表/次数/人脸会话均不变，允许同键直接重试
          await deps.kybStore.recordProviderErrorAttempt(ctx, input, normalizedCreditCode, err);
          throw AppError.of({
            code: 'KYB_PROVIDER_UNAVAILABLE',
            httpStatus: 503,
            retryable: true,
            message: '实名核验服务暂时不可用，未扣减免费次数，请稍后重试',
          });
        }
        throw err;
      }

      // 7. 单次短事务原子落终态（APPROVED 或 REJECTED）+ 同步 tenants.kyb_status + 写 audit_logs
      // 若 faceRes.status === 'PENDING'（用户未完成刷脸直接提交），按 422 KYB_FACE_SESSION_INVALID 拦截且不扣次数
      if (faceRes && faceRes.status === 'PENDING') {
        throw AppError.of({ code: 'KYB_FACE_SESSION_INVALID', httpStatus: 422, message: '请先完成法人人脸核身后再提交认证' });
      }
      // PG 部分唯一索引 uq_kyb_attempts_face_session 原子锁死 faceSessionId 单次消费（冲突映射 422 KYB_FACE_SESSION_INVALID）
      // PG 部分唯一索引 uq_kyb_verifications_approved_credit_code 兜底防一照多开（冲突映射 409 KYB_CREDIT_CODE_OCCUPIED）
      const facePassed = faceRes?.status === 'PASSED';
      const passed = fourFactorRes.passed && facePassed;
      const rejectReason = !fourFactorRes.passed ? fourFactorRes.reason : faceRes?.status === 'FAILED' ? faceRes.reason : undefined;
      const saved = await deps.kybStore.commitAutoVerifyResult({
        ctx,
        input,
        normalizedCreditCode,
        idMasked,
        idHash,
        passed, // 通过不扣次数，失败 remainingFreeAttempts - 1
        rejectReason,
        aliyunCheckStatus: fourFactorRes.passed ? 'PASSED' : 'FAILED',
        huiyanCheckStatus: faceRes ? (facePassed ? 'PASSED' : 'FAILED') : 'PENDING',
      });

      // 8. best-effort 标记 Redis 人脸会话已消费：失败仅 warn 日志，绝不抛 500（PG 唯一索引已原子防重放）
      try {
        await deps.faceSessionStore.markConsumed(ctx.tenantId, input.faceSessionId, new Date());
      } catch (err) {
        deps.logger.warn({ traceId: ctx.traceId, tenantId: ctx.tenantId, err }, '标记 Redis 人脸会话已消费失败（已由 PG 唯一索引兜底）');
      }
      return saved;
    },
  );
}
```

```ts
// [设计示意] 商家主理人自助解除认证（共用统一锁 kyb:mutate；先幂等查重 -> 状态与30天频控 -> 消费短信码 -> 落库）
async function merchantSelfRevoke(ctx: TenantContext, actorMobile: string, input: MerchantRevokeInput) {
  return deps.lock.withLock(
    { target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'kyb:mutate' }, ttlMs: 15_000, traceId: ctx.traceId },
    async () => {
      // 1. 优先幂等查重（必须在 verifyAndConsumeCode 之前，防止超时重试误报验证码无效）
      const precheck = await deps.kybStore.runInTenantTx(ctx.tenantId, async (tx) => {
        const hit = await deps.kybStore.findNonErrorAttemptByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
        if (hit) return { type: 'IDEMPOTENT_HIT' as const, record: await deps.kybStore.findByTenant(tx, ctx.tenantId) };

        const existing = await deps.kybStore.findByTenant(tx, ctx.tenantId);
        if (!existing || existing.status !== 'APPROVED') {
          throw AppError.conflict('当前企业未处于已认证状态，无法解除认证', 'KYB_INVALID_STATE');
        }
        const lastRevoke = await deps.kybStore.findLatestAttemptByType(tx, ctx.tenantId, 'MERCHANT_REVOKE');
        assertSelfRevokeRateLimit(lastRevoke?.createdAt); // 30天内抛 429 KYB_SELF_REVOKE_RATE_LIMITED + meta.nextAllowedAt
        return { type: 'PROCEED' as const, existing };
      });
      if (precheck.type === 'IDEMPOTENT_HIT') return precheck.record!;

      // 2. 校验并原子消费主理人绑定手机短信验证码（失败抛 422 AUTH_SMS_INVALID）
      await deps.smsService.verifyAndConsumeCode({
        mobile: actorMobile,
        scene: 'kyb_revoke',
        code: input.smsCode,
      });

      // 3. 短事务原子置 REVOKED（不重置 remainingFreeAttempts、自动释放信用代码占用、写 audit_logs）
      return deps.kybStore.commitMerchantRevoke({ ctx, reason: input.reason, idempotencyKey: input.idempotencyKey });
    },
  );
}
```

---

## 5. 数据库迁移核心约束

**涉及文件**：`packages/db/migrations/0008_storage_files_and_kyb.sql`

```sql
-- [设计示意] 关键索引、RLS 策略与 lingshu_app 非超管授权（完整迁移包含全表全字段中文 COMMENT）
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS kyb_status TEXT NOT NULL DEFAULT 'UNSUBMITTED';
CREATE INDEX IF NOT EXISTS idx_tenants_kyb_status ON tenants (kyb_status);

-- 单租户唯一权威档案 + 全局防一照多开（仅锁定 APPROVED 态，REVOKED 自动释放）
CREATE UNIQUE INDEX uq_kyb_verifications_tenant_id ON kyb_verifications (tenant_id);
CREATE UNIQUE INDEX uq_kyb_verifications_approved_credit_code
  ON kyb_verifications (credit_code) WHERE status = 'APPROVED';

-- 1:N 流水幂等索引：排除 ERROR 态以支持 503 同键重试
CREATE UNIQUE INDEX uq_kyb_attempts_tenant_idem
  ON kyb_verification_attempts (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND check_status <> 'ERROR';

-- 1:N 流水人脸会话单次消费原子兜底索引：彻底消除 Redis/PG 双写不一致重放风险
CREATE UNIQUE INDEX uq_kyb_attempts_face_session
  ON kyb_verification_attempts (tenant_id, face_session_id)
  WHERE face_session_id IS NOT NULL AND check_status <> 'ERROR';

-- 强制多租户 RLS + 向 lingshu_app 非超管角色显式授权（补回 DROP TABLE 清除的旧权限）
DO $$
DECLARE tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['storage_files', 'kyb_verifications', 'kyb_verification_attempts']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I
       USING (current_setting(''app.is_platform_admin'', true) = ''true'' OR tenant_id = current_setting(''app.current_tenant_id'', true))
       WITH CHECK (current_setting(''app.is_platform_admin'', true) = ''true'' OR tenant_id = current_setting(''app.current_tenant_id'', true))',
      tbl
    );
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      storage_files, kyb_verifications, kyb_verification_attempts
    TO lingshu_app;
  END IF;
END $$;
```
