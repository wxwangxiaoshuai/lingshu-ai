
/**
 * 灵枢 AI 分域错误码与统一异常类（SSOT）
 * 所有业务可预期异常均应通过 AppError 静态方法构造，严禁裸抛未分类字符串
 */

export type ErrorCode =
  | 'ASSET_NOT_FOUND'
  | 'ASSET_QUOTA_EXCEEDED'
  | 'ASSET_REVISION_CONFLICT'
  | 'VALIDATION_FAILED'
  | 'SUBSCRIPTION_INACTIVE'
  | 'IDEMPOTENCY_CONFLICT'
  | 'GEO_INVALID_SLUG'
  | 'GEO_RESERVED_SLUG'
  | 'GEO_SLUG_CONFLICT'
  | 'GEO_ANCHOR_NOT_FOUND'
  | 'GEO_ANCHOR_FORCE_OFFLINE'
  | 'GEO_ANCHOR_COMPLIANCE_REQUIRED'
  | 'GEO_ANCHOR_FACTS_INCOMPLETE'
  | 'GEO_STORE_ANCHOR_NOT_FOUND'
  | 'GEO_DESKTOP_PROBE_PLAN_REQUIRED'
  | 'GEO_NO_ELIGIBLE_KEYWORDS'
  | 'GEO_PROBE_QUOTA_EXCEEDED'
  | 'GEO_KEYWORD_LIMIT_EXCEEDED'
  | 'GEO_KEYWORD_NOT_FOUND'
  | 'GEO_TRIAL_DIAGNOSIS_EXHAUSTED'
  | 'GEO_PROBE_RESULT_NOT_FOUND'
  | 'GEO_TRIAL_DRAFT_EXHAUSTED'
  | 'GEO_AUTO_PUBLISH_PLAN_REQUIRED'
  | 'GEO_PLAN_UPGRADE_REQUIRED'
  | 'GEO_CONTENT_NOT_FOUND'
  | 'GEO_CONTENT_COMPLIANCE_BLOCKED'
  | 'GEO_POI_AUDIT_PLAN_REQUIRED'
  | 'GEO_POI_AUDIT_NOT_FOUND'
  | 'GEO_POI_SEARCH_UNAVAILABLE'
  | 'MAP_QUOTA_EXHAUSTED'
  | 'MAP_TRIAL_IMPORT_LOCKED'
  | 'MAP_PROVIDER_UNAVAILABLE'
  | 'MAP_BATCH_NOT_FOUND'
  | 'MAP_STORE_ADDRESS_REQUIRED'
  | 'GEO_RATE_LIMITED'
  | 'GEO_ANCHOR_OFFLINE'
  | 'ATTRIBUTION_RULE_CONFLICT'
  | 'PLAN_QUOTA_EXCEEDED'
  | 'PLAN_UPGRADE_REQUIRED'
  | 'LINK_RESTRICTED'
  | 'VIRAL_ASSET_RESERVATION_CONFLICT'
  | 'VIRAL_APPROVAL_SUPERSEDED'
  | 'VIRAL_TRIAL_QUOTA_EXHAUSTED'
  | 'VIRAL_DIFF_CHECK_BLOCKED'
  | 'VIRAL_RATE_LIMITED'
  | 'VIRAL_SERVICE_UNAVAILABLE'
  | 'STORE_CONTEXT_MISMATCH'
  | 'MODERATION_MODALITY_UNKNOWN'
  | 'MODERATION_NO_CANDIDATE'
  | 'WECOM_PLAN_REQUIRED'
  | 'WECOM_CONNECTION_NOT_FOUND'
  | 'WECOM_CONNECTION_CONFLICT'
  | 'WECOM_PROBE_FAILED'
  | 'WECOM_KF_API_MUTEX_CONFLICT'
  | 'WECOM_CHANNEL_ENTRY_NOT_FOUND'
  | 'WECOM_CHANNEL_CODE_QUOTA_EXCEEDED'
  | 'WECOM_SESSION_NOT_FOUND'
  | 'WECOM_KEYWORD_QUOTA_EXCEEDED'
  | 'WECOM_CONFIG_VERSION_CONFLICT'
  | 'WECOM_TAG_POLICY_CONFLICT'
  | 'WECOM_WEBHOOK_SIGNATURE_INVALID'
  | 'WECOM_GATEWAY_FAILED'
  | 'WECOM_CONNECTION_INACTIVE'
  | 'WECOM_MOMENTS_DAILY_LIMIT_EXCEEDED'
  | 'WECOM_SIDEBAR_ACCESS_DENIED'
  | 'WECOM_SIDEBAR_AI_QUOTA_EXCEEDED'
  | 'WECOM_VERIFY_FILE_CONFLICT'
  | 'WECOM_DOMAIN_PROBE_FAILED'
  | 'WECOM_GROUP_DAILY_LIMIT_EXCEEDED'
  | 'AUTH_UNAUTHORIZED'
  | 'AUTH_FORBIDDEN'
  | 'AUTH_SESSION_EXPIRED'
  | 'AUTH_SMS_RATE_LIMITED'
  | 'AUTH_SMS_INVALID'
  | 'AUTH_INVALID_CREDENTIALS'
  | 'AUTH_ACCOUNT_DISABLED'
  | 'TENANT_NOT_FOUND'
  | 'TENANT_NAME_CONFLICT'
  | 'TENANT_UNVERIFIED'
  | 'TENANT_FROZEN_READONLY'
  | 'KYB_ALREADY_VERIFIED'
  | 'KYB_ATTEMPTS_EXCEEDED'
  | 'KYB_PROVIDER_FAILED'
  | 'KYB_PAYMENT_REQUIRED'
  | 'KYB_CREDIT_CODE_OCCUPIED'
  | 'KYB_FACE_SESSION_INVALID'
  | 'KYB_MANUAL_REVIEW_NOT_ALLOWED'
  | 'KYB_INVALID_STATE'
  | 'KYB_SELF_REVOKE_RATE_LIMITED'
  | 'KYB_PROVIDER_UNAVAILABLE'
  | 'FILE_SCENE_NOT_REGISTERED'
  | 'FILE_SCENE_SERVER_ONLY'
  | 'FILE_POLICY_VIOLATION'
  | 'FILE_PENDING_LIMIT_EXCEEDED'
  | 'FILE_NOT_FOUND'
  | 'FILE_NOT_CONFIRMED'
  | 'FILE_UPLOAD_VERIFY_FAILED'
  | 'STORAGE_PROVIDER_UNAVAILABLE'
  | 'BILLING_INSUFFICIENT_CREDITS'
  | 'BILLING_INSUFFICIENT_TELECOM'
  | 'BILLING_INVALID_TRANSITION'
  | 'BILLING_IDEMPOTENCY_CONFLICT'
  | 'BILLING_QUOTE_UNAVAILABLE'
  | 'BILLING_QUOTE_MISSING'
  | 'BILLING_QUOTE_EXPIRED'
  | 'BILLING_QUOTE_INTEGRITY_FAILED'
  | 'PLAN_POLICY_UNAVAILABLE'
  | 'CREDIT_ACCOUNT_FROZEN'
  | 'CREDIT_HOLD_NOT_FOUND'
  | 'CREDIT_HOLD_ALREADY_RELEASED'
  | 'CREDIT_HOLD_LIMIT_EXCEEDED'
  | 'CREDIT_REFUND_EXCEEDS_CONSUMED'
  | 'CREDIT_BUCKET_ALREADY_CONSUMED'
  | 'CREDIT_INSUFFICIENT_AVAILABLE_FOR_REVOKE'
  | 'CREDIT_INSUFFICIENT_BALANCE_FOR_ADJUST'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_ALREADY_PAID'
  | 'ORDER_CLOSED'
  | 'ORDER_EXPIRED'
  | 'ORDER_INVALID_STATE'
  | 'ORDER_SNAPSHOT_CONFLICT'
  | 'ORDER_FULFILLMENT_NOT_REGISTERED'
  | 'PAYMENT_CHANNEL_UNAVAILABLE'
  | 'PAYMENT_SIGNATURE_INVALID'
  | 'PAYMENT_AMOUNT_MISMATCH'
  | 'PAYMENT_GATEWAY_FAILED'
  | 'REFUND_NOT_ALLOWED'
  | 'REFUND_AMOUNT_EXCEEDED'
  | 'CATALOG_SKU_NOT_FOUND'
  | 'CATALOG_SKU_CODE_CONFLICT'
  | 'CATALOG_PLAN_ACTIVE_CONFLICT'
  | 'CATALOG_VERSION_NOT_FOUND'
  | 'CATALOG_CONTACT_SALES_ONLY'
  | 'PRICING_METER_NOT_FOUND'
  | 'PRICING_METER_KEY_CONFLICT'
  | 'PRICING_VERSION_NOT_FOUND'
  | 'METERING_HOLD_RELEASE_NOT_ALLOWED'
  | 'SUBSCRIPTION_NOT_ACTIVE'
  | 'SUBSCRIPTION_ELIGIBILITY_DENIED'
  | 'SUBSCRIPTION_PROMO_ORDER_EXISTS'
  | 'SUBSCRIPTION_UPGRADE_NOT_ALLOWED'
  | 'SUBSCRIPTION_DOWNGRADE_NOT_ALLOWED'
  | 'SUBSCRIPTION_REFUND_BLOCKED'
  | 'COMPLIANCE_BLOCKED'
  | 'COMPLIANCE_UNAVAILABLE'
  | 'COMPLIANCE_DICT_NOT_FOUND'
  | 'COMPLIANCE_WORD_NOT_FOUND'
  | 'COMPLIANCE_WHITELIST_NOT_ALLOWED'
  | 'COMPLIANCE_QUOTA_EXCEEDED'
  | 'COMPLIANCE_POLICY_OUT_OF_RANGE'
  | 'COMPLIANCE_CANDIDATE_NOT_FOUND'
  | 'A2UI_GUARD_VIOLATION'
  | 'HANDOFF_LOOP_DETECTED'
  | 'HANDOFF_INVALID_TRANSITION'
  | 'DESKTOP_OFFLINE'
  | 'DESKTOP_PAUSED'
  | 'DESKTOP_SLOT_BUSY'
  | 'DESKTOP_REJECTED'
  | 'DESKTOP_QUOTA_EXCEEDED'
  | 'DESKTOP_RPC_FAILED'
  | 'DESKTOP_RPC_TIMEOUT'
  | 'SOCKET_NOT_FOUND'
  | 'LAST_ACTIVE_STORE_PROTECTED'
  | 'STORE_HAS_MEMBERS'
  | 'STORE_FROZEN'
  | 'INVITE_INVALID_OR_EXPIRED'
  | 'JOIN_REQUEST_DUPLICATE'
  | 'JOB_QUEUE_NOT_FOUND'
  | 'JOB_NOT_FOUND'
  | 'JOB_SCHEDULER_NOT_FOUND'
  | 'JOB_DLQ_REPLAY_FAILED'
  | 'JOB_ENVELOPE_INVALID'
  | 'JOB_DELIVERY_CONFLICT'
  | 'JOB_TENANT_MISMATCH'
  | 'MODEL_ABORTED'
  | 'MODEL_ASYNC_JOB_NOT_FOUND'
  | 'MODEL_ASYNC_JOB_TIMEOUT'
  | 'MODEL_BATCH_LIMIT_EXCEEDED'
  | 'MODEL_CAPABILITY_MISMATCH'
  | 'MODEL_CAPABILITY_UNAVAILABLE'
  | 'MODEL_CIRCUIT_OPEN'
  | 'MODEL_EMBEDDING_DIMENSION_MISMATCH'
  | 'MODEL_MEDIA_TRANSFER_FAILED'
  | 'MODEL_METER_INACTIVE'
  | 'MODEL_NOT_FOUND'
  | 'MODEL_OUTPUT_BLOCKED'
  | 'MODEL_PROFILE_NOT_FOUND'
  | 'MODEL_PROVIDER_UNAVAILABLE'
  | 'PROVIDER_MISCONFIGURED'
  | 'PROVIDER_DOMAIN_UNSUPPORTED'
  | 'PROVIDER_DOMAIN_CREDENTIAL_MISSING'
  | 'MODEL_POLICY_IMPACT_BLOCKED'
  | 'MODEL_POLICY_BACKUP_CONFIRM_REQUIRED'
  | 'MODEL_POLICY_BRIDGE_REFERENCED'
  | 'MODEL_POLICY_CONTRACT_VIOLATION'
  | 'MODEL_RATE_LIMITED'
  | 'MODEL_RUNTIME_CAPABILITY_RESERVED'
  | 'MODEL_STRUCTURED_OUTPUT_FAILED'
  | 'MODEL_UNSUPPORTED_MEDIA_TYPE'
  | 'KB_NOT_FOUND'
  | 'KB_DOCUMENT_NOT_FOUND'
  | 'KB_DOCUMENT_SOURCE_MISSING'
  | 'KB_CHUNK_NOT_FOUND'
  | 'KB_QUOTA_EXCEEDED'
  | 'KB_GUARDRAIL_EXCEEDED'
  | 'KB_DUPLICATE_DOCUMENT'
  | 'KB_REINDEX_IN_PROGRESS'
  | 'KB_DOCUMENT_UNSAFE'
  | 'KB_PLATFORM_MOUNT_REQUIRED'
  | 'AGENT_SESSION_NOT_FOUND'
  | 'AGENT_SESSION_ARCHIVED'
  | 'AGENT_SESSION_COLD_ARCHIVED'
  | 'AGENT_SESSION_BUSY'
  | 'AGENT_DELEGATION_NOT_FOUND'
  | 'AGENT_DELEGATION_INVALID_STATE'
  | 'AGENT_HANDOFF_NOT_FOUND'
  | 'AGENT_SESSION_QUEUE_FULL'
  | 'AGENT_CONCURRENCY_LIMITED'
  | 'AGENT_BUDGET_EXCEEDED'
  | 'AGENT_GUARD_TRIPPED'
  | 'AGENT_MAX_STEPS_EXCEEDED'
  | 'AGENT_LOOP_DETECTED'
  | 'AGENT_TOOL_CIRCUIT_OPEN'
  | 'AGENT_RUN_TIMEOUT'
  | 'AGENT_LOCK_LOST'
  | 'AGENT_WORKER_CRASHED'
  | 'AGENT_SSE_CAPACITY_EXCEEDED'
  | 'AGENT_PRESET_INVALID'
  | 'AGENT_PRESET_NOT_FOUND'
  | 'AGENT_RUN_NOT_FOUND'
  | 'AGENT_STREAM_EXPIRED'
  | 'AGENT_WORKER_UNAVAILABLE'
  | 'AGENT_ADMIN_KILLED'
  | 'AGENT_CIRCUIT_OPEN'
  | 'AGENT_TOOL_NOT_REGISTERED'
  | 'AGENT_PRESET_CODE_CONFLICT'
  | 'AGENT_PRESET_PROTECTED'
  | 'AGENT_PRESET_VERSION_NOT_FOUND'
  | 'AGENT_PRESET_DRAFT_EXISTS'
  | 'AGENT_PRESET_VERSION_LOCKED'
  | 'AGENT_PRESET_VERSION_IMMUTABLE'
  | 'AGENT_PRESET_VERSION_CONFLICT'
  | 'AGENT_PRESET_ROUTING_UNAVAILABLE'
  | 'AGENT_PRESET_PUBLISH_REQUIRED_BEFORE_CANARY'
  | 'AGENT_PRESET_CANARY_ALREADY_ACTIVE'
  | 'AGENT_TEST_SESSION_STALE'
  | 'AGENT_SKILL_LOCKED'
  | 'AGENT_SKILL_LIMIT_EXCEEDED'
  | 'AGENT_SKILL_NOT_FOUND'
  | 'AGENT_ORCHESTRATOR_LOCKED'
  | 'AGENT_PINNED_SKILL_LIMIT_EXCEEDED'
  | 'SKILL_CATEGORY_FORBIDDEN'
  | 'AGENT_MEMORY_NOT_FOUND'
  | 'PERSONAL_MEMORY_LIMIT_REACHED'
  | 'ROUTINE_NOT_FOUND'
  | 'ROUTINE_DUPLICATE_PROBE'
  | 'ROUTINE_LIMIT_EXCEEDED'
  | 'TURN_MAX_RETRIES_EXCEEDED'
  | 'AGENT_TURN_FENCING_LOST'
  | 'AGENT_THREAD_STATE_CONFLICT'
  | 'AGENT_TURN_NOT_FOUND'
  | 'AGENT_TURN_REQUEST_CONFLICT'
  | 'AGENT_THREAD_NOT_FOUND'
  | 'TURN_NOT_RETRYABLE'
  | 'THREAD_BUSY'
  | 'MEDIA_DURATION_EXCEEDED'
  | 'ATTACHMENT_MATERIALIZE_FAILED'
  | 'ASSET_NOT_ACCESSIBLE'
  | 'ASSET_UNAVAILABLE'
  | 'ASSET_COMPLIANCE_BLOCKED'
  | 'HITL_APPROVAL_NOT_FOUND'
  | 'HITL_APPROVAL_ALREADY_DECIDED'
  | 'HITL_APPROVAL_EXPIRED'
  | 'HITL_EDIT_NOT_SUPPORTED'
  | 'HITL_PROGRESSIVE_TRUST_FORBIDDEN'
  | 'CONNECTOR_NOT_FOUND'
  | 'CONNECTOR_SLUG_CONFLICT'
  | 'CONNECTOR_DISABLED'
  | 'CONNECTOR_LIMIT_EXCEEDED'
  | 'CONNECTOR_TRANSPORT_FORBIDDEN'
  | 'CONNECTOR_SSRF_BLOCKED'
  | 'CONNECTOR_AUTH_REQUIRED'
  | 'CONNECTOR_AUTH_REQUEST_NOT_FOUND'
  | 'CONNECTOR_AUTH_REQUEST_EXPIRED'
  | 'CONNECTOR_CIRCUIT_OPEN'
  | 'CONNECTOR_TOOL_FAILED'
  | 'CONNECTOR_TOOL_NOT_FOUND'
  | 'CONNECTOR_L3_OVERRIDE_FORBIDDEN'
  | 'CONNECTOR_PLATFORM_CREDENTIAL_FORBIDDEN'
  | 'CONNECTOR_METER_INVALID'
  | 'CONNECTOR_PLAN_UPGRADE_REQUIRED'
  | 'TOOL_RESPONSE_TOO_LARGE'
  | 'OAUTH_STATE_INVALID'
  | 'OAUTH_DISCOVERY_FAILED'
  | 'OAUTH_TOKEN_EXCHANGE_FAILED'
  | 'LEAD_NOT_FOUND'
  | 'LEAD_ATTRIBUTION_RULE_NOT_FOUND'
  | 'LEAD_ATTRIBUTION_RULE_CONFLICT'
  | 'LEAD_CSV_IMPORT_LIMIT_EXCEEDED'
  | 'DASHBOARD_PIN_LIMIT_REACHED'
  | 'DASHBOARD_PIN_NOT_FOUND'
  | 'RESOURCE_NOT_FOUND'
  | 'LEASE_LOST'
  | 'LEASE_UNAVAILABLE'
  | 'LEASE_CLOSED'
  | 'RESOURCE_CONFLICT'
  | 'RATE_LIMITED'
  | 'SYS_INTERNAL_ERROR';

