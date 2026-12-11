# 968 技术方案代码设计附录（for review check）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：设计示意（待评审，尚未写入生产源码）

本附录提供本次方案中决定正确性、契约安全与状态机不变量的核心代码骨架，供评审核查；外围列表样式与表单样板省略，实现阶段沿用 `@lingshu/ui` 现有组件范式。

---

## 1. 契约增量与人话标签映射

**目标文件（修改）**：
- `packages/shared/src/a2ui-actions.ts`
- `packages/shared/src/a2ui-catalog.ts`
- `packages/shared/src/capability.ts`

```ts
// [设计示意] packages/shared/src/a2ui-actions.ts（增量 diff）
export const A2UI_DIRECT_API_KEYS = [
  'compliance.rewrite',
  'compliance.check',
  'connector.oauth_start',
  'connector.complete_key',
  'connector.auth_cancel',
] as const;
```

```ts
// [设计示意] packages/shared/src/a2ui-catalog.ts（connector_auth 向后兼容增量）
connector_auth: z
  .object({
    authRequestId: z.string().startsWith('cauth_'),
    connectorId: z.string().startsWith('conn_'),
    connectorName: z.string().min(1),
    connectorIcon: z.string().optional(),
    authMode: z.enum(['OAUTH_2_1', 'STEP_UP_SCOPE', 'API_KEY_REQUIRED']),
    authScope: z.enum(['TENANT_SHARED', 'USER_PERSONAL']).optional(),
    canConfigureInPlace: z.boolean(),
    requestedScopes: z.array(z.string()).max(30),
    status: z.enum(['PENDING', 'AUTHORIZED', 'EXPIRED', 'DENIED']),
    expiresAt: z.string().datetime(),
    summary: z.string().min(1),
    // 402 逾额预校验最前置降级字段（可选，向后兼容历史快照）
    creditInsufficient: z.boolean().optional(),
    requiredPoints: z.number().int().min(0).optional(),
    availablePoints: z.number().int().min(0).optional(),
    resumeRunId: z.string().optional(),
  })
  .strict(),
```

```ts
// [设计示意] packages/shared/src/capability.ts（人话显示名 SSOT）
export const CONNECTOR_OWNER_SCOPE_LABELS: Readonly<Record<ConnectorOwnerScope, string>> = {
  PLATFORM: '官方内置',
  TENANT: '团队共享',
  USER: '仅我可用',
};

export const CONNECTOR_AUTH_SCOPE_LABELS: Readonly<Record<ConnectorAuthScope, string>> = {
  NONE: '无需授权',
  PLATFORM_SHARED: '平台托管授权',
  TENANT_SHARED: '全店共享授权',
  USER_PERSONAL: '个人账号授权',
};

export const CONNECTOR_TRANSPORT_LABELS: Readonly<Record<ConnectorTransportType, string>> = {
  NATIVE: '内置能力',
  MCP_STREAMABLE_HTTP: '标准 MCP',
  MCP_SSE: '标准 MCP',
  HTTP_BRIDGE: 'HTTP 接口桥接',
  DESKTOP_BRIDGE: '桌面端桥接',
};

export const CONNECTOR_STATUS_LABELS: Readonly<Record<ConnectorStatus, string>> = {
  ACTIVE: '已启用',
  DISABLED: '已停用 / 草稿',
  SUSPENDED_BY_PLATFORM: '平台维护中',
};

/** 双端 OAuth 同域回调广播频道与纯消息契约（零 DOM 依赖，避免 apps/* 互引） */
export const OAUTH_BROADCAST_CHANNEL = 'lingshu_oauth_callback';

export interface OAuthCallbackMessage {
  readonly type: 'CONNECTOR_OAUTH_RESULT';
  readonly trustDomain: 'merchant' | 'admin';
  readonly state: string;
  readonly status: 'AUTHORIZED' | 'DENIED';
  readonly resumeRunId?: string | null;
  readonly errorMessage?: string | null;
}
```

**审查要点**：
- `A2UI_DIRECT_API_KEYS` 仅放行 3 个连接器授权动作，未破坏五类动作契约。
- `connector_auth` 新增字段全部 `.optional()`，不破坏 969/971 既有历史会话回放。

---

## 2. `ConnectorAuthCard` 状态机骨架

