import type { Redis } from 'ioredis';
import {
  AppError,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  type ConnectorAuthScope,
  type ConnectorAuthType,
  type ConnectorId,
  type Logger,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  capabilityCredentialRepository,
  withTenantTransaction,
  type ConnectorCredentialRow,
  type LingShuDb,
} from '@lingshu/db';
import { createRedisLock } from '@lingshu/redis';
import {
  decryptCredentialPayload,
  encryptCredentialPayload,
  maskSecretValue,
  type CredentialKeyRing,
} from '../security/credential-cipher.js';
import { readResponseWithByteLimit } from '../security/ssrf-fetch.js';

export interface StoredCredentialSecret {
  readonly apiKey?: string;
  readonly bearerToken?: string;
  readonly username?: string;
  readonly password?: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly tokenType?: string;
  readonly clientSecret?: string;
}

export interface ResolvedAuthHeaders {
  readonly headers: Record<string, string>;
  readonly query: Record<string, string>;
  readonly grantedScopes: readonly string[];
  /** 仅当 authConfig.apiKeyIn === 'signing' 时在内存瞬时传递签名密钥，绝不写入日志或请求头 */
  readonly signingSecret?: string;
}

export interface CredentialVaultDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly keyRing: CredentialKeyRing;
  readonly fetchImpl: typeof fetch;
  readonly logger: Logger;
}

const REFRESH_AHEAD_MS = 60_000;

function resolveCredTenantId(ctx: TenantContext, authScope: Exclude<ConnectorAuthScope, 'NONE'>): TenantId {
  return authScope === 'PLATFORM_SHARED' ? PLATFORM_TENANT_ID : ctx.tenantId;
}

function buildAuthTransport(
  authType: Exclude<ConnectorAuthType, 'NONE'>,
  secret: StoredCredentialSecret,
  authConfig: Record<string, unknown>,
  grantedScopes: readonly string[],
): ResolvedAuthHeaders {
  const headers: Record<string, string> = {};
  const query: Record<string, string> = {};
  if (authType === 'API_KEY') {
    const keyVal = secret.apiKey ?? '';
    if (authConfig.apiKeyIn === 'signing') {
      return { headers, query, grantedScopes, signingSecret: keyVal };
    }
    const location = authConfig.apiKeyIn === 'query' ? 'query' : 'header';
    const keyName =
      typeof authConfig.apiKeyName === 'string' && authConfig.apiKeyName.trim()
        ? authConfig.apiKeyName.trim()
        : 'X-API-Key';
    const prefix = typeof authConfig.apiKeyPrefix === 'string' ? authConfig.apiKeyPrefix : '';
    if (location === 'query') {
      query[keyName] = `${prefix}${keyVal}`;
    } else {
      headers[keyName] = `${prefix}${keyVal}`;
    }
  } else if (authType === 'BEARER') {
    headers.Authorization = `Bearer ${secret.bearerToken ?? secret.apiKey ?? ''}`;
  } else if (authType === 'BASIC') {
    const encoded = Buffer.from(`${secret.username ?? ''}:${secret.password ?? ''}`, 'utf8').toString('base64');
    headers.Authorization = `Basic ${encoded}`;
  } else if (authType === 'OAUTH_2_1') {
    headers.Authorization = `${secret.tokenType || 'Bearer'} ${secret.accessToken ?? ''}`;
  }
  return { headers, query, grantedScopes };
}