export type ErrorAction =
  | 'REAUTH'
  | 'TOPUP_CREDITS'
  | 'TOPUP_TELECOM'
  | 'REWRITE_COMPLIANCE'
  | 'RECONNECT_DESKTOP'
  | 'COMPLETE_KYB'
  | 'UPGRADE_PLAN';

export interface AppErrorOptions {
  code: ErrorCode;
  httpStatus: number;
  message: string;
  retryable?: boolean;
  action?: ErrorAction;
  fieldErrors?: Record<string, string[]>;
  /** 可安全透传给前端的结构化业务上下文（如配额用量），严禁放堆栈或敏感信息 */
  meta?: Record<string, unknown>;
  /** 仅写入内部结构化日志，绝不透传给前端 */
  detail?: unknown;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly action?: ErrorAction;
  readonly fieldErrors?: Record<string, string[]>;
  readonly meta?: Record<string, unknown>;
  readonly detail?: unknown;

  constructor(opts: AppErrorOptions) {
    super(opts.message);
    this.name = 'AppError';
    this.code = opts.code;
    this.httpStatus = opts.httpStatus;
    this.retryable = opts.retryable ?? false;
    this.action = opts.action;
    this.fieldErrors = opts.fieldErrors;
    this.meta = opts.meta;
    this.detail = opts.detail;
  }