**目标文件（新增/修改）**：
- 新增：`packages/ui/src/ai/connector-auth-card.tsx`
- 修改：`packages/ui/src/ai/liquid-action-button.tsx`（`LiquidSurfaceFrame` 增补可选 `convergedTone?: 'success' | 'neutral'`）
- 修改：`packages/ui/src/ai/a2ui-business-cards.tsx`（注册 `'connector_auth'` 并优先读取 `dataModel.status`）
- 修改：`packages/ui/src/ai/workbench-primitives.tsx`（`IntentComposerShellProps['capsules'][number]['kind']` 扩展支持 `'connector'`）

```tsx
// [设计示意] packages/ui/src/ai/liquid-action-button.tsx（增量 diff）
export interface LiquidSurfaceFrameProps {
  // ...既有 props 不变
  /** 收敛态图标语义：'success'（默认绿对勾）或 'neutral'（取消等中性灰图标） */
  readonly convergedTone?: 'success' | 'neutral';
}
// converged 分支：
// convergedTone === 'neutral'
//   ? <MinusCircle className="h-4 w-4 shrink-0 text-content-muted" aria-hidden="true" />
//   : <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
```

```tsx
// [设计示意] packages/ui/src/ai/a2ui-business-cards.tsx（注册片段）
registerA2UIBusinessCard('connector_auth', {
  allowedActionKinds: ['DIRECT_API', 'INSPECT_NAV', 'LOCAL_UI', 'AGENT_CONTINUE'],
  render: ({ component, dataModel, readonlyMode }) => {
    const p = component.props;
    // 优先消费实时 SSE updateDataModel(/status) 写入的 dataModel.status，回退初始 props.status
    const liveStatus = typeof dataModel.status === 'string' ? dataModel.status : undefined;
    const status = (liveStatus ?? p.status ?? 'PENDING') as ConnectorAuthCardProps['status'];
    return (
      <ConnectorAuthCard
        authRequestId={String(p.authRequestId ?? '')}
        connectorId={String(p.connectorId ?? '')}
        connectorName={String(p.connectorName ?? '')}
        authMode={p.authMode as ConnectorAuthCardProps['authMode']}
        authScope={p.authScope as ConnectorAuthCardProps['authScope']}
        canConfigureInPlace={Boolean(p.canConfigureInPlace)}
        requestedScopes={Array.isArray(p.requestedScopes) ? (p.requestedScopes as string[]) : []}
        status={status}
        expiresAt={String(p.expiresAt ?? '')}
        summary={String(p.summary ?? '')}
        creditInsufficient={Boolean(p.creditInsufficient)}
        requiredPoints={typeof p.requiredPoints === 'number' ? p.requiredPoints : undefined}
        availablePoints={typeof p.availablePoints === 'number' ? p.availablePoints : undefined}
        readonlyMode={readonlyMode}
      />
    );
  },
});
```

