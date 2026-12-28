import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  storeRepository,
  subscriptionRepository,
  tenantRepository,
  userRepository,
  wecomConnectionRepository,
  wecomSidebarRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { RedisHandle } from '@lingshu/redis';
import {
  AppError,
  assertPermission,
  RedisKeys,
  TenantIdSchema,
  type Logger,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
  type WecomConnectionId,
  type WecomMemberId,
} from '@lingshu/shared';
import type { WecomGatewayPort } from '../ports.js';
import type { createWecomConnectionService } from './wecom-connection.service.js';

export interface WecomSidebarPrincipal {
  readonly sessionId: string;
  readonly tenantId: TenantId;
  readonly connectionId: WecomConnectionId;
  readonly wecomMemberId: WecomMemberId;
  readonly wecomUserId: string;
  readonly memberName: string;
  readonly identityTrack: 'BOUND_USER' | 'COLLABORATOR';
  readonly boundUserId: UserId | null;
  readonly boundRole: 'tenant_owner' | 'store_manager' | 'store_operator' | null;
  readonly planCode: PlanCode;
  readonly tenantReadOnly: boolean;
  readonly storeScope: {
    readonly resolvedStoreId: StoreId | null;
    readonly isUnassignedMultiStore: boolean;
    readonly isMultiStore: boolean;
    readonly lastPickedStoreId: StoreId | null;
  };
  readonly epoch: number;
}

export function resolveSidebarCapsuleScopeKey(
  principal: WecomSidebarPrincipal,
): 'ALL_STORES' | 'GLOBAL' | StoreId {
  if (principal.boundRole === 'tenant_owner' && !principal.storeScope.resolvedStoreId) {
    return 'ALL_STORES';
  }
  return principal.storeScope.resolvedStoreId ?? 'GLOBAL';
}

export function buildSidebarTenantContext(
  principal: WecomSidebarPrincipal,
  traceId: TraceId,
): TenantContext {
  return {
    traceId,
    tenantId: principal.tenantId,
    userId:
      principal.identityTrack === 'BOUND_USER' && principal.boundUserId
        ? principal.boundUserId
        : ('usr_system_wecom' as UserId),
    role:
      principal.identityTrack === 'BOUND_USER' && principal.boundRole
        ? principal.boundRole
        : 'store_operator',
    storeId: principal.storeScope.resolvedStoreId ?? undefined,
    entitlements: { planCode: principal.planCode },
  };
}

export async function evictSidebarSessionsForMember(
  redis: RedisHandle['client'],
  tenantId: TenantId,
  memberId: WecomMemberId,
): Promise<void> {
  const setKey = RedisKeys.wecomSidebarMemberSids(tenantId, memberId);
  const sids = await redis.smembers(setKey);
  if (sids.length > 0) {
    const keys = sids.map((sid) => RedisKeys.wecomSidebarSession(tenantId, sid));
    await redis.del(...keys, setKey);
  } else {
    await redis.del(setKey);
  }
}

const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const VERIFY_FILE_RE = /^WW_verify_[A-Za-z0-9_-]{8,64}\.txt$/;

/** 拦截全部私有/环回/链路本地/文档/保留 IPv4 与 IPv6 网段（INV-08 / R2-P2-5） */
export function isBlockedPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    const [a, b, c] = parts as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && c === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('::ffff:')) return true;
    if (clean.startsWith('64:ff9b:')) return true;
    if (clean.startsWith('2001:db8:') || clean.startsWith('2001:0db8:')) return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true;
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) return true;
    if (clean.startsWith('ff')) return true;
    return false;
  }
  return true;
}

function withTimeout<T>(promise: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(AppError.of({ code: 'WECOM_DOMAIN_PROBE_FAILED', httpStatus: 422, message: msg }));
    }, ms);
    promise
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch((e) => {
        clearTimeout(timer);
        reject(e);
      });
  });
}