  static of(opts: AppErrorOptions): AppError {
    return new AppError(opts);
  }

  static validation(fieldErrors: Record<string, string[]>, message = '请求参数校验失败'): AppError {
    return new AppError({
      code: 'VALIDATION_FAILED',
      httpStatus: 422,
      message,
      fieldErrors,
    });
  }

  static unauthorized(message = '请先登录后再继续操作'): AppError {
    return new AppError({
      code: 'AUTH_UNAUTHORIZED',
      httpStatus: 401,
      message,
      action: 'REAUTH',
    });
  }

  static sessionExpired(message = '登录状态已过期，请重新登录'): AppError {
    return new AppError({
      code: 'AUTH_SESSION_EXPIRED',
      httpStatus: 401,
      message,
      action: 'REAUTH',
    });
  }

  static invalidCredentials(message = '手机号或密码错误，请核对后重试'): AppError {
    return new AppError({
      code: 'AUTH_INVALID_CREDENTIALS',
      httpStatus: 401,
      message,
    });
  }

  static accountDisabled(message = '当前账号已停用，请联系管理员'): AppError {
    return new AppError({
      code: 'AUTH_ACCOUNT_DISABLED',
      httpStatus: 403,
      message,
    });
  }

  static smsRateLimited(message = '获取验证码过于频繁，请稍后重试', retryAfterSeconds?: number): AppError {
    return new AppError({
      code: 'AUTH_SMS_RATE_LIMITED',
      httpStatus: 429,
      message,
      retryable: true,
      detail: retryAfterSeconds !== undefined ? { retryAfterSeconds } : undefined,
    });
  }