```tsx
// [设计示意] packages/ui/src/ai/connector-auth-card.tsx
// 约束：严禁导入 fetch / apiClient / window.open / window.location / Drawer（U7/U8）

export interface ConnectorAuthCardProps {
  readonly authRequestId: string;
  readonly connectorId: string;
  readonly connectorName: string;
  readonly authMode: 'OAUTH_2_1' | 'STEP_UP_SCOPE' | 'API_KEY_REQUIRED';
  readonly authScope?: 'TENANT_SHARED' | 'USER_PERSONAL';
  readonly canConfigureInPlace: boolean;
  readonly requestedScopes: readonly string[];
  readonly status: 'PENDING' | 'AUTHORIZED' | 'EXPIRED' | 'DENIED';
  readonly expiresAt: string;
  readonly summary: string;
  readonly creditInsufficient?: boolean;
  readonly requiredPoints?: number;
  readonly availablePoints?: number;
  readonly readonlyMode?: boolean;
}

type LocalCardPhase = 'IDLE' | 'AUTHORIZING' | 'AUTHORIZED' | 'DENIED' | 'EXPIRED';

function isInsufficientCreditsError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: number; statusCode?: number; code?: string };
  return e.status === 402 || e.statusCode === 402 || e.code === 'BILLING_INSUFFICIENT_CREDITS';
}

export function resolveEffectiveAuthStatus(
  propsStatus: ConnectorAuthCardProps['status'],
  expiresAt: string,
  localPhase: LocalCardPhase,
  nowMs = Date.now(),
): 'PENDING' | 'AUTHORIZING' | 'AUTHORIZED' | 'DENIED' | 'EXPIRED' {
  // 1. 服务端终态（含 dataModel.status 实时帧）或本地确认终态优先（刷新回放不复活按钮）
  if (propsStatus === 'AUTHORIZED' || localPhase === 'AUTHORIZED') return 'AUTHORIZED';
  if (propsStatus === 'DENIED' || localPhase === 'DENIED') return 'DENIED';
  if (propsStatus === 'EXPIRED' || localPhase === 'EXPIRED') return 'EXPIRED';
  // 2. 24h 过期判定
  const expMs = Date.parse(expiresAt);
  if (Number.isFinite(expMs) && expMs <= nowMs) return 'EXPIRED';
  return localPhase === 'AUTHORIZING' ? 'AUTHORIZING' : 'PENDING';
}

export function ConnectorAuthCard(props: ConnectorAuthCardProps) {
  const [localPhase, setLocalPhase] = useState<LocalCardPhase>('IDLE');
  const [localCreditInsufficient, setLocalCreditInsufficient] = useState(false);
  const [popupBlocked, setPopupBlocked] = useState(false);
  const [secretValue, setSecretValue] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [scopesExpanded, setScopesExpanded] = useState(false);

  const handleActionError = (err: unknown, fallback: string) => {
    if (isInsufficientCreditsError(err)) {
      setLocalCreditInsufficient(true);
      return;
    }
    setErrorMsg(err instanceof Error ? err.message : fallback);
  };

  // 规则 BR-06：402 算力不足最前置拦截（含点击授权返回 402 的兜底切态），严禁进入 OAuth 授权态
  if (props.creditInsufficient || localCreditInsufficient) {
    return (
      <LiquidSurfaceFrame
        state="interactive"
        title={`${props.connectorName} · 算力余额不足`}
        headerExtra={<StatusBadge tone="orange">待充值</StatusBadge>}
        footerActions={
          <LiquidActionButton
            label="前往充值"
            variant="primary"
            action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/billing' } }}
          />
        }
      >
        <p className="text-body text-content-muted">
          当前算力余额不足，暂无法调用「{props.connectorName}」收费能力。
          {typeof props.availablePoints === 'number' && typeof props.requiredPoints === 'number' ? (
            <>
              {' '}可用 <span className="font-mono font-semibold tabular-nums text-content">{props.availablePoints}</span> 积分，
              本次需 <span className="font-mono font-semibold tabular-nums text-content">{props.requiredPoints}</span> 积分。
            </>
          ) : null}
        </p>
      </LiquidSurfaceFrame>
    );
  }

  const effective = resolveEffectiveAuthStatus(props.status, props.expiresAt, localPhase);

  if (effective === 'AUTHORIZED') {
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedSummary={<span>已完成 {props.connectorName} 授权 · 正在继续执行</span>}
      />
    );
  }

  if (effective === 'DENIED') {
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone="neutral"
        convergedSummary={<span>已取消 {props.connectorName} 授权请求</span>}
      />
    );
  }

  if (effective === 'EXPIRED') {
    return (
      <LiquidSurfaceFrame
        state="interactive"
        title={`${props.connectorName} · 授权已过期`}
        headerExtra={<StatusBadge tone="gray">已过期</StatusBadge>}
        footerActions={
          !props.readonlyMode ? (
            <LiquidActionButton
              label="重新发起授权"
              variant="primary"
              action={{
                kind: 'AGENT_CONTINUE',
                actionName: 'connector_reauthorize',
                readableIntent: `重新发起「${props.connectorName}」授权并继续刚才的任务`,
              }}
            />
          ) : null
        }
      >
        <p className="text-body text-content-muted">本次授权请求已过期，重新发起即可继续任务。</p>
      </LiquidSurfaceFrame>
    );
  }

  // AUTHORIZING 态：温和呼吸 + 弹窗被拦截/手动刷新兜底（均走非阻塞 DIRECT_API）
  if (effective === 'AUTHORIZING') {
    return (
      <LiquidSurfaceFrame
        state="streaming"
        title={props.connectorName}
        headerExtra={<StatusBadge tone="blue">等待授权</StatusBadge>}
        footerActions={
          <>
            <LiquidActionButton
              label="已完成，刷新状态"
              variant="secondary"
              action={{
                kind: 'DIRECT_API',
                handlerKey: 'connector.oauth_start',
                payload: {
                  connectorId: props.connectorId,
                  authRequestId: props.authRequestId,
                  mode: 'poll_once',
                },
              }}
              onSuccess={(res) => {
                const status = (res as { status?: string })?.status;
                if (status === 'AUTHORIZED') setLocalPhase('AUTHORIZED');
                else if (status === 'DENIED') setLocalPhase('DENIED');
                else if (status === 'EXPIRED') setLocalPhase('EXPIRED');
              }}
              onError={(err) => handleActionError(err, '刷新授权状态失败')}
            />
            <LiquidActionButton
              label={popupBlocked ? '弹窗被拦截，新窗口打开' : '重新打开授权页'}
              variant="primary"
              action={{
                kind: 'DIRECT_API',
                handlerKey: 'connector.oauth_start',
                payload: {
                  connectorId: props.connectorId,
                  authRequestId: props.authRequestId,
                  extraScopes: props.requestedScopes,
                  mode: 'open',
                },
              }}
              onSuccess={(res) => {
                const r = res as { popupBlocked?: boolean };
                setPopupBlocked(Boolean(r?.popupBlocked));
              }}
              onError={(err) => handleActionError(err, '发起授权失败')}
            />
          </>
        }
      >
        <p role="status" aria-live="polite" className="text-body text-content-muted">
          正在等待完成 {props.connectorName} 授权…
        </p>
        {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}
      </LiquidSurfaceFrame>
    );
  }

  // PENDING 态关键交互（省略外围排版样板）：
  // - OAuth / Step-Up 主按钮：dispatch(DIRECT_API: connector.oauth_start, mode='open')
  //   宿主拿到 authorizeUrl + 打开弹窗 + 启动后台监听后立即 resolve { status: 'PENDING', popupBlocked }
  //   → onSuccess 立即 setPopupBlocked(Boolean(r?.popupBlocked)) + setLocalPhase('AUTHORIZING')，零阻塞
  //   → 后续由宿主后台监听/SSE updateDataModel(/status) 自动驱动 props.status 收敛
  // - API Key 有权限：渲染 PasswordInput(autoComplete="off")，提交 connector.complete_key
  //   → onSuccess 立即 setSecretValue('') + setLocalPhase('AUTHORIZED')；onError 走 handleActionError
  // - API Key 无权限：渲染 COPY-08 + LOCAL_UI(op='copy') 提醒文案
  return null as never;
}
```