function httpsGetPinned(opts: {
  readonly host: string;
  readonly port: number;
  readonly path: string;
  readonly servername: string;
  readonly hostHeader: string;
  readonly timeoutMs: number;
  readonly maxBytes: number;
}): Promise<{ readonly statusCode: number; readonly body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: opts.host,
        port: opts.port,
        path: opts.path,
        method: 'GET',
        servername: opts.servername,
        headers: { Host: opts.hostHeader, 'User-Agent': 'LingShu-WeCom-Domain-Probe/1.0' },
        agent: false,
        timeout: opts.timeoutMs,
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > opts.maxBytes) {
            req.destroy();
            reject(
              AppError.of({
                code: 'WECOM_DOMAIN_PROBE_FAILED',
                httpStatus: 422,
                message: '校验文件响应超过 4KB 上限，请检查网关静态文件配置',
              }),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({ statusCode, body: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy();
      reject(AppError.of({ code: 'WECOM_DOMAIN_PROBE_FAILED', httpStatus: 422, message: '连接自有域名超时（3秒），请检查 HTTPS 与防火墙配置' }));
    });
    req.on('error', () => {
      reject(AppError.of({ code: 'WECOM_DOMAIN_PROBE_FAILED', httpStatus: 422, message: '无法连接自有域名 HTTPS 服务，请检查 SSL 证书与 CNAME 指向' }));
    });
    req.end();
  });
}

export interface WecomSidebarAuthServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly gateway: WecomGatewayPort;
  readonly connectionService: ReturnType<typeof createWecomConnectionService>;
  readonly stateSecret: string;
  readonly cnameTarget: string;
  readonly isProduction: boolean;
  readonly devBaseUrl?: string;
  readonly logger: Logger;
}