  static smsInvalid(message = '验证码无效或已过期，请重新获取'): AppError {
    return new AppError({
      code: 'AUTH_SMS_INVALID',
      httpStatus: 422,
      message,
    });
  }

  static tenantUnverified(message = '开通直播与 AI 外呼需完成企业认证'): AppError {
    return new AppError({
      code: 'TENANT_UNVERIFIED',
      httpStatus: 403,
      message,
      action: 'COMPLETE_KYB',
    });
  }

  static forbidden(message = '当前账号无权执行此操作'): AppError {
    return new AppError({
      code: 'AUTH_FORBIDDEN',
      httpStatus: 403,
      message,
    });
  }

  static notFound(message = '请求的资源不存在'): AppError {
    return new AppError({
      code: 'RESOURCE_NOT_FOUND',
      httpStatus: 404,
      message,
    });
  }

  static conflict(message: string, code: ErrorCode = 'RESOURCE_CONFLICT'): AppError {
    return new AppError({
      code,
      httpStatus: 409,
      message,
    });
  }

  static insufficientCredits(message = '算力积分不足，请购买加油包或升级套餐', detail?: unknown): AppError {
    return new AppError({
      code: 'BILLING_INSUFFICIENT_CREDITS',
      httpStatus: 402,
      message,
      action: 'TOPUP_CREDITS',
      detail,
    });
  }