**审查要点**：
- `resolveEffectiveAuthStatus` 为纯函数，便于单测全覆盖 7 种状态与 24h 过期边界；`a2ui-business-cards.tsx` 优先读取 `dataModel.status`，确保后端 SSE 实时更新生效。
- `connector.oauth_start(mode='open')` 立即返回 `PENDING`，彻底消除与 `LiquidActionButton` `busy` 态的交互死锁。
- `DENIED` 态使用 `convergedTone="neutral"` 避免误显绿色成功对勾；密钥输入 `secretValue` 在 `onSuccess` 中立即清空，严禁持久化。

---

## 3. OAuth 弹窗协调器与同域回调页防重

**目标文件（新增，双端独立严禁互引）**：
- `apps/web-merchant/src/pages/agents/oauth-popup.ts`（含 `authRequestId` 2s 轮询）
- `apps/web-merchant/src/pages/agents/ConnectorOAuthCallbackPage.tsx`（含 `useMerchantSession` 守卫）
- `apps/web-admin/src/pages/connectors/admin-oauth-popup.ts`（轻量弹窗 + 双通道监听，无 2s 轮询）
- `apps/web-admin/src/pages/connectors/AdminOAuthCallbackPage.tsx`（含 `useAdminSession` 守卫）

```ts
// [设计示意] apps/web-merchant/src/pages/agents/oauth-popup.ts
import { OAUTH_BROADCAST_CHANNEL, type OAuthCallbackMessage } from '@lingshu/shared';

export interface OAuthTerminalResult {
  readonly status: 'AUTHORIZED' | 'DENIED' | 'EXPIRED' | 'PENDING';
  readonly resumeRunId?: string | null;
}

export interface StartOAuthPopupOptions {
  readonly authorize: () => Promise<{ readonly authorizeUrl: string; readonly state: string }>;
  readonly pollStatus?: () => Promise<OAuthTerminalResult | null>;
  readonly pollIntervalMs?: number;
  readonly timeoutMs?: number;
}

export interface OAuthPopupSession {
  readonly state: string;
  readonly popupBlocked: boolean;
  /** 后台等待终态的 Promise（工作台可异步挂接 .then 续跑，/agents 页可直接 await） */
  readonly completion: Promise<OAuthTerminalResult>;
  /** 取消监听并清理定时器（页面卸载或用户点击暂不授权时调用） */
  readonly cancel: () => void;
}

export async function startOAuthPopupSession(opts: StartOAuthPopupOptions): Promise<OAuthPopupSession> {
  // 1. 同步帧先占空白弹窗，规避异步 await 丢失用户手势导致浏览器拦截（R-02）
  const popup = window.open('about:blank', 'lingshu_oauth_popup', 'width=560,height=680,resizable=yes,scrollbars=yes');
  let authorizeUrl: string;
  let state: string;
  try {
    const res = await opts.authorize();
    authorizeUrl = res.authorizeUrl;
    state = res.state;
  } catch (err) {
    popup?.close();
    throw err;
  }

  const popupBlocked = !popup || popup.closed;
  if (!popupBlocked) {
    popup.location.href = authorizeUrl;
    popup.focus();
  }

  let settled = false;
  const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(OAUTH_BROADCAST_CHANNEL) : null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveCompletion!: (result: OAuthTerminalResult) => void;

  const cleanup = () => {
    if (pollTimer) clearInterval(pollTimer);
    if (timeoutTimer) clearTimeout(timeoutTimer);
    window.removeEventListener('message', onWindowMessage);
    channel?.close();
  };

  const finish = (result: OAuthTerminalResult) => {
    if (settled) return;
    settled = true;
    cleanup();
    resolveCompletion(result);
  };

  const handleSignal = (msg: OAuthCallbackMessage) => {
    if (msg.type !== 'CONNECTOR_OAUTH_RESULT') return;
    if (msg.trustDomain !== 'merchant' || msg.state !== state) return;
    finish({ status: msg.status, resumeRunId: msg.resumeRunId ?? null });
  };

  const onWindowMessage = (evt: MessageEvent) => {
    // 严守同源校验，防止跨站伪造回调消息
    if (evt.origin !== window.location.origin) return;
    if (evt.data && typeof evt.data === 'object') {
      handleSignal(evt.data as OAuthCallbackMessage);
    }
  };

  const completion = new Promise<OAuthTerminalResult>((resolve) => {
    resolveCompletion = resolve;
  });

  window.addEventListener('message', onWindowMessage);
  if (channel) {
    channel.onmessage = (evt) => {
      if (evt.data && typeof evt.data === 'object') {
        handleSignal(evt.data as OAuthCallbackMessage);
      }
    };
  }

  if (opts.pollStatus) {
    pollTimer = setInterval(() => {
      void opts
        .pollStatus?.()
        .then((res) => {
          if (res && res.status !== 'PENDING') {
            finish({ status: res.status, resumeRunId: res.resumeRunId ?? null });
          }
        })
        .catch(() => {});
    }, opts.pollIntervalMs ?? 2000);
  }

  timeoutTimer = setTimeout(() => {
    finish({ status: 'PENDING' });
  }, opts.timeoutMs ?? 10 * 60 * 1000);

  // 立即返回，不阻塞调用方 UI 状态切换
  return {
    state,
    popupBlocked,
    completion,
    cancel: () => finish({ status: 'PENDING' }),
  };
}
```