/** 多租户四级加密凭证保险箱服务（AES-256-GCM 密钥环 + 分布锁防惊群静默刷新） */
export function createCredentialVaultService(deps: CredentialVaultDeps) {
  const lock = createRedisLock(deps.redis);

  async function refreshOAuthTokenIfNeeded(
    ctx: TenantContext,
    credTenantId: TenantId,
    row: ConnectorCredentialRow,
  ): Promise<{ readonly row: ConnectorCredentialRow; readonly secret: StoredCredentialSecret } | null> {
    const decrypted = decryptCredentialPayload<StoredCredentialSecret>(row.encryptedPayload, deps.keyRing);
    if (row.authType !== 'OAUTH_2_1' || !row.expiresAt) {
      return { row, secret: decrypted };
    }
    if (row.expiresAt.getTime() - Date.now() > REFRESH_AHEAD_MS) {
      return { row, secret: decrypted };
    }
    if (!decrypted.refreshToken || !row.oauthTokenEndpoint) {
      return null;
    }

    return lock.withLock(
      {
        autoRenew: true,
        target: { scope: 'tenant', tenantId: credTenantId, resource: `capability:cred_refresh:${row.id}` },
        ttlMs: 10_000,
        waitTimeoutMs: 5_000,
      },
      async (lease) => {
      // 获锁后二次读取，避免并发刷新导致 Refresh Token 轮换失效
      await lease.checkpoint('remote');
      const latest = await withTenantTransaction(deps.db, credTenantId, (tx) =>
        capabilityCredentialRepository.findById(tx, credTenantId, row.id as never),
      );
      if (!latest || latest.status !== 'ACTIVE') return null;
      const latestSecret = decryptCredentialPayload<StoredCredentialSecret>(latest.encryptedPayload, deps.keyRing);
      if (latest.expiresAt && latest.expiresAt.getTime() - Date.now() > REFRESH_AHEAD_MS) {
        return { row: latest, secret: latestSecret };
      }
      if (!latestSecret.refreshToken || !latest.oauthTokenEndpoint) return null;

      // 事务外调用 Token Endpoint 静默刷新
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: latestSecret.refreshToken,
      });
      if (latest.oauthClientId) body.set('client_id', latest.oauthClientId);
      if (latestSecret.clientSecret) body.set('client_secret', latestSecret.clientSecret);
      if (latest.oauthResource) body.set('resource', latest.oauthResource);

      await lease.checkpoint('remote');
      const res = await deps.fetchImpl(latest.oauthTokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: body.toString(),
      });
      if (!res.ok) {
        deps.logger.warn(
          { traceId: ctx.traceId, tenantId: credTenantId, credId: latest.id, status: res.status },
          'OAuth 静默刷新失败，需触发重新授权',
        );
        return null;
      }
      await lease.checkpoint('remote');
      const { text: refreshText } = await readResponseWithByteLimit(res);
      const tokenJson = JSON.parse(refreshText) as {
        access_token?: string;
        refresh_token?: string;
        token_type?: string;
        expires_in?: number;
        scope?: string;
      };
      if (!tokenJson.access_token) return null;

      const nextSecret: StoredCredentialSecret = {
        ...latestSecret,
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token ?? latestSecret.refreshToken,
        tokenType: tokenJson.token_type ?? latestSecret.tokenType ?? 'Bearer',
      };
      const enc = encryptCredentialPayload(nextSecret as Record<string, unknown>, deps.keyRing);
      const nextExpiresAt = tokenJson.expires_in
        ? new Date(Date.now() + tokenJson.expires_in * 1000)
        : null;
      const newScopes = tokenJson.scope
        ? tokenJson.scope.split(/\s+/).filter(Boolean)
        : latest.grantedScopes;

      await lease.checkpoint('remote');
      const updated = await withTenantTransaction(deps.db, credTenantId, (tx) =>
        capabilityCredentialRepository.upsertActive(tx, credTenantId, {
          id: IdFactory.connectorCredential(),
          expected: latest,
          connectorId: latest.connectorId as ConnectorId,
          authScope: latest.authScope,
          authType: latest.authType,
          userId: latest.userId as UserId | null,
          encryptedPayload: enc.encryptedPayload,
          keyVersion: enc.keyVersion,
          maskedHint: latest.maskedHint,
          grantedScopes: newScopes,
          oauthClientId: latest.oauthClientId,
          oauthTokenEndpoint: latest.oauthTokenEndpoint,
          oauthResource: latest.oauthResource,
          expiresAt: nextExpiresAt,
          actorUserId: ctx.userId,
        }),
      );
      return { row: updated, secret: nextSecret };
      },
    );
  }

  return {
    /** 绑定或轮换静态凭证（API Key / Bearer / Basic） */
    async upsertStaticCredential(
      ctx: TenantContext,
      input: {
        readonly connectorId: ConnectorId;
        readonly authScope: Exclude<ConnectorAuthScope, 'NONE'>;
        readonly authType: 'API_KEY' | 'BEARER' | 'BASIC';
        readonly secret: StoredCredentialSecret;
      },
    ): Promise<{ readonly id: string; readonly maskedHint: string }> {
      const credTenantId = resolveCredTenantId(ctx, input.authScope);
      const scopeUserId = input.authScope === 'USER_PERSONAL' ? ctx.userId : null;
      const rawHintSource =
        input.secret.apiKey ?? input.secret.bearerToken ?? input.secret.username ?? '';
      const maskedHint = maskSecretValue(rawHintSource);
      const enc = encryptCredentialPayload(input.secret as Record<string, unknown>, deps.keyRing);

      // 并发写同一连接器作用域凭证时加分布式锁串行化，防止双 INSERT 撞唯一索引 uq_connector_cred_active
      const saved = await lock.withLock(
        {
          autoRenew: true,
          target: {
            scope: 'tenant',
            tenantId: credTenantId,
            resource: `capability:cred_write:${input.connectorId}:${scopeUserId ?? 'shared'}`,
          },
          ttlMs: 10_000,
          waitTimeoutMs: 5_000,
        },
        async (lease) => {
          await lease.checkpoint('remote');
          return withTenantTransaction(deps.db, credTenantId, (tx) =>
            capabilityCredentialRepository.upsertActive(tx, credTenantId, {
              id: IdFactory.connectorCredential(),
              connectorId: input.connectorId,
              authScope: input.authScope,
              authType: input.authType,
              userId: scopeUserId,
              encryptedPayload: enc.encryptedPayload,
              keyVersion: enc.keyVersion,
              maskedHint,
              actorUserId: ctx.userId,
            }),
          );
        },
      );
      return { id: saved.id, maskedHint: saved.maskedHint };
    },

    /** 写入或更新 OAuth 2.1 Token（自动并集合并 grantedScopes 支持 Step-Up） */
    async upsertOAuthCredential(
      ctx: TenantContext,
      input: {
        readonly connectorId: ConnectorId;
        readonly authScope: Exclude<ConnectorAuthScope, 'NONE'>;
        readonly accessToken: string;
        readonly refreshToken?: string;
        readonly tokenType?: string;
        readonly expiresIn?: number;
        readonly grantedScopes: readonly string[];
        readonly replaceScopes?: boolean;
        readonly oauthClientId?: string;
        readonly oauthClientSecret?: string;
        readonly oauthTokenEndpoint?: string;
        readonly oauthResource?: string;
      },
    ): Promise<ConnectorCredentialRow> {
      const credTenantId = resolveCredTenantId(ctx, input.authScope);
      const scopeUserId = input.authScope === 'USER_PERSONAL' ? ctx.userId : null;
      const payload: StoredCredentialSecret = {
        accessToken: input.accessToken,
        refreshToken: input.refreshToken,
        tokenType: input.tokenType ?? 'Bearer',
        clientSecret: input.oauthClientSecret,
      };
      const enc = encryptCredentialPayload(payload as Record<string, unknown>, deps.keyRing);
      const expiresAt = input.expiresIn ? new Date(Date.now() + input.expiresIn * 1000) : null;
      // OAuth 并发回调同时落库凭证时加分布式锁串行化，防止双 INSERT 撞唯一索引 uq_connector_cred_active
      return lock.withLock(
        {
          autoRenew: true,
          target: {
            scope: 'tenant',
            tenantId: credTenantId,
            resource: `capability:cred_write:${input.connectorId}:${scopeUserId ?? 'shared'}`,
          },
          ttlMs: 10_000,
          waitTimeoutMs: 5_000,
        },
        async (lease) => {
          await lease.checkpoint('remote');
          return withTenantTransaction(deps.db, credTenantId, (tx) =>
            capabilityCredentialRepository.upsertActive(tx, credTenantId, {
              id: IdFactory.connectorCredential(),
              connectorId: input.connectorId,
              authScope: input.authScope,
              authType: 'OAUTH_2_1',
              userId: scopeUserId,
              encryptedPayload: enc.encryptedPayload,
              keyVersion: enc.keyVersion,
              maskedHint: 'OAuth 2.1 已授权',
              grantedScopes: input.grantedScopes,
              replaceScopes: input.replaceScopes,
              oauthClientId: input.oauthClientId ?? null,
              oauthTokenEndpoint: input.oauthTokenEndpoint ?? null,
              oauthResource: input.oauthResource ?? null,
              expiresAt,
              actorUserId: ctx.userId,
            }),
          );
        },
      );
    },

    /** 吊销生效凭证 */
    async revokeCredential(
      ctx: TenantContext,
      input: {
        readonly connectorId: ConnectorId;
        readonly authScope: Exclude<ConnectorAuthScope, 'NONE'>;
      },
    ): Promise<number> {
      const credTenantId = resolveCredTenantId(ctx, input.authScope);
      return withTenantTransaction(deps.db, credTenantId, (tx) =>
        capabilityCredentialRepository.revokeByTarget(tx, credTenantId, {
          connectorId: input.connectorId,
          authScope: input.authScope,
          userId: input.authScope === 'USER_PERSONAL' ? ctx.userId : null,
          actorUserId: ctx.userId,
        }),
      );
    },

    /** 运行期获取并按需静默刷新凭证；缺失或刷新失败返回 null（交由上层触发 SUSPEND_AUTH） */
    async resolveRuntimeAuth(
      ctx: TenantContext,
      input: {
        readonly connectorId: ConnectorId;
        readonly authScope: ConnectorAuthScope;
        readonly authType: ConnectorAuthType;
        readonly authConfig: Record<string, unknown>;
      },
    ): Promise<ResolvedAuthHeaders | null> {
      if (input.authScope === 'NONE' || input.authType === 'NONE') {
        return { headers: {}, query: {}, grantedScopes: [] };
      }
      const credTenantId = resolveCredTenantId(ctx, input.authScope);
      const row = await withTenantTransaction(deps.db, credTenantId, (tx) =>
        capabilityCredentialRepository.findActive(tx, credTenantId, {
          connectorId: input.connectorId,
          authScope: input.authScope as Exclude<ConnectorAuthScope, 'NONE'>,
          userId: input.authScope === 'USER_PERSONAL' ? ctx.userId : null,
        }),
      );
      if (!row) return null;
      const refreshed = await refreshOAuthTokenIfNeeded(ctx, credTenantId, row);
      if (!refreshed) return null;
      return buildAuthTransport(
        refreshed.row.authType,
        refreshed.secret,
        input.authConfig,
        refreshed.row.grantedScopes ?? [],
      );
    },

    /** 加密内联配置密钥（如预注册 OAuth clientSecret），强绑定 AAD 防跨连接器密文替换 */
    encryptInlineSecret(plain: string, aad: string): string {
      return encryptCredentialPayload({ secret: plain }, deps.keyRing, aad).encryptedPayload;
    },

    /** 解密内联配置密钥（自动兼容 v1/v2 密文） */
    decryptInlineSecret(cipherText: string, aad: string): string {
      const decoded = decryptCredentialPayload<{ secret?: string }>(cipherText, deps.keyRing, aad);
      return typeof decoded.secret === 'string' ? decoded.secret : '';
    },
  };
}

export type CredentialVaultService = ReturnType<typeof createCredentialVaultService>;