  static complianceBlocked(message = '内容触发合规闸门拦截，请修改后再试', detail?: unknown): AppError {
    return new AppError({
      code: 'COMPLIANCE_BLOCKED',
      httpStatus: 422,
      message,
      action: 'REWRITE_COMPLIANCE',
      detail,
    });
  }

  /** 合规校验依赖不可用时的 fail-closed 异常（绝不静默放行） */
  static complianceUnavailable(message = '合规校验服务暂不可用，请稍后重试', detail?: unknown): AppError {
    return new AppError({
      code: 'COMPLIANCE_UNAVAILABLE',
      httpStatus: 503,
      message,
      retryable: true,
      detail,
    });
  }

  static desktopOffline(message = '目标桌面执行端当前离线，请先检查连接状态'): AppError {
    return new AppError({
      code: 'DESKTOP_OFFLINE',
      httpStatus: 503,
      message,
      retryable: true,
      action: 'RECONNECT_DESKTOP',
    });
  }

  static rateLimited(
    message = '请求过于频繁，请稍后再试',
    detail?: Record<string, unknown>,
  ): AppError {
    return new AppError({
      code: 'RATE_LIMITED',
      httpStatus: 429,
      message,
      retryable: true,
      detail,
    });
  }

  /** 对外脱敏兜底异常：绝不暴露内部堆栈、SQL 或表名 */
  static internal(detail?: unknown): AppError {
    return new AppError({
      code: 'SYS_INTERNAL_ERROR',
      httpStatus: 500,
      message: '系统繁忙，请稍后重试',
      retryable: true,
      detail,
    });
  }
}