```ts
// [设计示意] useWorkbenchController 中 connector.oauth_start 非阻塞托管片段
// mode === 'open'：
//   1. 先清理同 authRequestId 旧 watcher（activeOAuthWatchersRef.current.get(authRequestId)?.()）
//   2. const session = await startOAuthPopupSession({ authorize, pollStatus })
//   3. activeOAuthWatchersRef.current.set(authRequestId, session.cancel)
//   4. void session.completion.then((terminal) => {
//        activeOAuthWatchersRef.current.delete(authRequestId);
//        if (terminal.status === 'AUTHORIZED' && terminal.resumeRunId) {
//          void subscribeRun(activeSessionId, terminal.resumeRunId);
//        } else if (terminal.status !== 'PENDING') {
//          void refreshSessionDetail(activeSessionId);
//        }
//      });
//   5. return { status: 'PENDING', popupBlocked: session.popupBlocked, state: session.state };
```

```ts
// [设计示意] 回调页登录态守卫 + 单次换票幂等锁（防 React 19 StrictMode 双挂载二次消费 state，R-01）
const inflightCallbackMap = new Map<string, Promise<{ readonly status: 'AUTHORIZED' | 'DENIED'; readonly resumeRunId?: string }>>();

export function exchangeOAuthCodeOnce(
  state: string,
  executor: () => Promise<{ readonly status: 'AUTHORIZED' | 'DENIED'; readonly resumeRunId?: string }>,
) {
  const existing = inflightCallbackMap.get(state);
  if (existing) return existing;
  const p = executor();
  inflightCallbackMap.set(state, p);
  return p;
}

// ConnectorOAuthCallbackPage 内守卫逻辑（位于 MerchantAppShell 外）：
// const { status: sessionStatus } = useMerchantSession();
// if (sessionStatus === 'unauthenticated') {
//   navigate(`/login?redirect=${encodeURIComponent(`${location.pathname}${location.search}`)}`, { replace: true });
//   return;
// }
// if (sessionStatus !== 'authenticated') return; // 等待登录态 hydrate 后再发换票请求
```

