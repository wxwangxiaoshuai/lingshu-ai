import { createDecipheriv, randomBytes, sign, verify } from 'node:crypto';
import { AppError, type Logger, type PaymentChannelCode } from '@lingshu/shared';
import type {
  ChannelPaymentResult,
  ChannelRefundResult,
  CloseTransactionResult,
  CreatePrepayInput,
  CreatePrepayOutput,
  CreateRefundInput,
  PaymentChannelPort,
  VerifyCallbackInput,
} from './payment-channel.port.js';

export const WECHAT_MIN_UNIT_MICROS = 10_000;
export const MOCK_WECHAT_SIGNATURE_HEADER = 'x-mock-signature';
export const MOCK_WECHAT_VALID_SIGNATURE = 'mock_valid_wechat_sig';

const WECHAT_API_BASE = 'https://api.mch.weixin.qq.com';
const WECHAT_REQUEST_TIMEOUT_MS = 10_000;

export interface WechatPayProdConfig {
  readonly mchId: string;
  readonly appId: string;
  readonly serialNo: string;
  readonly privateKey: string;
  readonly apiV3Key: string;
  readonly platformPublicKey: string;
  /** 可选多证书/公钥映射（按 Wechatpay-Serial 索引），支持微信平台证书平滑轮换 */
  readonly platformPublicKeys?: Readonly<Record<string, string>>;
  readonly notifyUrl: string;
  readonly refundNotifyUrl: string;
}

/** 构造微信支付 v3 请求签名（WECHATPAY2-SHA256-RSA2048） */
export function buildWechatAuthorizationHeader(params: {
  readonly method: string;
  readonly urlPath: string;
  readonly body: string;
  readonly mchId: string;
  readonly serialNo: string;
  readonly privateKeyPem: string;
  readonly timestamp?: string;
  readonly nonce?: string;
}): string {
  const timestamp = params.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonce = params.nonce ?? randomBytes(16).toString('hex');
  const message = `${params.method.toUpperCase()}\n${params.urlPath}\n${timestamp}\n${nonce}\n${params.body}\n`;
  const normalizedKey = params.privateKeyPem.replace(/\\n/g, '\n');
  const signature = sign('RSA-SHA256', Buffer.from(message, 'utf8'), normalizedKey).toString('base64');
  return `WECHATPAY2-SHA256-RSA2048 mchid="${params.mchId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${params.serialNo}",signature="${signature}"`;
}

/** 校验微信支付 v3 回调签名（含 5 分钟防重放窗口，使用精确 Raw Body） */
export function verifyWechatSignature(params: {
  readonly rawBody: string;
  readonly timestamp: string;
  readonly nonce: string;
  readonly signatureBase64: string;
  readonly platformPublicKeyPem: string;
  readonly nowMs?: number;
}): boolean {
  const tsSec = Number(params.timestamp);
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > 300) {
    return false;
  }
  const message = `${params.timestamp}\n${params.nonce}\n${params.rawBody}\n`;
  const normalizedKey = params.platformPublicKeyPem.replace(/\\n/g, '\n');
  try {
    return verify(
      'RSA-SHA256',
      Buffer.from(message, 'utf8'),
      normalizedKey,
      Buffer.from(params.signatureBase64, 'base64'),
    );
  } catch {
    return false;
  }
}