/**
 * 这些 403 不是“无访问权限”。
 * 认证、冻结、额度、套餐等业务拒绝留在当前页原位处理。
 */
const PORTAL_FORBIDDEN_KEEP_CODES = new Set<string>([
  'TENANT_UNVERIFIED',
  'TENANT_FROZEN_READONLY',
  'STORE_FROZEN',
  'KB_QUOTA_EXCEEDED',
  'KB_PLATFORM_MOUNT_REQUIRED',
  'CREDIT_ACCOUNT_FROZEN',
  'BILLING_INSUFFICIENT_CREDITS',
  'BILLING_INSUFFICIENT_TELECOM',
  'CATALOG_CONTACT_SALES_ONLY',
  'SUBSCRIPTION_NOT_ACTIVE',
  'SUBSCRIPTION_ELIGIBILITY_DENIED',
  'SUBSCRIPTION_UPGRADE_NOT_ALLOWED',
  'SUBSCRIPTION_DOWNGRADE_NOT_ALLOWED',
  'SUBSCRIPTION_REFUND_BLOCKED',
  'SUBSCRIPTION_PROMO_ORDER_EXISTS',
  'FILE_SCENE_SERVER_ONLY',
  'FILE_POLICY_VIOLATION',
  'KYB_ATTEMPTS_EXCEEDED',
  'KYB_MANUAL_REVIEW_NOT_ALLOWED',
  'KYB_PAYMENT_REQUIRED',
  'LAST_ACTIVE_STORE_PROTECTED',
  'STORE_HAS_MEMBERS',
  // 连接器与技能业务拒绝（SSRF/平台托管凭证/L3 覆写/平台锁定技能等）应留在弹窗内提示，不能整页跳 /forbidden
  'CONNECTOR_SSRF_BLOCKED',
  'CONNECTOR_TRANSPORT_FORBIDDEN',
  'CONNECTOR_L3_OVERRIDE_FORBIDDEN',
  'CONNECTOR_PLATFORM_CREDENTIAL_FORBIDDEN',
  'AGENT_SKILL_LOCKED',
  'SKILL_CATEGORY_FORBIDDEN',
  'ROUTINE_LIMIT_EXCEEDED',
  'GEO_DESKTOP_PROBE_PLAN_REQUIRED',
  'GEO_TRIAL_DIAGNOSIS_EXHAUSTED',
  'GEO_TRIAL_DRAFT_EXHAUSTED',
  'GEO_AUTO_PUBLISH_PLAN_REQUIRED',
  'GEO_PLAN_UPGRADE_REQUIRED',
  'GEO_POI_AUDIT_PLAN_REQUIRED',
  'GEO_ANCHOR_FORCE_OFFLINE',
  'VIRAL_TRIAL_QUOTA_EXHAUSTED',
  'PLAN_QUOTA_EXCEEDED',
  'PLAN_UPGRADE_REQUIRED',
  'WECOM_PLAN_REQUIRED',
  'WECOM_SIDEBAR_AI_QUOTA_EXCEEDED',
]);

