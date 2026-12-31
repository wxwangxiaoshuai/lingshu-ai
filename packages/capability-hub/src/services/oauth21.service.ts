import { createHash, randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import {
  AppError,
  PLATFORM_TENANT_ID,
  RedisKeys,
  SignalKeys,
  type AgentRunId,
  type AgentTurnId,
  type AgentTurnStatus,
  type AuthSuspendStatus,
  type ConnectorAuthRequestId,
  type ConnectorAuthScope,
  type ConnectorId,
  type Logger,
  type SessionId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  agentSignalRepository,
  capabilityAuthRequestRepository,
  capabilityConnectorRepository,
  capabilityCredentialRepository,
  withTenantTransaction,
  type ConnectorAuthRequestRow,
  type ConnectorRow,
  type LingShuDb,
} from '@lingshu/db';
import { createRedisLock } from '@lingshu/redis';
import { assertSafeRemoteUrl } from '../domain/ssrf-policy.js';
import { readResponseWithByteLimit } from '../security/ssrf-fetch.js';
import type { CredentialVaultService } from './credential-vault.service.js';

const OAUTH_STATE_TTL_SECONDS = 600;

export function buildConnectorSecretAad(connectorTenantId: string, connectorId: string): string {
  return `connector_secret:${connectorTenantId}:${connectorId}`;
}

export interface OAuth21ServiceDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly credentialVault: CredentialVaultService;
  readonly fetchImpl: typeof fetch;
  readonly merchantCallbackUrl: string;
  readonly adminCallbackUrl: string;
  readonly allowLocalhostDev?: boolean;
  readonly logger: Logger;
  /** 可选：推送 connector_auth 卡片实时终态更新帧（P1-4） */
  readonly publishAuthCardStatus?: (input: {
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
    readonly authRequestId: ConnectorAuthRequestId;
    readonly status: AuthSuspendStatus;
  }) => Promise<void>;
}

export interface AuthSignalResult {
  readonly authRequestId?: ConnectorAuthRequestId;
  readonly status: AuthSuspendStatus;
  readonly turnId?: AgentTurnId | null;
  readonly turnStatus?: AgentTurnStatus;
  readonly signalApplied: boolean;
}

interface StoredOAuthState {
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly trustDomain: 'merchant' | 'admin';
  readonly connectorId: ConnectorId;
  readonly authScope: Exclude<ConnectorAuthScope, 'NONE'>;
  readonly authRequestId?: ConnectorAuthRequestId;
  readonly codeVerifier: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly tokenEndpoint: string;
  readonly redirectUri: string;
  readonly resource?: string;
  readonly requestedScopes: readonly string[];
}

interface DiscoveredOAuthMetadata {
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint?: string;
  readonly resource?: string;
}