---

## 4. 后端极简补丁（授权取消、`surfaceId` 统一与回调默认地址）

**目标文件（修改）**：
- `packages/capability-hub/src/services/oauth21.service.ts`
- `packages/capability-hub/src/services/runtime-bridge.service.ts`
- `apps/api/src/modules/capability/merchant-capability.routes.ts`
- `apps/api/src/modules/capability/capability.module.ts`
- `apps/job-worker/src/handlers/capability-auth-expire.handler.ts`（及 `capability-auth-expire.pg-redis.test.ts`）

```ts
// [设计示意] 统一 connector_auth 画布 ID 为确定性合法 SurfaceId（满足 SurfaceIdSchema sfc_ 前缀校验）
// 1. packages/capability-hub/src/services/runtime-bridge.service.ts (buildConnectorAuthCard):
//    surfaceId: `sfc_${input.authRequestId}` as SurfaceId,
// 2. apps/api/src/modules/capability/capability.module.ts (publishAuthCardStatus):
//    surfaceId: `sfc_${info.authRequestId}`,
// 3. apps/job-worker/src/handlers/capability-auth-expire.handler.ts:
//    surfaceId: `sfc_${row.id}`,
```

```ts
// [设计示意] packages/capability-hub/src/services/oauth21.service.ts 新增方法
async cancelAuthRequest(
  ctx: TenantContext,
  authRequestId: ConnectorAuthRequestId,
): Promise<{ readonly status: AuthSuspendStatus }> {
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
    return { status: existing.status };
  }
  const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    capabilityAuthRequestRepository.markTerminalIfPending(
      tx,
      ctx.tenantId,
      authRequestId,
      'DENIED',
      'USER_CANCELLED',
    ),
  );
  if (updated && deps.publishAuthCardStatus) {
    await deps
      .publishAuthCardStatus({
        tenantId: ctx.tenantId,
        sessionId: updated.sessionId as SessionId,
        runId: updated.runId as AgentRunId,
        authRequestId,
        status: 'DENIED',
      })
      .catch(() => undefined);
  }
  return { status: updated ? 'DENIED' : existing.status };
}
```

```ts
// [设计示意] apps/api/src/modules/capability/merchant-capability.routes.ts 新增路由
app.post(
  '/connectors/auth-requests/:authRequestId/cancel',
  { preHandler: [chatWriteAuth] },
  async (req, reply) => {
    const { authRequestId } = parseOrThrow(
      z.object({ authRequestId: ConnectorAuthRequestIdSchema }),
      req.params,
    );
    const data = await deps.capability.oauth21Service.cancelAuthRequest(req.tenantContext!, authRequestId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  },
);
```

```ts
// [设计示意] apps/api/src/modules/capability/capability.module.ts 默认值对齐前端同域回调页
const merchantCallbackUrl =
  env.CAPABILITY_OAUTH_MERCHANT_CALLBACK_URL?.trim() ||
  'http://localhost:5173/connectors/oauth/callback';
const adminCallbackUrl =
  env.CAPABILITY_OAUTH_ADMIN_CALLBACK_URL?.trim() ||
  'http://localhost:5174/connectors/oauth/callback';
```

**审查要点**：
- `cancelAuthRequest` 强校验 `tenantId` + `userId` 归属，对已终态请求幂等返回，不抛无意义异常。
- 未新增任何数据库字段或迁移脚本。