/**
 * 只有 401 结束当前门户会话并回到登录页。
 * 密码错误留在登录表单。403 一律不在这里处理。
 */
export function shouldEndPortalSession(
  httpStatus: number,
  code: string | undefined,
  skipAuthRedirect = false,
): boolean {
  if (skipAuthRedirect || httpStatus !== 401) return false;
  return code !== 'AUTH_INVALID_CREDENTIALS';
}

/**
 * 403 只进入无权限页，不退出登录。
 * 认证、冻结、额度、套餐等业务拒绝返回 false，留在当前页。
 */
export function shouldOpenForbiddenPage(
  httpStatus: number,
  code: string | undefined,
  skipAuthRedirect = false,
): boolean {
  if (skipAuthRedirect || httpStatus !== 403) return false;
  if (code !== undefined && PORTAL_FORBIDDEN_KEEP_CODES.has(code)) return false;
  return true;
}

export class LeaseError extends AppError {
  constructor(code: 'LEASE_LOST' | 'LEASE_UNAVAILABLE' | 'LEASE_CLOSED') {
    const unavailable = code === 'LEASE_UNAVAILABLE';
    super({ code, httpStatus: unavailable ? 503 : 409,
      message: unavailable ? '租约服务暂不可用' : '任务执行权已结束' });
  }
}