/** 格式化为微信支付 v3 要求的无毫秒 RFC3339 时间字符串（Asia/Shanghai +08:00） */
export function formatWechatRfc3339(date: Date): string {
  const shanghaiMs = date.getTime() + 8 * 60 * 60_000;
  const d = new Date(shanghaiMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+08:00`;
}

function isRetryableWechatHttpStatus(status: number): boolean {
  return status >= 500 || status === 429 || status === 408;
}

/** 解密微信支付 v3 AEAD_AES_256_GCM 回调密文 */
export function decryptWechatAesGcm(params: {
  readonly ciphertextBase64: string;
  readonly nonce: string;
  readonly associatedData: string;
  readonly apiV3Key: string;
}): string {
  const buf = Buffer.from(params.ciphertextBase64, 'base64');
  if (buf.length <= 16) {
    throw AppError.of({
      code: 'PAYMENT_SIGNATURE_INVALID',
      httpStatus: 400,
      message: '微信回调密文长度非法',
    });
  }
  // 微信支付 v3 规范：密文末尾 16 字节为 GCM AuthTag
  const authTag = buf.subarray(buf.length - 16);
  const encrypted = buf.subarray(0, buf.length - 16);
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(params.apiV3Key, 'utf8'),
      Buffer.from(params.nonce, 'utf8'),
    );
    decipher.setAAD(Buffer.from(params.associatedData, 'utf8'));
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    throw AppError.of({
      code: 'PAYMENT_SIGNATURE_INVALID',
      httpStatus: 400,
      message: '微信回调密文解密失败',
    });
  }
}

function getHeader(headers: Record<string, string | string[] | undefined>, name: string): string {
  const lower = name.toLowerCase();
  const val = headers[lower] ?? headers[name];
  if (Array.isArray(val)) return val[0] ?? '';
  return typeof val === 'string' ? val : '';
}

function microsToFen(amountMicros: number): number {
  return Math.trunc(amountMicros / WECHAT_MIN_UNIT_MICROS);
}

function fenToMicros(fen: number): number {
  return Math.trunc(fen) * WECHAT_MIN_UNIT_MICROS;
}

/** Mock 微信支付内存状态机（供开发联调与自动化集成测试可控模拟各类极端边界） */
export interface MockWechatTxState {
  readonly outTradeNo: string;
  readonly channelCode: PaymentChannelCode;
  readonly amountMicros: number;
  tradeState: 'PENDING' | 'PAID' | 'CLOSED' | 'FAILED';
  providerTransactionId?: string;
  paidAt?: Date;
}

export interface MockWechatRefundState {
  readonly outRefundNo: string;
  readonly outTradeNo: string;
  readonly refundAmountMicros: number;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CLOSED';
  providerRefundId: string;
  refundedAt?: Date;
  failReason?: string;
}

export interface MockWechatGatewayState {
  readonly transactions: Map<string, MockWechatTxState>;
  readonly refunds: Map<string, MockWechatRefundState>;
  readonly calls: {
    createPrepay: number;
    queryTransaction: number;
    closeTransaction: number;
    createRefund: number;
    queryRefund: number;
  };
  nextPrepayError: AppError | null;
  nextRefundError: AppError | null;
  syncRefundTerminal: boolean;
  markPaid(outTradeNo: string, opts?: { readonly paidAt?: Date; readonly providerTransactionId?: string }): ChannelPaymentResult;
  markRefunded(outRefundNo: string, opts?: { readonly status?: 'SUCCEEDED' | 'FAILED'; readonly failReason?: string }): ChannelRefundResult;
  reset(): void;
}

export function createMockWechatGatewayState(): MockWechatGatewayState {
  const transactions = new Map<string, MockWechatTxState>();
  const refunds = new Map<string, MockWechatRefundState>();
  const calls = {
    createPrepay: 0,
    queryTransaction: 0,
    closeTransaction: 0,
    createRefund: 0,
    queryRefund: 0,
  };

  return {
    transactions,
    refunds,
    calls,
    nextPrepayError: null,
    nextRefundError: null,
    syncRefundTerminal: false,

    markPaid(outTradeNo, opts) {
      const tx = transactions.get(outTradeNo);
      const paidAt = opts?.paidAt ?? new Date();
      const providerTransactionId = opts?.providerTransactionId ?? `wx_tx_${outTradeNo}`;
      const amountMicros = tx?.amountMicros ?? 0;
      if (tx) {
        tx.tradeState = 'PAID';
        tx.paidAt = paidAt;
        tx.providerTransactionId = providerTransactionId;
      } else {
        transactions.set(outTradeNo, {
          outTradeNo,
          channelCode: 'WECHAT_NATIVE',
          amountMicros,
          tradeState: 'PAID',
          providerTransactionId,
          paidAt,
        });
      }
      return {
        outTradeNo,
        providerTransactionId,
        paidAmountMicros: amountMicros,
        paidAt,
        tradeState: 'PAID',
      };
    },

    markRefunded(outRefundNo, opts) {
      const rfd = refunds.get(outRefundNo);
      const status = opts?.status ?? 'SUCCEEDED';
      const refundedAt = new Date();
      if (rfd) {
        rfd.status = status;
        rfd.refundedAt = refundedAt;
        rfd.failReason = opts?.failReason;
      }
      return {
        outRefundNo,
        providerRefundId: rfd?.providerRefundId ?? `wx_rfd_${outRefundNo}`,
        refundAmountMicros: rfd?.refundAmountMicros ?? 0,
        status,
        refundedAt,
        failReason: opts?.failReason,
      };
    },

    reset() {
      transactions.clear();
      refunds.clear();
      calls.createPrepay = 0;
      calls.queryTransaction = 0;
      calls.closeTransaction = 0;
      calls.createRefund = 0;
      calls.queryRefund = 0;
      this.nextPrepayError = null;
      this.nextRefundError = null;
      this.syncRefundTerminal = false;
    },
  };
}

function createMockWechatAdapter(
  channelCode: 'WECHAT_NATIVE' | 'WECHAT_JSAPI',
  state: MockWechatGatewayState,
): PaymentChannelPort {
  return {
    channelCode,
    channelFamily: 'wechat',
    mode: 'mock',
    minUnitMicros: WECHAT_MIN_UNIT_MICROS,
    supportsRefund: true,

    async createPrepay(input: CreatePrepayInput): Promise<CreatePrepayOutput> {
      state.calls.createPrepay += 1;
      if (state.nextPrepayError) {
        const err = state.nextPrepayError;
        state.nextPrepayError = null;
        throw err;
      }
      state.transactions.set(input.outTradeNo, {
        outTradeNo: input.outTradeNo,
        channelCode,
        amountMicros: input.amountMicros,
        tradeState: 'PENDING',
      });
      if (channelCode === 'WECHAT_NATIVE') {
        return {
          payParams: {
            channelCode,
            codeUrl: `weixin://wxpay/bizpayurl?pr=mock_${input.outTradeNo}`,
          },
        };
      }
      return {
        payParams: {
          channelCode,
          prepayId: `wx_prepay_${input.outTradeNo}`,
          timeStamp: String(Math.floor(Date.now() / 1000)),
          nonceStr: randomBytes(8).toString('hex'),
          package: `prepay_id=wx_prepay_${input.outTradeNo}`,
          signType: 'RSA',
          paySign: `mock_sign_${input.outTradeNo}`,
        },
      };
    },

    async queryTransaction(input): Promise<ChannelPaymentResult> {
      state.calls.queryTransaction += 1;
      const tx = state.transactions.get(input.outTradeNo);
      if (!tx) {
        return {
          outTradeNo: input.outTradeNo,
          providerTransactionId: '',
          paidAmountMicros: 0,
          paidAt: new Date(),
          tradeState: 'CLOSED',
        };
      }
      return {
        outTradeNo: tx.outTradeNo,
        providerTransactionId: tx.providerTransactionId ?? `wx_tx_${tx.outTradeNo}`,
        paidAmountMicros: tx.amountMicros,
        paidAt: tx.paidAt ?? new Date(),
        tradeState: tx.tradeState,
      };
    },

    async closeTransaction(input): Promise<CloseTransactionResult> {
      state.calls.closeTransaction += 1;
      const tx = state.transactions.get(input.outTradeNo);
      if (!tx) return { status: 'CLOSED' };
      if (tx.tradeState === 'PAID') {
        return {
          status: 'ALREADY_PAID',
          paymentResult: {
            outTradeNo: tx.outTradeNo,
            providerTransactionId: tx.providerTransactionId ?? `wx_tx_${tx.outTradeNo}`,
            paidAmountMicros: tx.amountMicros,
            paidAt: tx.paidAt ?? new Date(),
            tradeState: 'PAID',
          },
        };
      }
      tx.tradeState = 'CLOSED';
      return { status: 'CLOSED' };
    },

    async verifyAndParsePayCallback(input: VerifyCallbackInput): Promise<ChannelPaymentResult> {
      const sig = getHeader(input.headers, MOCK_WECHAT_SIGNATURE_HEADER);
      if (sig !== MOCK_WECHAT_VALID_SIGNATURE) {
        throw AppError.of({
          code: 'PAYMENT_SIGNATURE_INVALID',
          httpStatus: 401,
          message: '支付回调签名校验失败',
        });
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(input.rawBody) as Record<string, unknown>;
      } catch {
        throw AppError.of({
          code: 'PAYMENT_SIGNATURE_INVALID',
          httpStatus: 400,
          message: '支付回调报文格式无效',
        });
      }
      const outTradeNo = typeof parsed.outTradeNo === 'string' ? parsed.outTradeNo : '';
      const providerTransactionId =
        typeof parsed.providerTransactionId === 'string' && parsed.providerTransactionId
          ? parsed.providerTransactionId
          : `wx_tx_${outTradeNo}`;
      const paidAmountMicros = Number(parsed.paidAmountMicros);
      const paidAt = typeof parsed.paidAt === 'string' ? new Date(parsed.paidAt) : new Date();
      if (!outTradeNo || !Number.isInteger(paidAmountMicros) || paidAmountMicros < 0) {
        throw AppError.of({
          code: 'VALIDATION_FAILED',
          httpStatus: 400,
          message: '支付回调缺少必要业务字段',
        });
      }
      const tradeState =
        parsed.tradeState === 'PENDING' || parsed.tradeState === 'CLOSED' || parsed.tradeState === 'FAILED'
          ? parsed.tradeState
          : 'PAID';
      return {
        outTradeNo,
        providerTransactionId,
        paidAmountMicros,
        paidAt,
        tradeState,
      };
    },

    async createRefund(input: CreateRefundInput): Promise<ChannelRefundResult> {
      state.calls.createRefund += 1;
      if (state.nextRefundError) {
        const err = state.nextRefundError;
        state.nextRefundError = null;
        throw err;
      }
      const status = state.syncRefundTerminal ? 'SUCCEEDED' : 'PENDING';
      const providerRefundId = `wx_rfd_${input.outRefundNo}`;
      const refundedAt = status === 'SUCCEEDED' ? new Date() : undefined;
      state.refunds.set(input.outRefundNo, {
        outRefundNo: input.outRefundNo,
        outTradeNo: input.outTradeNo,
        refundAmountMicros: input.refundAmountMicros,
        status,
        providerRefundId,
        refundedAt,
      });
      return {
        outRefundNo: input.outRefundNo,
        providerRefundId,
        refundAmountMicros: input.refundAmountMicros,
        status,
        refundedAt,
      };
    },

    async queryRefund(input): Promise<ChannelRefundResult> {
      state.calls.queryRefund += 1;
      const rfd = state.refunds.get(input.outRefundNo);
      if (!rfd) {
        return {
          outRefundNo: input.outRefundNo,
          providerRefundId: '',
          refundAmountMicros: 0,
          status: 'NOT_FOUND',
          failReason: 'CHANNEL_REFUND_NOT_FOUND',
        };
      }
      return {
        outRefundNo: rfd.outRefundNo,
        providerRefundId: rfd.providerRefundId,
        refundAmountMicros: rfd.refundAmountMicros,
        status: rfd.status,
        refundedAt: rfd.refundedAt,
        failReason: rfd.failReason,
      };
    },

    async verifyAndParseRefundCallback(input: VerifyCallbackInput): Promise<ChannelRefundResult> {
      const sig = getHeader(input.headers, MOCK_WECHAT_SIGNATURE_HEADER);
      if (sig !== MOCK_WECHAT_VALID_SIGNATURE) {
        throw AppError.of({
          code: 'PAYMENT_SIGNATURE_INVALID',
          httpStatus: 401,
          message: '退款回调签名校验失败',
        });
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(input.rawBody) as Record<string, unknown>;
      } catch {
        throw AppError.of({
          code: 'PAYMENT_SIGNATURE_INVALID',
          httpStatus: 400,
          message: '退款回调报文格式无效',
        });
      }
      const outRefundNo = typeof parsed.outRefundNo === 'string' ? parsed.outRefundNo : '';
      const providerRefundId =
        typeof parsed.providerRefundId === 'string' && parsed.providerRefundId
          ? parsed.providerRefundId
          : `wx_rfd_${outRefundNo}`;
      const refundAmountMicros = Number(parsed.refundAmountMicros ?? 0);
      const status =
        parsed.status === 'FAILED' || parsed.status === 'CLOSED' || parsed.status === 'PENDING'
          ? parsed.status
          : 'SUCCEEDED';
      if (!outRefundNo) {
        throw AppError.of({
          code: 'VALIDATION_FAILED',
          httpStatus: 400,
          message: '退款回调缺少 outRefundNo',
        });
      }
      return {
        outRefundNo,
        providerRefundId,
        refundAmountMicros,
        status,
        refundedAt: typeof parsed.refundedAt === 'string' ? new Date(parsed.refundedAt) : new Date(),
        failReason: typeof parsed.failReason === 'string' ? parsed.failReason : undefined,
      };
    },
  };
}