export function createWecomSidebarAuthService(deps: WecomSidebarAuthServiceDeps) {
  function assertOwnerOnly(ctx: TenantContext): void {
    if (ctx.role !== 'tenant_owner') {
      throw AppError.forbidden('仅企业主（老板）可配置企微侧边栏安全域名与全员开关');
    }
  }

  function signOAuthState(nonce: string, corpId: string): string {
    const sig = createHmac('sha256', deps.stateSecret).update(`${nonce}:${corpId}`).digest('base64url');
    return `${nonce}.${sig}`;
  }

  function verifyOAuthStateSignature(state: string, corpId: string): string {
    const dot = state.indexOf('.');
    if (dot <= 0 || dot === state.length - 1) {
      throw AppError.unauthorized('授权状态参数无效，请重新打开侧边栏');
    }
    const nonce = state.slice(0, dot);
    const sig = state.slice(dot + 1);
    const expected = createHmac('sha256', deps.stateSecret).update(`${nonce}:${corpId}`).digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw AppError.unauthorized('授权状态签名校验失败，请重新打开侧边栏');
    }
    return nonce;
  }

  async function issueSessionRedis(input: {
    readonly tenantId: TenantId;
    readonly sid: string;
    readonly connectionId: WecomConnectionId;
    readonly wecomMemberId: WecomMemberId;
    readonly epoch: number;
  }): Promise<void> {
    const TTL_SEC = 12 * 3600;
    const sessKey = RedisKeys.wecomSidebarSession(input.tenantId, input.sid);
    const setKey = RedisKeys.wecomSidebarMemberSids(input.tenantId, input.wecomMemberId);
    await deps.redis
      .multi()
      .set(
        sessKey,
        JSON.stringify({
          connectionId: input.connectionId,
          wecomMemberId: input.wecomMemberId,
          epoch: input.epoch,
        }),
        'EX',
        TTL_SEC,
      )
      .sadd(setKey, input.sid)
      .expire(setKey, TTL_SEC)
      .exec();
  }

  return {
    /** 生成企微 OAuth2 授权跳转 URL（生产强校验 Host === conn.sidebarDomain，redirect_uri 锁 DB 域名） */
    async buildAuthorizeRedirectUrl(input: {
      readonly corpId: string;
      readonly redirectPath: string;
      readonly requestHost?: string;
    }): Promise<string> {
      const path = input.redirectPath.trim();
      if (!path.startsWith('/wecom-sidebar') || path.includes('//') || path.includes('\\') || /[\r\n\0]/.test(path)) {
        throw AppError.validation({ redirectPath: ['非法的侧边栏回调路径'] });
      }
      const route = await withPlatformAdminTransaction(deps.db, (tx) =>
        wecomConnectionRepository.lookupActiveConnectionRouteByCorpIdPlatform(tx, input.corpId),
      );
      if (!route) {
        throw AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '未找到激活态企业微信连接' });
      }
      const conn = await withTenantTransaction(deps.db, route.tenantId, (tx) =>
        wecomConnectionRepository.findById(tx, route.tenantId, route.id),
      );
      if (!conn || conn.status !== 'ACTIVE') {
        throw AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '企业微信连接已失效' });
      }
      const configuredDomain = conn.sidebarDomain?.trim().toLowerCase() ?? null;
      if (deps.isProduction) {
        if (!configuredDomain) {
          throw AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '企业尚未配置侧边栏可信域名' });
        }
        const normalizedHost = (input.requestHost ?? '').trim().toLowerCase().replace(/:443$/, '');
        if (normalizedHost && normalizedHost !== configuredDomain) {
          throw AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '当前访问域名与已配置侧边栏域名不一致' });
        }
      }
      const baseOrigin = configuredDomain
        ? `https://${configuredDomain}`
        : (deps.devBaseUrl ?? 'http://localhost:5173').replace(/\/+$/, '');

      const nonce = randomBytes(16).toString('base64url');
      const state = signOAuthState(nonce, input.corpId);
      await deps.redis.set(
        RedisKeys.wecomSidebarOAuthState(nonce),
        JSON.stringify({ corpId: input.corpId, tenantId: route.tenantId, connectionId: route.id, redirectPath: path }),
        'EX',
        300,
      );

      const redirectUri = `${baseOrigin}${path}`;
      const params = new URLSearchParams({
        appid: input.corpId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'snsapi_base',
        state,
      });
      return `https://open.weixin.qq.com/connect/oauth2/authorize?${params.toString()}#wechat_redirect`;
    },

    /** 核销一次性签名 state 并签发双轨侧边栏受限会话 */
    async exchangeOAuthCode(input: {
      readonly corpId: string;
      readonly code: string;
      readonly state: string;
    }): Promise<{
      readonly rawToken: string;
      readonly principal: WecomSidebarPrincipal;
      readonly entitlements: ReturnType<typeof getWecomPlanEntitlements>;
      readonly allowedOrigin: string | null;
    }> {
      const nonce = verifyOAuthStateSignature(input.state, input.corpId);
      const stateKey = RedisKeys.wecomSidebarOAuthState(nonce);
      const rawState = await deps.redis.getdel(stateKey);
      if (!rawState) {
        throw AppError.unauthorized('授权链接已过期或已使用，请重新打开侧边栏');
      }
      const stored = JSON.parse(rawState) as {
        corpId: string;
        tenantId: TenantId;
        connectionId: WecomConnectionId;
      };
      if (stored.corpId !== input.corpId) {
        throw AppError.unauthorized('授权企业主体不匹配');
      }

      const connCtx = await withTenantTransaction(deps.db, stored.tenantId, (tx) =>
        deps.connectionService.getActiveConnectionWithCreds(tx, stored.tenantId),
      );
      if (!connCtx || connCtx.connection.id !== stored.connectionId) {
        throw AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '企业微信连接已失效' });
      }
      if (!deps.gateway.getOAuthUserInfo) {
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 503, message: '企微 OAuth 网关未配置' });
      }
      const { wecomUserId } = await deps.gateway.getOAuthUserInfo(
        stored.tenantId,
        connCtx.connection.id,
        connCtx.creds,
        input.code,
      );

      const member = await withTenantTransaction(deps.db, stored.tenantId, (tx) =>
        wecomConnectionRepository.findMemberByWecomUserId(tx, stored.tenantId, connCtx.connection.id, wecomUserId),
      );
      if (!member || !member.isActive) {
        throw AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '未同步到你的在职企微成员记录，请联系管理员同步通讯录' });
      }

      const sid = randomBytes(24).toString('base64url');
      await issueSessionRedis({
        tenantId: stored.tenantId,
        sid,
        connectionId: connCtx.connection.id,
        wecomMemberId: member.id,
        epoch: connCtx.connection.sidebarRevocationEpoch,
      });

      const rawToken = `${stored.tenantId}.${sid}`;
      const principal = await this.verifySidebarSessionLive(rawToken, { isWriteAction: false });
      return {
        rawToken,
        principal,
        entitlements: getWecomPlanEntitlements(principal.planCode),
        allowedOrigin: connCtx.connection.sidebarDomain ? `https://${connCtx.connection.sidebarDomain}` : null,
      };
    },

    /** 每次侧边栏请求实时核验（零事务内 Redis I/O，失败于事务外驱逐） */
    async verifySidebarSessionLive(
      rawToken: string,
      opts: { readonly isWriteAction: boolean },
    ): Promise<WecomSidebarPrincipal> {
      const dotIdx = rawToken.indexOf('.');
      if (dotIdx <= 0 || dotIdx === rawToken.length - 1) {
        throw AppError.unauthorized('请重新在企业微信侧边栏打开');
      }
      const parsedTid = TenantIdSchema.safeParse(rawToken.slice(0, dotIdx));
      const sid = rawToken.slice(dotIdx + 1);
      if (!parsedTid.success || !sid) {
        throw AppError.unauthorized('请重新在企业微信侧边栏打开');
      }
      const tenantId = parsedTid.data;
      const sessRaw = await deps.redis.get(RedisKeys.wecomSidebarSession(tenantId, sid));
      if (!sessRaw) {
        throw AppError.unauthorized('侧边栏登录状态已失效，请重新打开');
      }
      const cached = JSON.parse(sessRaw) as {
        connectionId: WecomConnectionId;
        wecomMemberId: WecomMemberId;
        epoch: number;
      };

      type Verdict =
        | { readonly ok: true; readonly principal: WecomSidebarPrincipal }
        | { readonly ok: false; readonly evict: 'MEMBER' | 'SINGLE' | 'NONE'; readonly error: AppError };

      const verdict = await withTenantTransaction<Verdict>(deps.db, tenantId, async (tx) => {
        const [tenant, sub, conn, member] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          subscriptionRepository.findByTenant(tx, tenantId),
          wecomConnectionRepository.findActiveByTenant(tx, tenantId),
          wecomConnectionRepository.findMemberById(tx, tenantId, cached.wecomMemberId),
        ]);

        if (
          !tenant ||
          tenant.status === 'INACTIVE' ||
          tenant.status === 'TRIAL' ||
          tenant.status === 'ARCHIVED' ||
          tenant.isFrozen
        ) {
          return {
            ok: false,
            evict: 'MEMBER',
            error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '企业账号未激活或已冻结' }),
          };
        }
        if (!sub || sub.status === 'INACTIVE' || sub.status === 'TRIAL' || sub.status === 'ARCHIVED') {
          return {
            ok: false,
            evict: 'SINGLE',
            error: AppError.of({
              code: 'WECOM_PLAN_REQUIRED',
              httpStatus: 403,
              message: '企业订阅未生效或已失效，请联系老板升级或续费',
              action: 'UPGRADE_PLAN',
            }),
          };
        }
        const ent = getWecomPlanEntitlements(sub.planCode);
        if (!ent.allowSidebarRealUse) {
          return {
            ok: false,
            evict: 'SINGLE',
            error: AppError.of({
              code: 'WECOM_PLAN_REQUIRED',
              httpStatus: 403,
              message: '当前体验版暂不支持真实侧边栏，请联系老板升级套餐',
              action: 'UPGRADE_PLAN',
            }),
          };
        }
        if (!conn || conn.id !== cached.connectionId || conn.status !== 'ACTIVE') {
          return {
            ok: false,
            evict: 'MEMBER',
            error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '企业微信连接已失效' }),
          };
        }
        if (conn.sidebarRevocationEpoch !== cached.epoch) {
          return {
            ok: false,
            evict: 'SINGLE',
            error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '登录权限已更新，请重新打开侧边栏' }),
          };
        }
        if (!member || !member.isActive) {
          return {
            ok: false,
            evict: 'MEMBER',
            error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '你的企微账号未在职，暂无法使用企微侧边栏' }),
          };
        }

        let boundRole: WecomSidebarPrincipal['boundRole'] = null;
        let effectiveStoreId: StoreId | null = member.storeId;
        if (member.boundUserId) {
          const user = await userRepository.findById(tx, tenantId, member.boundUserId);
          if (!user || user.status !== 'ACTIVE' || user.role === 'platform_admin') {
            return {
              ok: false,
              evict: 'MEMBER',
              error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '绑定的畅营家账号不可用，请联系管理员处理' }),
            };
          }
          boundRole = user.role as WecomSidebarPrincipal['boundRole'];
          effectiveStoreId = boundRole === 'tenant_owner' ? null : ((user.storeId as StoreId | null) ?? member.storeId);
        } else if (!conn.sidebarAllowAllActiveMembers) {
          return {
            ok: false,
            evict: 'MEMBER',
            error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '企业暂未开启全员使用权限，请联系门店管理员绑定账号' }),
          };
        }

        let resolvedStoreId: StoreId | null = null;
        let isUnassignedMultiStore = false;
        let isMultiStore = false;
        if (boundRole === 'tenant_owner') {
          const sample = await storeRepository.listActiveSample(tx, tenantId, 2);
          isMultiStore = sample.length > 1;
          resolvedStoreId = sample.length === 1 ? (sample[0]!.id as StoreId) : null;
          isUnassignedMultiStore = false;
        } else if (effectiveStoreId) {
          const st = await storeRepository.findById(tx, tenantId, effectiveStoreId);
          if (!st || st.deletedAt || st.status !== 'ACTIVE') {
            return {
              ok: false,
              evict: 'NONE',
              error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '当前所属门店已冻结，暂不可操作' }),
            };
          }
          resolvedStoreId = effectiveStoreId;
        } else {
          const sample = await storeRepository.listActiveSample(tx, tenantId, 2);
          isMultiStore = sample.length > 1;
          if (sample.length === 1) resolvedStoreId = sample[0]!.id as StoreId;
          else if (sample.length > 1) isUnassignedMultiStore = true;
        }

        const tenantReadOnly = tenant.status === 'FROZEN_READONLY' || sub.status === 'FROZEN_READONLY';
        if (tenantReadOnly && opts.isWriteAction) {
          return {
            ok: false,
            evict: 'NONE',
            error: AppError.of({ code: 'TENANT_FROZEN_READONLY', httpStatus: 403, message: '企业账户处于只读欠费状态，暂不可执行写操作' }),
          };
        }

        return {
          ok: true,
          principal: {
            sessionId: sid,
            tenantId,
            connectionId: conn.id,
            wecomMemberId: member.id,
            wecomUserId: member.wecomUserId,
            memberName: member.name,
            identityTrack: member.boundUserId ? 'BOUND_USER' : 'COLLABORATOR',
            boundUserId: member.boundUserId,
            boundRole,
            planCode: sub.planCode,
            tenantReadOnly,
            storeScope: {
              resolvedStoreId,
              isUnassignedMultiStore,
              isMultiStore,
              lastPickedStoreId: member.lastPickedStoreId,
            },
            epoch: conn.sidebarRevocationEpoch,
          },
        };
      });

      if (!verdict.ok) {
        if (verdict.evict === 'MEMBER') {
          await evictSidebarSessionsForMember(deps.redis, tenantId, cached.wecomMemberId);
        } else if (verdict.evict === 'SINGLE') {
          await deps.redis.del(RedisKeys.wecomSidebarSession(tenantId, sid));
        }
        throw verdict.error;
      }
      return verdict.principal;
    },

    /** 签发企微 JS-SDK 企业与应用双签名 */
    async signJsSdk(
      principal: WecomSidebarPrincipal,
      input: { readonly url: string; readonly forceRefresh?: boolean },
    ) {
      const cleanUrl = input.url.split('#')[0] ?? input.url;
      const connCtx = await withTenantTransaction(deps.db, principal.tenantId, (tx) =>
        deps.connectionService.getActiveConnectionWithCreds(tx, principal.tenantId),
      );
      if (!connCtx || !deps.gateway.getJsApiTickets) {
        throw AppError.of({ code: 'WECOM_GATEWAY_FAILED', httpStatus: 503, message: '企微 JS-SDK 签名能力暂不可用' });
      }
      const { corpTicket, agentTicket } = await deps.gateway.getJsApiTickets(
        principal.tenantId,
        connCtx.connection.id,
        connCtx.creds,
        input.forceRefresh,
      );
      const timestamp = Math.floor(Date.now() / 1000);
      const nonceStr = randomBytes(10).toString('hex');
      const sha1 = (ticket: string) =>
        createHash('sha1')
          .update(`jsapi_ticket=${ticket}&noncestr=${nonceStr}&timestamp=${timestamp}&url=${cleanUrl}`)
          .digest('hex');

      return {
        corpId: connCtx.connection.corpId,
        agentId: connCtx.connection.agentId,
        timestamp,
        nonceStr,
        corpSignature: sha1(corpTicket),
        agentSignature: sha1(agentTicket),
      };
    },

    // --- 商家端 /scrm 侧边栏配置与域名体检（老板独占） ---

    async getSidebarConfig(ctx: TenantContext) {
      assertPermission(ctx, 'lead.view');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const conn = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
        if (!conn) return null;
        const verifyFile = await wecomSidebarRepository.findVerifyFileByConnection(tx, ctx.tenantId, conn.id);
        return {
          corpId: conn.corpId,
          agentId: conn.agentId,
          sidebarDomain: conn.sidebarDomain,
          sidebarDomainVerifiedAt: conn.sidebarDomainVerifiedAt?.toISOString() ?? null,
          sidebarAllowAllActiveMembers: conn.sidebarAllowAllActiveMembers,
          cnameTarget: deps.cnameTarget,
          verifyFileName: verifyFile?.fileName ?? null,
          verifyFileUploadedAt: verifyFile?.updatedAt.toISOString() ?? null,
          authorizeUrl: conn.sidebarDomain
            ? `https://${conn.sidebarDomain}/api/v1/wecom-sidebar/auth/authorize?corpId=${encodeURIComponent(conn.corpId)}`
            : null,
        };
      });
    },

    async updateSidebarConfig(
      ctx: TenantContext,
      input: { readonly sidebarDomain?: string | null; readonly sidebarAllowAllActiveMembers?: boolean },
    ) {
      assertOwnerOnly(ctx);
      let normalizedDomain: string | null | undefined = input.sidebarDomain;
      if (typeof normalizedDomain === 'string') {
        normalizedDomain = normalizedDomain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
        if (!normalizedDomain) {
          normalizedDomain = null;
        } else if (!HOSTNAME_RE.test(normalizedDomain) || normalizedDomain === 'localhost') {
          throw AppError.validation({ sidebarDomain: ['请输入合法的已备案公网子域名（如 scrm.example.com）'] });
        }
      }

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const conn = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
        if (!conn) {
          throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '请先绑定企业微信连接' });
        }
        const turningOffAllMembers =
          input.sidebarAllowAllActiveMembers === false && conn.sidebarAllowAllActiveMembers === true;
        const domainChanged = normalizedDomain !== undefined && normalizedDomain !== conn.sidebarDomain;
        const updated = await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, conn.id, {
          ...(normalizedDomain !== undefined ? { sidebarDomain: normalizedDomain } : {}),
          ...(domainChanged ? { sidebarDomainVerifiedAt: null } : {}),
          ...(input.sidebarAllowAllActiveMembers !== undefined
            ? { sidebarAllowAllActiveMembers: input.sidebarAllowAllActiveMembers }
            : {}),
          // 关闭全员即开即用开关时自增 Epoch，实时驱逐所有未绑定协作者会话
          ...(turningOffAllMembers ? { bumpSidebarRevocationEpoch: true } : {}),
        });
        return updated!;
      });
    },

    async uploadVerifyFile(
      ctx: TenantContext,
      input: { readonly fileName: string; readonly fileContent: string },
    ) {
      assertOwnerOnly(ctx);
      if (!VERIFY_FILE_RE.test(input.fileName)) {
        throw AppError.validation({ fileName: ['校验文件名须符合 WW_verify_*.txt 格式'] });
      }
      if (Buffer.byteLength(input.fileContent, 'utf8') > 1024) {
        throw AppError.validation({ fileContent: ['校验文件内容不可超过 1KB'] });
      }
      try {
        return await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const conn = await wecomConnectionRepository.lockActiveByTenant(tx, ctx.tenantId);
          if (!conn) {
            throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '请先绑定企业微信连接' });
          }
          return wecomSidebarRepository.upsertVerifyFileForConnection(tx, ctx.tenantId, {
            connectionId: conn.id,
            fileName: input.fileName.trim(),
            fileContent: input.fileContent.trim(),
            uploadedByUserId: ctx.userId,
          });
        });
      } catch (err) {
        const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
        if (code === '23505') {
          throw AppError.of({
            code: 'WECOM_VERIFY_FILE_CONFLICT',
            httpStatus: 409,
            message: '该校验文件名已被其他企业占用，请核对文件是否重复上传',
          });
        }
        throw err;
      }
    },

    async probeSidebarDomain(ctx: TenantContext) {
      assertOwnerOnly(ctx);
      const rlKey = RedisKeys.wecomDomainProbeRateLimit(ctx.tenantId);
      const locked = await deps.redis.set(rlKey, '1', 'EX', 10, 'NX');
      if (!locked) {
        throw AppError.of({ code: 'WECOM_DOMAIN_PROBE_FAILED', httpStatus: 429, message: '连通性体检过于频繁，请 10 秒后再试' });
      }

      const { conn, verifyFile } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const active = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
        if (!active) {
          throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '请先绑定企业微信连接' });
        }
        const file = await wecomSidebarRepository.findVerifyFileByConnection(tx, ctx.tenantId, active.id);
        return { conn: active, verifyFile: file };
      });
      if (!conn.sidebarDomain || !HOSTNAME_RE.test(conn.sidebarDomain) || conn.sidebarDomain.toLowerCase() === 'localhost') {
        throw AppError.of({ code: 'WECOM_DOMAIN_PROBE_FAILED', httpStatus: 400, message: '请先保存合法的公网已备案子域名' });
      }
      if (!verifyFile) {
        throw AppError.of({ code: 'WECOM_DOMAIN_PROBE_FAILED', httpStatus: 400, message: '请先上传 WW_verify_*.txt 校验文件' });
      }

      const [v4s, v6s] = await withTimeout(
        Promise.all([
          dns.promises.resolve4(conn.sidebarDomain).catch(() => [] as string[]),
          dns.promises.resolve6(conn.sidebarDomain).catch(() => [] as string[]),
        ]),
        2000,
        '域名 DNS 解析超时（2秒），请检查 CNAME 记录',
      );
      const allIps = [...v4s, ...v6s];
      if (allIps.length === 0 || allIps.some((ip) => isBlockedPrivateOrReservedIp(ip))) {
        throw AppError.of({
          code: 'WECOM_DOMAIN_PROBE_FAILED',
          httpStatus: 400,
          message: '域名解析指向受限或内网地址，请检查公网 CNAME 配置',
        });
      }

      const verifiedIp = allIps[0]!;
      const { statusCode, body } = await httpsGetPinned({
        host: verifiedIp,
        port: 443,
        path: `/${verifyFile.fileName}`,
        servername: conn.sidebarDomain,
        hostHeader: conn.sidebarDomain,
        timeoutMs: 3000,
        maxBytes: 4096,
      });
      if (statusCode >= 300 && statusCode < 400) {
        throw AppError.of({ code: 'WECOM_DOMAIN_PROBE_FAILED', httpStatus: 422, message: '校验文件不可返回重定向，请确认网关直出根路径' });
      }
      if (statusCode !== 200 || body.trim() !== verifyFile.fileContent.trim()) {
        throw AppError.of({
          code: 'WECOM_DOMAIN_PROBE_FAILED',
          httpStatus: 422,
          message: `域名校验文件未通过验证（HTTP ${statusCode}），请核对 CNAME 与文件内容`,
        });
      }

      const verifiedAt = new Date();
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, conn.id, {
          sidebarDomainVerifiedAt: verifiedAt,
        }),
      );
      return { ok: true, verifiedAt: verifiedAt.toISOString(), domain: conn.sidebarDomain };
    },

    /** 拉取企微部门树 */
    async listDepartments(ctx: TenantContext) {
      assertPermission(ctx, 'connector.manage');
      const connCtx = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId),
      );
      if (!connCtx) {
        throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '请先绑定企业微信连接' });
      }
      if (!deps.gateway.listDepartments) return [];
      return deps.gateway.listDepartments(ctx.tenantId, connCtx.connection.id, connCtx.creds);
    },

    /** 按部门两步（dryRun + conflictResolutions）批量分店，提交后事务外驱逐受影响成员会话 */
    async assignMembersByDepartments(
      ctx: TenantContext,
      input: {
        readonly mappings: ReadonlyArray<{ readonly departmentId: number; readonly storeId: StoreId }>;
        readonly dryRun?: boolean;
        readonly conflictResolutions?: Readonly<Record<string, StoreId>>;
      },
    ) {
      assertPermission(ctx, 'connector.manage');
      const sub = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        subscriptionRepository.findByTenant(tx, ctx.tenantId),
      );
      const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
      if (!ent.allowRealBinding) {
        throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '体验版暂不支持批量分店，请升级套餐', action: 'UPGRADE_PLAN' });
      }

      const deptStoreMap = new Map<number, StoreId>(input.mappings.map((m) => [m.departmentId, m.storeId]));
      const targetStoreIds = [...new Set([...deptStoreMap.values(), ...Object.values(input.conflictResolutions ?? {})])];

      if (ctx.role !== 'tenant_owner') {
        if (!ctx.storeId || targetStoreIds.some((sid) => sid !== ctx.storeId)) {
          throw AppError.forbidden('店长仅可将企微部门批量分配至本门店');
        }
      }

      const result = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const conn = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
        if (!conn) {
          throw AppError.of({ code: 'WECOM_CONNECTION_NOT_FOUND', httpStatus: 404, message: '请先绑定企业微信连接' });
        }
        const [stores, members, users] = await Promise.all([
          storeRepository.findByIds(tx, ctx.tenantId, targetStoreIds),
          wecomConnectionRepository.listMembers(tx, ctx.tenantId, conn.id),
          userRepository.listByTenant(tx, ctx.tenantId),
        ]);
        const validStoreMap = new Map(
          stores.filter((s) => !s.deletedAt && s.status === 'ACTIVE').map((s) => [s.id as StoreId, s.name]),
        );
        for (const sid of targetStoreIds) {
          if (!validStoreMap.has(sid)) {
            throw AppError.validation({ mappings: [`目标门店不存在或已冻结`] });
          }
        }
        const userById = new Map(users.map((u) => [u.id, u]));

        const updates: Array<{ readonly memberId: WecomMemberId; readonly storeId: StoreId }> = [];
        const conflicts: Array<{
          readonly memberId: WecomMemberId;
          readonly memberName: string;
          readonly candidateStores: ReadonlyArray<{ readonly storeId: StoreId; readonly storeName: string }>;
        }> = [];

        for (const m of members) {
          if (!m.isActive) continue;
          if (ctx.role !== 'tenant_owner') {
            if (m.storeId && m.storeId !== ctx.storeId) continue;
            if (m.boundUserId) {
              const u = userById.get(m.boundUserId);
              if (u && (u.role === 'tenant_owner' || (u.storeId && u.storeId !== ctx.storeId))) continue;
            }
          }
          const matchedStores = [
            ...new Set((m.departmentIdsJson ?? []).map((did) => deptStoreMap.get(did)).filter((s): s is StoreId => Boolean(s))),
          ];
          if (matchedStores.length === 0) continue;
          if (matchedStores.length === 1) {
            if (m.storeId !== matchedStores[0]) {
              updates.push({ memberId: m.id, storeId: matchedStores[0]! });
            }
          } else {
            const resolved = input.conflictResolutions?.[m.id];
            if (resolved && matchedStores.includes(resolved)) {
              if (m.storeId !== resolved) updates.push({ memberId: m.id, storeId: resolved });
            } else {
              conflicts.push({
                memberId: m.id,
                memberName: m.name,
                candidateStores: matchedStores.map((sid) => ({
                  storeId: sid,
                  storeName: validStoreMap.get(sid) ?? '门店',
                })),
              });
            }
          }
        }

        if (input.dryRun || conflicts.length > 0) {
          return { dryRun: true, updatedCount: updates.length, conflicts, evictedMemberIds: [] as WecomMemberId[] };
        }
        const updatedIds = await wecomConnectionRepository.batchUpdateMemberStores(tx, ctx.tenantId, updates);
        return { dryRun: false, updatedCount: updatedIds.length, conflicts: [], evictedMemberIds: updatedIds };
      });

      if (!result.dryRun && result.evictedMemberIds.length > 0) {
        await Promise.all(
          result.evictedMemberIds.map((mid) => evictSidebarSessionsForMember(deps.redis, ctx.tenantId, mid)),
        );
      }
      return {
        dryRun: result.dryRun,
        updatedCount: result.updatedCount,
        conflicts: result.conflicts,
      };
    },
  };
}

export type WecomSidebarAuthService = ReturnType<typeof createWecomSidebarAuthService>;