function generatePkcePair(): { readonly verifier: string; readonly challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function parseJsonWithLimit<T>(res: Response): Promise<T> {
  const { text } = await readResponseWithByteLimit(res);
  return JSON.parse(text) as T;
}

/**
 * 执行 RFC 9728（Protected Resource Metadata）+ RFC 8414（AS Metadata）自动发现（FR-07）
 */
async function discoverOAuthEndpoints(
  connector: ConnectorRow,
  fetchImpl: typeof fetch,
  allowLocalhostDev: boolean,
): Promise<DiscoveredOAuthMetadata> {
  const cfg = connector.authConfig ?? {};
  const explicitAuth = typeof cfg.authorizationEndpoint === 'string' ? cfg.authorizationEndpoint : undefined;
  const explicitToken = typeof cfg.tokenEndpoint === 'string' ? cfg.tokenEndpoint : undefined;
  const explicitResource = typeof cfg.resource === 'string' ? cfg.resource : undefined;

  if (explicitAuth && explicitToken) {
    assertSafeRemoteUrl(explicitAuth, allowLocalhostDev);
    assertSafeRemoteUrl(explicitToken, allowLocalhostDev);
    return {
      authorizationEndpoint: explicitAuth,
      tokenEndpoint: explicitToken,
      registrationEndpoint: typeof cfg.registrationEndpoint === 'string' ? cfg.registrationEndpoint : undefined,
      resource: explicitResource,
    };
  }

  const endpointUrl =
    typeof connector.endpointConfig?.url === 'string' ? connector.endpointConfig.url : undefined;
  if (!endpointUrl) {
    throw AppError.of({
      code: 'OAUTH_DISCOVERY_FAILED',
      httpStatus: 400,
      message: '连接器缺少 OAuth 端点配置且无法自动发现',
    });
  }

  const origin = new URL(endpointUrl).origin;
  let issuerUrl = origin;
  let resource = explicitResource ?? endpointUrl;

  // 1. 尝试 RFC 9728 Protected Resource Metadata
  try {
    const prmRes = await fetchImpl(`${origin}/.well-known/oauth-protected-resource`, {
      headers: { Accept: 'application/json' },
    });
    if (prmRes.ok) {
      const prm = await parseJsonWithLimit<{ authorization_servers?: string[]; resource?: string }>(prmRes);
      if (Array.isArray(prm.authorization_servers) && prm.authorization_servers[0]) {
        issuerUrl = prm.authorization_servers[0];
      }
      if (prm.resource) resource = prm.resource;
    }
  } catch {
    // 回退直接探测 RFC 8414
  }

  // 2. 尝试 RFC 8414 Authorization Server Metadata
  const issuerOrigin = issuerUrl.replace(/\/+$/, '');
  const asRes = await fetchImpl(`${issuerOrigin}/.well-known/oauth-authorization-server`, {
    headers: { Accept: 'application/json' },
  });
  if (!asRes.ok) {
    throw AppError.of({
      code: 'OAUTH_DISCOVERY_FAILED',
      httpStatus: 502,
      message: `OAuth 2.1 元数据自动发现失败（HTTP ${asRes.status}）`,
    });
  }
  const asMeta = await parseJsonWithLimit<{
    authorization_endpoint?: string;
    token_endpoint?: string;
    registration_endpoint?: string;
  }>(asRes);
  if (!asMeta.authorization_endpoint || !asMeta.token_endpoint) {
    throw AppError.of({
      code: 'OAUTH_DISCOVERY_FAILED',
      httpStatus: 502,
      message: 'OAuth 授权服务器元数据缺少 authorization_endpoint 或 token_endpoint',
    });
  }
  // 强校授权与换取端点协议，防 Stored XSS（javascript:）与非 HTTPS 降级
  assertSafeRemoteUrl(asMeta.authorization_endpoint, allowLocalhostDev);
  assertSafeRemoteUrl(asMeta.token_endpoint, allowLocalhostDev);
  return {
    authorizationEndpoint: asMeta.authorization_endpoint,
    tokenEndpoint: asMeta.token_endpoint,
    registrationEndpoint: asMeta.registration_endpoint,
    resource,
  };
}

/** 预注册优先，缺失时走 RFC 7591 DCR 动态客户端注册（优先解密 encryptedClientSecret，兼容存量明文双读） */
async function resolveOAuthClient(
  connector: ConnectorRow,
  meta: DiscoveredOAuthMetadata,
  redirectUri: string,
  fetchImpl: typeof fetch,
  credentialVault: CredentialVaultService,
): Promise<{ readonly clientId: string; readonly clientSecret?: string }> {
  const cfg = connector.authConfig ?? {};
  if (typeof cfg.clientId === 'string' && cfg.clientId.trim()) {
    let clientSecret: string | undefined;
    if (typeof cfg.encryptedClientSecret === 'string' && cfg.encryptedClientSecret.trim()) {
      const aad = buildConnectorSecretAad(connector.tenantId, connector.id);
      clientSecret = credentialVault.decryptInlineSecret(cfg.encryptedClientSecret, aad) || undefined;
    } else if (typeof cfg.clientSecret === 'string' && cfg.clientSecret.trim()) {
      clientSecret = cfg.clientSecret;
    }
    return {
      clientId: cfg.clientId.trim(),
      clientSecret,
    };
  }
  if (!meta.registrationEndpoint) {
    throw AppError.of({
      code: 'OAUTH_DISCOVERY_FAILED',
      httpStatus: 400,
      message: '连接器未预注册 clientId 且授权服务器不支持 DCR 动态注册',
    });
  }
  const res = await fetchImpl(meta.registrationEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'LingShu AI Capability Hub',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  if (!res.ok) {
    throw AppError.of({
      code: 'OAUTH_DISCOVERY_FAILED',
      httpStatus: 502,
      message: `OAuth DCR 动态客户端注册失败（HTTP ${res.status}）`,
    });
  }
  const dcr = await parseJsonWithLimit<{ client_id?: string; client_secret?: string }>(res);
  if (!dcr.client_id) {
    throw AppError.of({
      code: 'OAUTH_DISCOVERY_FAILED',
      httpStatus: 502,
      message: 'OAuth DCR 注册响应缺少 client_id',
    });
  }
  return { clientId: dcr.client_id, clientSecret: dcr.client_secret };
}

/** OAuth 2.1 全闭环服务（PKCE S256 / RFC 9728+8414+DCR / 防 Login CSRF / 回调并发幂等续跑） */
export function createOAuth21Service(deps: OAuth21ServiceDeps) {
  const lock = createRedisLock(deps.redis);

  async function findConnectorForAuth(ctx: TenantContext, connectorId: ConnectorId): Promise<ConnectorRow> {
    const local = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      capabilityConnectorRepository.findById(tx, ctx.tenantId, connectorId),
    );
    if (local) {
      // 个人私有连接器仅归属用户本人可访问/发起授权，防止同租户其他成员探测或操作
      if (local.ownerScope === 'USER' && local.ownerUserId !== ctx.userId) {
        throw AppError.of({ code: 'CONNECTOR_NOT_FOUND', httpStatus: 404, message: '连接器不存在' });
      }
      return local;
    }
    const official = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
      capabilityConnectorRepository.findById(tx, PLATFORM_TENANT_ID, connectorId),
    );
    if (!official) {
      throw AppError.of({ code: 'CONNECTOR_NOT_FOUND', httpStatus: 404, message: '连接器不存在' });
    }
    return official;
  }

  async function transitionAndSignal(
    ctx: TenantContext,
    authRequestId: ConnectorAuthRequestId,
    idempotencyKey: string,
  ): Promise<AuthSignalResult & { readonly row?: ConnectorAuthRequestRow }> {
    return lock.withLock(
      {
        autoRenew: true,
        target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `capability:auth_req:${authRequestId}` },
        ttlMs: 10_000,
        waitTimeoutMs: 5_000,
      },
      async (lease) => {
        await lease.checkpoint('remote');
        const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          capabilityAuthRequestRepository.findById(tx, ctx.tenantId, authRequestId),
        );
        if (!existing) {
          throw AppError.of({
            code: 'CONNECTOR_AUTH_REQUEST_NOT_FOUND',
            httpStatus: 404,
            message: '挂起授权请求不存在',
          });
        }
        if (existing.userId !== ctx.userId) {
          throw AppError.forbidden('仅限原挂起发起人完成该授权请求');
        }
        if (existing.status !== 'PENDING') {
          return {
            authRequestId,
            status: existing.status,
            turnId: (existing.turnId as AgentTurnId | null) ?? null,
            signalApplied: false,
            row: existing,
          };
        }
        if (existing.expiresAt.getTime() <= Date.now()) {
          await lease.checkpoint('remote');
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            capabilityAuthRequestRepository.markTerminalIfPending(tx, ctx.tenantId, authRequestId, 'EXPIRED', '授权请求已过期'),
          );
          throw AppError.of({
            code: 'CONNECTOR_AUTH_REQUEST_EXPIRED',
            httpStatus: 410,
            message: '该授权请求已过期，请重新向助手发起操作',
          });
        }

        // CHG-01：单事务更新 connector_auth_requests 并调用统一 signalTurn()
        await lease.checkpoint('remote');
        const txOut = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          await lease.checkpoint('remote');
          const transitioned = await capabilityAuthRequestRepository.markAuthorizedIfPending(
            tx,
            ctx.tenantId,
            authRequestId,
            { callbackIdempotencyKey: idempotencyKey },
          );
          if (!transitioned) {
            return { transitioned: null, signal: null };
          }
          await lease.checkpoint('remote');
          const signal = await agentSignalRepository.signalTurn(tx, ctx.tenantId, {
            signalKey: SignalKeys.auth(authRequestId),
            idempotencyKey,
            targetStatus: 'COMPLETED',
            resultJson: { status: 'AUTHORIZED', authRequestId },
          });
          return { transitioned, signal };
        });

        if (!txOut.transitioned) {
          return {
            authRequestId,
            status: existing.status,
            turnId: (existing.turnId as AgentTurnId | null) ?? null,
            signalApplied: false,
            row: existing,
          };
        }

        if (txOut.signal?.shouldPublishWake && txOut.signal.turnId) {
          await lease.checkpoint('remote');
          await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), txOut.signal.turnId).catch(() => {});
        }

        if (deps.publishAuthCardStatus) {
          await lease.checkpoint('remote');
          await deps
            .publishAuthCardStatus({
              tenantId: ctx.tenantId,
              sessionId: txOut.transitioned.sessionId as SessionId,
              runId: txOut.transitioned.runId as AgentRunId,
              authRequestId,
              status: 'AUTHORIZED',
            })
            .catch(() => undefined);
        }

        return {
          authRequestId,
          status: 'AUTHORIZED',
          turnId: txOut.signal?.turnId ?? ((txOut.transitioned.turnId as AgentTurnId | null) ?? null),
          turnStatus: txOut.signal?.turnStatus,
          signalApplied: txOut.signal?.applied ?? false,
          row: txOut.transitioned,
        };
      },
    );
  }

  return {
    /** 生成一次性 OAuth 2.1 授权跳转 URL（PKCE S256 + RFC 8707 resource + Redis state） */
    async buildAuthorizeUrl(input: {
      readonly ctx: TenantContext;
      readonly trustDomain: 'merchant' | 'admin';
      readonly connectorId: ConnectorId;
      readonly authRequestId?: ConnectorAuthRequestId;
      readonly extraScopes?: readonly string[];
    }): Promise<{ readonly authorizeUrl: string; readonly state: string }> {
      const connector = await findConnectorForAuth(input.ctx, input.connectorId);
      if (input.trustDomain === 'merchant' && connector.authScope === 'PLATFORM_SHARED') {
        throw AppError.of({
          code: 'CONNECTOR_PLATFORM_CREDENTIAL_FORBIDDEN',
          httpStatus: 403,
          message: '平台托管共享凭证仅允许管理端授权',
        });
      }
      if (connector.authType !== 'OAUTH_2_1' || connector.authScope === 'NONE') {
        throw AppError.validation({ connectorId: ['该连接器未启用 OAuth 2.1 认证'] });
      }
      let reqScopes: string[] = Array.isArray(connector.authConfig?.defaultScopes)
        ? (connector.authConfig.defaultScopes as string[])
        : [];
      if (input.authRequestId) {
        const authReq = await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
          capabilityAuthRequestRepository.findById(tx, input.ctx.tenantId, input.authRequestId!),
        );
        if (!authReq || authReq.userId !== input.ctx.userId) {
          throw AppError.of({
            code: 'CONNECTOR_AUTH_REQUEST_NOT_FOUND',
            httpStatus: 404,
            message: '挂起授权请求不存在或无权操作',
          });
        }
        // D23：强校验挂起授权请求绑定的连接器与本次发起授权的连接器一致，防止错配唤醒
        if (authReq.connectorId !== input.connectorId) {
          throw AppError.forbidden('挂起授权请求与当前连接器不匹配');
        }
        reqScopes = Array.from(new Set([...reqScopes, ...(authReq.requestedScopes ?? [])]));
      }
      if (input.extraScopes?.length) {
        reqScopes = Array.from(new Set([...reqScopes, ...input.extraScopes]));
      }

      const allowLocalhostDev =
        deps.allowLocalhostDev ??
        (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test');
      const redirectUri =
        input.trustDomain === 'admin' ? deps.adminCallbackUrl : deps.merchantCallbackUrl;
      const meta = await discoverOAuthEndpoints(connector, deps.fetchImpl, allowLocalhostDev);
      const client = await resolveOAuthClient(
        connector,
        meta,
        redirectUri,
        deps.fetchImpl,
        deps.credentialVault,
      );
      const pkce = generatePkcePair();
      const state = randomBytes(24).toString('base64url');

      const stored: StoredOAuthState = {
        tenantId: input.ctx.tenantId,
        userId: input.ctx.userId,
        trustDomain: input.trustDomain,
        connectorId: input.connectorId,
        authScope: connector.authScope,
        authRequestId: input.authRequestId,
        codeVerifier: pkce.verifier,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        tokenEndpoint: meta.tokenEndpoint,
        redirectUri,
        resource: meta.resource,
        requestedScopes: reqScopes,
      };
      await deps.redis.set(
        RedisKeys.capabilityOAuthState(input.ctx.tenantId, state),
        JSON.stringify(stored),
        'EX',
        OAUTH_STATE_TTL_SECONDS,
      );

      const url = new URL(meta.authorizationEndpoint);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', client.clientId);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('state', state);
      url.searchParams.set('code_challenge', pkce.challenge);
      url.searchParams.set('code_challenge_method', 'S256');
      if (reqScopes.length > 0) url.searchParams.set('scope', reqScopes.join(' '));
      if (meta.resource) url.searchParams.set('resource', meta.resource);
      return { authorizeUrl: url.toString(), state };
    },

    /** 处理双端同域 OAuth 2.1 回调（一次性 GETDEL state + 防 Login CSRF + 单事务 signalTurn） */
    async handleOAuthCallback(input: {
      readonly ctx: TenantContext;
      readonly trustDomain: 'merchant' | 'admin';
      readonly state: string;
      readonly code?: string;
      readonly error?: string;
    }): Promise<AuthSignalResult> {
      const stateKey = RedisKeys.capabilityOAuthState(input.ctx.tenantId, input.state);
      const rawState = await deps.redis.getdel(stateKey);
      if (!rawState) {
        throw AppError.of({
          code: 'OAUTH_STATE_INVALID',
          httpStatus: 400,
          message: '授权会话已过期或无效，请重新发起授权',
        });
      }
      const parsed = JSON.parse(rawState) as StoredOAuthState;

      // 防 Login CSRF：强校验当前同域登录态与发起人、租户、信任域完全一致
      if (
        parsed.userId !== input.ctx.userId ||
        parsed.tenantId !== input.ctx.tenantId ||
        parsed.trustDomain !== input.trustDomain
      ) {
        throw AppError.forbidden('当前登录账号与授权发起人不一致，已拒绝本次回调');
      }

      if (input.error || !input.code) {
        if (parsed.authRequestId) {
          const txOut = await withTenantTransaction(deps.db, input.ctx.tenantId, async (tx) => {
            const denied = await capabilityAuthRequestRepository.markTerminalIfPending(
              tx,
              input.ctx.tenantId,
              parsed.authRequestId!,
              'DENIED',
              input.error ?? 'USER_DENIED',
            );
            // D23：仅在状态确实从 PENDING 跃迁为 DENIED 时才发 signalTurn，防并发已 AUTHORIZED 后误发竞争信号
            if (!denied) return { denied: null, signal: null };
            const signal = await agentSignalRepository.signalTurn(tx, input.ctx.tenantId, {
              signalKey: SignalKeys.auth(parsed.authRequestId!),
              idempotencyKey: `oauth_denied:${input.state}`,
              targetStatus: 'FAILED',
              resultJson: { status: 'DENIED', authRequestId: parsed.authRequestId, error: input.error ?? 'USER_DENIED' },
            });
            return { denied, signal };
          });
          if (txOut.signal?.shouldPublishWake && txOut.signal.turnId) {
            await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), txOut.signal.turnId).catch(() => {});
          }
          if (txOut.denied && deps.publishAuthCardStatus) {
            await deps
              .publishAuthCardStatus({
                tenantId: input.ctx.tenantId,
                sessionId: txOut.denied.sessionId as SessionId,
                runId: txOut.denied.runId as AgentRunId,
                authRequestId: parsed.authRequestId,
                status: 'DENIED',
              })
              .catch(() => undefined);
          }
          return {
            authRequestId: parsed.authRequestId,
            status: 'DENIED',
            turnId: txOut.signal?.turnId ?? null,
            turnStatus: txOut.signal?.turnStatus,
            signalApplied: txOut.signal?.applied ?? false,
          };
        }
        return { status: 'DENIED', signalApplied: false };
      }

      // 事务外使用 code + PKCE code_verifier + RFC 8707 resource 换取 Token
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code: input.code,
        redirect_uri: parsed.redirectUri,
        client_id: parsed.clientId,
        code_verifier: parsed.codeVerifier,
      });
      if (parsed.clientSecret) body.set('client_secret', parsed.clientSecret);
      if (parsed.resource) body.set('resource', parsed.resource);

      const tokenRes = await deps.fetchImpl(parsed.tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: body.toString(),
      });
      if (!tokenRes.ok) {
        throw AppError.of({
          code: 'OAUTH_TOKEN_EXCHANGE_FAILED',
          httpStatus: 502,
          message: `OAuth 授权码换取凭证失败（HTTP ${tokenRes.status}）`,
        });
      }
      const tokenJson = await parseJsonWithLimit<{
        access_token?: string;
        refresh_token?: string;
        token_type?: string;
        expires_in?: number;
        scope?: string;
      }>(tokenRes);
      if (!tokenJson.access_token) {
        throw AppError.of({
          code: 'OAUTH_TOKEN_EXCHANGE_FAILED',
          httpStatus: 502,
          message: 'OAuth Token 响应缺少 access_token',
        });
      }
      const grantedScopes = tokenJson.scope
        ? tokenJson.scope.split(/\s+/).filter(Boolean)
        : [...parsed.requestedScopes];

      // 先校验挂起授权请求的 requiredScopes 覆盖性，防降权回调覆盖旧有效 Token 或误唤醒 Turn
      if (parsed.authRequestId) {
        const authReq = await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
          capabilityAuthRequestRepository.findById(tx, input.ctx.tenantId, parsed.authRequestId!),
        );
        if (authReq) {
          if (authReq.connectorId !== parsed.connectorId) {
            throw AppError.forbidden('授权回调连接器与挂起授权请求不匹配');
          }
          const requiredScopes = authReq.requestedScopes ?? [];
          if (requiredScopes.length > 0) {
            const grantedSet = new Set(grantedScopes);
            const missing = requiredScopes.filter((s) => !grantedSet.has(s));
            if (missing.length > 0) {
              throw AppError.of({
                code: 'VALIDATION_FAILED',
                httpStatus: 422,
                message: `授权范围不完整，缺少必要权限：${missing.join(', ')}`,
              });
            }
          }
        }
      }

      await deps.credentialVault.upsertOAuthCredential(input.ctx, {
        connectorId: parsed.connectorId,
        authScope: parsed.authScope,
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token,
        tokenType: tokenJson.token_type,
        expiresIn: tokenJson.expires_in,
        grantedScopes,
        replaceScopes: true,
        oauthClientId: parsed.clientId,
        oauthClientSecret: parsed.clientSecret,
        oauthTokenEndpoint: parsed.tokenEndpoint,
        oauthResource: parsed.resource,
      });

      if (!parsed.authRequestId) {
        return { status: 'AUTHORIZED', signalApplied: false };
      }
      const signaled = await transitionAndSignal(input.ctx, parsed.authRequestId, `oauth:${input.state}`);
      return {
        authRequestId: parsed.authRequestId,
        status: signaled.status,
        turnId: signaled.turnId,
        turnStatus: signaled.turnStatus,
        signalApplied: signaled.signalApplied,
      };
    },

    /** 对话流原位配置完 API Key 后触发单事务 signalTurn（D23：唤醒前强校验有效凭证已落库） */
    async completeApiKeyAuthRequest(
      ctx: TenantContext,
      authRequestId: ConnectorAuthRequestId,
    ): Promise<AuthSignalResult> {
      const authReq = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        capabilityAuthRequestRepository.findById(tx, ctx.tenantId, authRequestId),
      );
      if (!authReq) {
        throw AppError.notFound('授权请求不存在');
      }
      if (authReq.userId !== ctx.userId) {
        throw AppError.forbidden('仅授权发起人可完成该授权请求');
      }
      const connector = await findConnectorForAuth(ctx, authReq.connectorId as ConnectorId);
      const authScope = connector.authScope;
      if (authScope !== 'NONE') {
        const credTenantId = authScope === 'PLATFORM_SHARED' ? PLATFORM_TENANT_ID : ctx.tenantId;
        const activeCred = await withTenantTransaction(deps.db, credTenantId, (tx) =>
          capabilityCredentialRepository.findActive(tx, credTenantId, {
            connectorId: authReq.connectorId as ConnectorId,
            authScope,
            userId: authScope === 'USER_PERSONAL' ? ctx.userId : null,
          }),
        );
        if (!activeCred) {
          throw AppError.of({
            code: 'VALIDATION_FAILED',
            httpStatus: 422,
            message: '尚未检测到有效凭证，请先保存凭证后再继续',
          });
        }
      }
      const signaled = await transitionAndSignal(ctx, authRequestId, `apikey:${authRequestId}`);
      return {
        authRequestId,
        status: signaled.status,
        turnId: signaled.turnId,
        turnStatus: signaled.turnStatus,
        signalApplied: signaled.signalApplied,
      };
    },

    /** 商家主动点击「暂不授权」：单事务收敛为 DENIED 并唤醒 Turn 原位回填 AUTH_DENIED */
    async cancelAuthRequest(
      ctx: TenantContext,
      authRequestId: ConnectorAuthRequestId,
    ): Promise<AuthSignalResult> {
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        capabilityAuthRequestRepository.findById(tx, ctx.tenantId, authRequestId),
      );
      if (!existing) {
        throw AppError.notFound('授权请求不存在');
      }
      if (existing.userId !== ctx.userId) {
        throw AppError.forbidden('仅授权发起人可取消该授权请求');
      }
      if (existing.status !== 'PENDING') {
        return {
          authRequestId,
          status: existing.status,
          turnId: (existing.turnId as AgentTurnId | null) ?? null,
          signalApplied: false,
        };
      }
      const txOut = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const updated = await capabilityAuthRequestRepository.markTerminalIfPending(
          tx,
          ctx.tenantId,
          authRequestId,
          'DENIED',
          'USER_CANCELLED',
        );
        // D23：仅在状态确实从 PENDING 跃迁为 DENIED 时才发 signalTurn，防并发已 AUTHORIZED 后误发竞争信号
        if (!updated) return { updated: null, signal: null };
        const signal = await agentSignalRepository.signalTurn(tx, ctx.tenantId, {
          signalKey: SignalKeys.auth(authRequestId),
          idempotencyKey: `auth_cancel:${authRequestId}`,
          targetStatus: 'FAILED',
          resultJson: { status: 'DENIED', authRequestId, reason: 'USER_CANCELLED' },
        });
        return { updated, signal };
      });
      if (txOut.signal?.shouldPublishWake && txOut.signal.turnId) {
        await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), txOut.signal.turnId).catch(() => {});
      }
      if (txOut.updated && deps.publishAuthCardStatus) {
        await deps
          .publishAuthCardStatus({
            tenantId: ctx.tenantId,
            sessionId: txOut.updated.sessionId as SessionId,
            runId: txOut.updated.runId as AgentRunId,
            authRequestId,
            status: 'DENIED',
          })
          .catch(() => undefined);
      }
      return {
        authRequestId,
        status: txOut.updated ? 'DENIED' : existing.status,
        turnId: txOut.signal?.turnId ?? ((existing.turnId as AgentTurnId | null) ?? null),
        turnStatus: txOut.signal?.turnStatus,
        signalApplied: txOut.signal?.applied ?? false,
      };
    },
  };
}

export type OAuth21Service = ReturnType<typeof createOAuth21Service>;