function createProdWechatAdapter(
  channelCode: 'WECHAT_NATIVE' | 'WECHAT_JSAPI',
  cfg: WechatPayProdConfig,
  logger: Logger,
): PaymentChannelPort {
  async function requestWechat(
    method: 'GET' | 'POST',
    urlPath: string,
    payload?: Record<string, unknown>,
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const body = payload ? JSON.stringify(payload) : '';
    const authHeader = buildWechatAuthorizationHeader({
      method,
      urlPath,
      body,
      mchId: cfg.mchId,
      serialNo: cfg.serialNo,
      privateKeyPem: cfg.privateKey,
    });
    const startMs = Date.now();
    try {
      const res = await fetch(`${WECHAT_API_BASE}${urlPath}`, {
        method,
        headers: {
          Authorization: authHeader,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body || undefined,
        signal: AbortSignal.timeout(WECHAT_REQUEST_TIMEOUT_MS),
      });
      const text = await res.text();
      const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      logger.info({ channelCode, method, urlPath, status: res.status, durationMs: Date.now() - startMs }, '微信支付 v3 接口调用完成');
      return { status: res.status, data };
    } catch (err) {
      logger.error({ err, channelCode, method, urlPath, durationMs: Date.now() - startMs }, '微信支付 v3 接口网络异常或超时');
      throw AppError.of({
        code: 'PAYMENT_GATEWAY_FAILED',
        httpStatus: 503,
        message: '支付渠道网关请求超时或暂不可用',
        retryable: true,
      });
    }
  }

  function mapWechatTradeState(state: unknown): ChannelPaymentResult['tradeState'] {
    if (state === 'SUCCESS') return 'PAID';
    if (state === 'CLOSED' || state === 'REVOKED') return 'CLOSED';
    if (state === 'PAYERROR') return 'FAILED';
    return 'PENDING';
  }

  function mapWechatRefundStatus(status: unknown): ChannelRefundResult['status'] {
    if (status === 'SUCCESS') return 'SUCCEEDED';
    if (status === 'CLOSED') return 'CLOSED';
    if (status === 'ABNORMAL') return 'FAILED';
    return 'PENDING';
  }

  function parseSafeDate(value: unknown, fallback?: Date): Date {
    if (typeof value === 'string' && value.trim()) {
      const parsed = new Date(value);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
    return fallback ?? new Date();
  }

  function assertWechatMerchantAndCurrency(data: Record<string, unknown>, checkAppId: boolean): void {
    if (typeof data.mchid === 'string' && data.mchid !== cfg.mchId) {
      throw AppError.of({ code: 'PAYMENT_SIGNATURE_INVALID', httpStatus: 400, message: '微信回调商户号不匹配' });
    }
    if (checkAppId && typeof data.appid === 'string' && data.appid !== cfg.appId) {
      throw AppError.of({ code: 'PAYMENT_SIGNATURE_INVALID', httpStatus: 400, message: '微信回调应用 ID 不匹配' });
    }
    const amountObj = data.amount as { currency?: unknown } | undefined;
    if (typeof amountObj?.currency === 'string' && amountObj.currency !== 'CNY') {
      throw AppError.of({ code: 'PAYMENT_AMOUNT_MISMATCH', httpStatus: 400, message: '微信回调币种非 CNY' });
    }
  }

  function verifyAndDecryptCallback(input: VerifyCallbackInput): Record<string, unknown> {
    const timestamp = getHeader(input.headers, 'wechatpay-timestamp');
    const nonce = getHeader(input.headers, 'wechatpay-nonce');
    const signature = getHeader(input.headers, 'wechatpay-signature');
    const serial = getHeader(input.headers, 'wechatpay-serial');
    const publicKeyPem =
      (serial && cfg.platformPublicKeys?.[serial]) ? cfg.platformPublicKeys[serial]! : cfg.platformPublicKey;
    if (
      !timestamp ||
      !nonce ||
      !signature ||
      !verifyWechatSignature({
        rawBody: input.rawBody,
        timestamp,
        nonce,
        signatureBase64: signature,
        platformPublicKeyPem: publicKeyPem,
      })
    ) {
      throw AppError.of({
        code: 'PAYMENT_SIGNATURE_INVALID',
        httpStatus: 401,
        message: '微信支付回调签名校验失败',
      });
    }
    let envelope: { resource?: { ciphertext?: string; nonce?: string; associated_data?: string } };
    try {
      envelope = JSON.parse(input.rawBody) as {
        resource?: { ciphertext?: string; nonce?: string; associated_data?: string };
      };
    } catch {
      throw AppError.of({
        code: 'PAYMENT_SIGNATURE_INVALID',
        httpStatus: 400,
        message: '微信支付回调报文 JSON 格式无效',
      });
    }
    const resource = envelope.resource;
    if (!resource?.ciphertext || !resource.nonce) {
      throw AppError.of({
        code: 'PAYMENT_SIGNATURE_INVALID',
        httpStatus: 400,
        message: '微信支付回调缺少加密资源体',
      });
    }
    const plain = decryptWechatAesGcm({
      ciphertextBase64: resource.ciphertext,
      nonce: resource.nonce,
      associatedData: resource.associated_data ?? '',
      apiV3Key: cfg.apiV3Key,
    });
    try {
      return JSON.parse(plain) as Record<string, unknown>;
    } catch {
      throw AppError.of({
        code: 'PAYMENT_SIGNATURE_INVALID',
        httpStatus: 400,
        message: '微信支付回调解密后明文 JSON 格式无效',
      });
    }
  }

  const queryTxImpl = async (outTradeNo: string): Promise<ChannelPaymentResult> => {
    const urlPath = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${encodeURIComponent(cfg.mchId)}`;
    const { status, data } = await requestWechat('GET', urlPath);
    if (status >= 400) {
      const retryable = isRetryableWechatHttpStatus(status);
      throw AppError.of({
        code: 'PAYMENT_GATEWAY_FAILED',
        httpStatus: retryable ? (status === 429 ? 429 : 503) : 400,
        message: typeof data.message === 'string' ? data.message : '微信查单失败',
        retryable,
      });
    }
    const amountObj = (data.amount ?? {}) as { total?: number; payer_total?: number; currency?: string };
    assertWechatMerchantAndCurrency(data, true);
    return {
      outTradeNo: String(data.out_trade_no ?? outTradeNo),
      providerTransactionId: typeof data.transaction_id === 'string' ? data.transaction_id.trim() : '',
      paidAmountMicros: fenToMicros(Number(amountObj.total ?? 0)),
      paidAt: parseSafeDate(data.success_time),
      tradeState: mapWechatTradeState(data.trade_state),
    };
  };

  return {
    channelCode,
    channelFamily: 'wechat',
    mode: 'prod',
    minUnitMicros: WECHAT_MIN_UNIT_MICROS,
    supportsRefund: true,

    async createPrepay(input: CreatePrepayInput): Promise<CreatePrepayOutput> {
      const isJsapi = channelCode === 'WECHAT_JSAPI';
      const openid = typeof input.channelParams?.openid === 'string' ? input.channelParams.openid.trim() : '';
      if (isJsapi && !openid) {
        throw AppError.of({
          code: 'VALIDATION_FAILED',
          httpStatus: 400,
          message: 'WECHAT_JSAPI 支付必须提供有效 openid',
        });
      }
      const urlPath = isJsapi ? '/v3/pay/transactions/jsapi' : '/v3/pay/transactions/native';
      const payload: Record<string, unknown> = {
        appid: cfg.appId,
        mchid: cfg.mchId,
        description: input.subject.slice(0, 120),
        out_trade_no: input.outTradeNo,
        time_expire: formatWechatRfc3339(input.expiresAt),
        notify_url: cfg.notifyUrl,
        amount: { total: microsToFen(input.amountMicros), currency: 'CNY' },
        ...(isJsapi ? { payer: { openid } } : {}),
      };
      const { status, data } = await requestWechat('POST', urlPath, payload);
      if (status >= 400) {
        const retryable = isRetryableWechatHttpStatus(status);
        throw AppError.of({
          code: 'PAYMENT_GATEWAY_FAILED',
          httpStatus: retryable ? (status === 429 ? 429 : 503) : 400,
          message: typeof data.message === 'string' ? data.message : '微信预下单失败',
          retryable,
        });
      }
      if (!isJsapi) {
        return { payParams: { channelCode, codeUrl: String(data.code_url ?? '') } };
      }
      const prepayId = String(data.prepay_id ?? '');
      const timeStamp = String(Math.floor(Date.now() / 1000));
      const nonceStr = randomBytes(16).toString('hex');
      const pkg = `prepay_id=${prepayId}`;
      const normalizedKey = cfg.privateKey.replace(/\\n/g, '\n');
      const paySign = sign(
        'RSA-SHA256',
        Buffer.from(`${cfg.appId}\n${timeStamp}\n${nonceStr}\n${pkg}\n`, 'utf8'),
        normalizedKey,
      ).toString('base64');
      return {
        payParams: { channelCode, prepayId, timeStamp, nonceStr, package: pkg, signType: 'RSA', paySign },
      };
    },

    async queryTransaction(input): Promise<ChannelPaymentResult> {
      return queryTxImpl(input.outTradeNo);
    },

    async closeTransaction(input): Promise<CloseTransactionResult> {
      const urlPath = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(input.outTradeNo)}/close`;
      const { status, data } = await requestWechat('POST', urlPath, { mchid: cfg.mchId });
      if (status === 204 || status === 200) return { status: 'CLOSED' };
      if (data.code === 'ORDERPAID') {
        const paymentResult = await queryTxImpl(input.outTradeNo);
        return { status: 'ALREADY_PAID', paymentResult };
      }
      if (data.code === 'ORDER_CLOSED' || data.code === 'ORDERNOTEXIST') {
        return { status: 'CLOSED' };
      }
      throw AppError.of({
        code: 'PAYMENT_GATEWAY_FAILED',
        httpStatus: 503,
        message: typeof data.message === 'string' ? data.message : '微信关单失败',
        retryable: true,
      });
    },

    async verifyAndParsePayCallback(input: VerifyCallbackInput): Promise<ChannelPaymentResult> {
      const data = verifyAndDecryptCallback(input);
      assertWechatMerchantAndCurrency(data, true);
      const amountObj = (data.amount ?? {}) as { total?: number };
      return {
        outTradeNo: String(data.out_trade_no ?? ''),
        providerTransactionId: typeof data.transaction_id === 'string' ? data.transaction_id.trim() : '',
        paidAmountMicros: fenToMicros(Number(amountObj.total ?? 0)),
        paidAt: parseSafeDate(data.success_time),
        tradeState: mapWechatTradeState(data.trade_state),
      };
    },

    async createRefund(input: CreateRefundInput): Promise<ChannelRefundResult> {
      const { status, data } = await requestWechat('POST', '/v3/refund/domestic/refunds', {
        out_trade_no: input.outTradeNo,
        out_refund_no: input.outRefundNo,
        reason: input.reason.slice(0, 80),
        notify_url: cfg.refundNotifyUrl,
        amount: {
          refund: microsToFen(input.refundAmountMicros),
          total: microsToFen(input.totalAmountMicros),
          currency: 'CNY',
        },
      });
      if (status >= 400) {
        const retryable = isRetryableWechatHttpStatus(status);
        throw AppError.of({
          code: 'PAYMENT_GATEWAY_FAILED',
          httpStatus: retryable ? (status === 429 ? 429 : 503) : 400,
          message: typeof data.message === 'string' ? data.message : '微信发起退款失败',
          retryable,
        });
      }
      const amountObj = (data.amount ?? {}) as { refund?: number };
      return {
        outRefundNo: String(data.out_refund_no ?? input.outRefundNo),
        providerRefundId: String(data.refund_id ?? ''),
        refundAmountMicros: fenToMicros(Number(amountObj.refund ?? microsToFen(input.refundAmountMicros))),
        status: mapWechatRefundStatus(data.status),
        refundedAt: typeof data.success_time === 'string' ? parseSafeDate(data.success_time) : undefined,
      };
    },

    async queryRefund(input): Promise<ChannelRefundResult> {
      const urlPath = `/v3/refund/domestic/refunds/${encodeURIComponent(input.outRefundNo)}`;
      const { status, data } = await requestWechat('GET', urlPath);
      // 仅当微信明确返回 404 RESOURCE_NOT_EXISTS 时标记为 NOT_FOUND，由服务层结合保护窗口与 providerRefundId 决策
      if (status === 404 && data.code === 'RESOURCE_NOT_EXISTS') {
        return {
          outRefundNo: input.outRefundNo,
          providerRefundId: '',
          refundAmountMicros: 0,
          status: 'NOT_FOUND',
          failReason: 'CHANNEL_REFUND_NOT_FOUND',
        };
      }
      if (status >= 400) {
        const retryable = isRetryableWechatHttpStatus(status);
        throw AppError.of({
          code: 'PAYMENT_GATEWAY_FAILED',
          httpStatus: retryable ? (status === 429 ? 429 : 503) : 400,
          message: typeof data.message === 'string' ? data.message : '微信查退失败',
          retryable,
        });
      }
      const amountObj = (data.amount ?? {}) as { refund?: number };
      return {
        outRefundNo: String(data.out_refund_no ?? input.outRefundNo),
        providerRefundId: typeof data.refund_id === 'string' ? data.refund_id.trim() : '',
        refundAmountMicros: fenToMicros(Number(amountObj.refund ?? 0)),
        status: mapWechatRefundStatus(data.status),
        refundedAt: typeof data.success_time === 'string' ? parseSafeDate(data.success_time) : undefined,
      };
    },

    async verifyAndParseRefundCallback(input: VerifyCallbackInput): Promise<ChannelRefundResult> {
      const data = verifyAndDecryptCallback(input);
      assertWechatMerchantAndCurrency(data, false);
      const amountObj = (data.amount ?? {}) as { refund?: number };
      return {
        outRefundNo: String(data.out_refund_no ?? ''),
        providerRefundId: typeof data.refund_id === 'string' ? data.refund_id.trim() : '',
        refundAmountMicros: fenToMicros(Number(amountObj.refund ?? 0)),
        status: mapWechatRefundStatus(data.refund_status),
        refundedAt: typeof data.success_time === 'string' ? parseSafeDate(data.success_time) : undefined,
      };
    },
  };
}

export function createWechatPayAdapters(opts: {
  readonly mode: 'mock' | 'prod';
  readonly prodConfig?: WechatPayProdConfig;
  readonly mockState?: MockWechatGatewayState;
  readonly logger: Logger;
}): {
  readonly nativeAdapter: PaymentChannelPort;
  readonly jsapiAdapter: PaymentChannelPort;
  readonly mockState?: MockWechatGatewayState;
} {
  if (opts.mode === 'prod') {
    if (!opts.prodConfig) {
      throw AppError.of({
        code: 'SYS_INTERNAL_ERROR',
        httpStatus: 500,
        message: 'WECHAT_PAY_MODE=prod 缺少微信支付商户配置',
      });
    }
    return {
      nativeAdapter: createProdWechatAdapter('WECHAT_NATIVE', opts.prodConfig, opts.logger),
      jsapiAdapter: createProdWechatAdapter('WECHAT_JSAPI', opts.prodConfig, opts.logger),
    };
  }
  const mockState = opts.mockState ?? createMockWechatGatewayState();
  return {
    nativeAdapter: createMockWechatAdapter('WECHAT_NATIVE', mockState),
    jsapiAdapter: createMockWechatAdapter('WECHAT_JSAPI', mockState),
    mockState,
  };
}
