import { KeyRound, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { PasswordInput } from '../form-field.js';
import { StatusBadge } from '../tag.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

export interface ConnectorAuthCardProps {
  readonly authRequestId: string;
  readonly connectorId: string;
  readonly connectorName: string;
  readonly authMode: 'OAUTH_2_1' | 'STEP_UP_SCOPE' | 'API_KEY_REQUIRED';
  readonly authScope?: 'PLATFORM_SHARED' | 'TENANT_SHARED' | 'USER_PERSONAL';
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

/** 合并服务端状态、24h 过期时间与本地交互态，判定卡片有效渲染态（刷新回放绝不复活终态按钮） */
export function resolveEffectiveAuthStatus(
  propsStatus: ConnectorAuthCardProps['status'],
  expiresAt: string,
  localPhase: LocalCardPhase,
  nowMs = Date.now(),
): 'PENDING' | 'AUTHORIZING' | 'AUTHORIZED' | 'DENIED' | 'EXPIRED' {
  if (propsStatus === 'AUTHORIZED' || localPhase === 'AUTHORIZED') return 'AUTHORIZED';
  if (propsStatus === 'DENIED' || localPhase === 'DENIED') return 'DENIED';
  if (propsStatus === 'EXPIRED' || localPhase === 'EXPIRED') return 'EXPIRED';
  const expMs = Date.parse(expiresAt);
  if (Number.isFinite(expMs) && expMs <= nowMs) return 'EXPIRED';
  return localPhase === 'AUTHORIZING' ? 'AUTHORIZING' : 'PENDING';
}

function resolveAuthBadgeLabel(
  authMode: ConnectorAuthCardProps['authMode'],
  authScope?: ConnectorAuthCardProps['authScope'],
): string {
  if (authScope === 'PLATFORM_SHARED') return '平台托管授权';
  if (authMode === 'STEP_UP_SCOPE') return '增量权限申请';
  if (authMode === 'API_KEY_REQUIRED') return '缺少接口密钥';
  return authScope === 'TENANT_SHARED' ? '全店共享授权' : '个人账号授权';
}

function describeOAuthScope(scope: string): string {
  if (/[\u3400-\u9fff]/u.test(scope)) return scope;
  // 常见权限用业务对象与动作表达，其余权限由服务方的授权页面解释。
  const [resource = '', action, ...rest] = scope.split('.');
  const resources = new Map([
    ['orders', '订单'], ['items', '商品'], ['shipments', '发货信息'], ['customers', '客户信息'],
  ]);
  const label = rest.length === 0 ? resources.get(resource) : undefined;
  if (label && action === 'read') return `读取${label}`;
  if (label && action === 'write') return `修改${label}`;
  return `访问外部服务权限（${scope}，详见授权页）`;
}

/** 对话流原位连接器授权卡（7 态封闭组件，严格遵守五类动作与 U7/U8 零网络副作用门禁） */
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

  if (effective === 'AUTHORIZING') {
    return (
      <LiquidSurfaceFrame
        state="streaming"
        title={props.connectorName}
        headerExtra={<StatusBadge tone="blue">等待授权</StatusBadge>}
        footerActions={
          !props.readonlyMode ? (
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
                  setErrorMsg(null);
                  const status = (res as { status?: string })?.status;
                  if (status === 'AUTHORIZED') setLocalPhase('AUTHORIZED');
                  else if (status === 'DENIED') setLocalPhase('DENIED');
                  else if (status === 'EXPIRED') setLocalPhase('EXPIRED');
                }}
                onError={(err) => handleActionError(err, '刷新授权状态失败')}
              />
              <LiquidActionButton
                label="重新打开授权页"
                variant="primary"
                action={{
                  kind: 'DIRECT_API',
                  handlerKey: 'connector.oauth_start',
                  payload: {
                    connectorId: props.connectorId,
                    authRequestId: props.authRequestId,
                    extraScopes: [...props.requestedScopes],
                    mode: 'open',
                  },
                }}
                onSuccess={(res) => {
                  setErrorMsg(null);
                  setPopupBlocked((res as { popupBlocked?: boolean } | null)?.popupBlocked === true);
                }}
                onError={(err) => handleActionError(err, '重新发起授权失败')}
              />
            </>
          ) : null
        }
      >
        <p role="status" aria-live="polite" className="text-body text-content-muted">
          正在等待完成 {props.connectorName} 授权…
        </p>
        {popupBlocked ? (
          <InlineCallout tone="warn">浏览器拦截了授权弹窗，请使用输入框上方的链接继续授权。</InlineCallout>
        ) : null}
        {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}
      </LiquidSurfaceFrame>
    );
  }

  const isApiKey = props.authMode === 'API_KEY_REQUIRED';
  const isPlatformShared = props.authScope === 'PLATFORM_SHARED';
  // OAuth 场景：PLATFORM_SHARED 永不允许商家端授权；TENANT_SHARED 必须具备 canConfigureInPlace（老板/店长）；USER_PERSONAL 或历史缺省快照允许本人授权
  const canAuthorizeOAuth =
    !isPlatformShared &&
    (props.authScope === 'TENANT_SHARED' ? props.canConfigureInPlace : true);
  const canActInPlace = isApiKey ? (!isPlatformShared && props.canConfigureInPlace) : canAuthorizeOAuth;
  const visibleScopes = scopesExpanded ? props.requestedScopes : props.requestedScopes.slice(0, 3);
  const hiddenScopeCount = Math.max(0, props.requestedScopes.length - 3);
  const reminderCopy = isApiKey
    ? `你好，团队共享连接器「${props.connectorName}」尚未配置接口密钥，请前往灵枢 AI「数字员工 → 连接器」完成配置，以便团队继续使用相关能力。`
    : `你好，团队共享连接器「${props.connectorName}」尚未完成授权，请前往灵枢 AI「数字员工 → 连接器」完成授权，以便团队继续使用相关能力。`;

  const cancelActionBtn = (
    <LiquidActionButton
      label="暂不授权"
      variant="secondary"
      action={{
        kind: 'DIRECT_API',
        handlerKey: 'connector.auth_cancel',
        payload: { authRequestId: props.authRequestId },
      }}
      onSuccess={() => {
        setErrorMsg(null);
        setLocalPhase('DENIED');
      }}
      onError={(err) => handleActionError(err, '取消授权请求失败')}
    />
  );

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={props.connectorName}
      headerExtra={
        <StatusBadge tone={isApiKey ? 'orange' : 'blue'}>
          {resolveAuthBadgeLabel(props.authMode, props.authScope)}
        </StatusBadge>
      }
      footerActions={
        props.readonlyMode ? null : isPlatformShared ? (
          cancelActionBtn
        ) : !canActInPlace ? (
          <>
            {cancelActionBtn}
            <LiquidActionButton
              label="复制提醒"
              variant="secondary"
              action={{ kind: 'LOCAL_UI', op: 'copy', payload: reminderCopy }}
            />
          </>
        ) : isApiKey ? (
          <>
            {cancelActionBtn}
            <LiquidActionButton
              label="保存并继续"
              variant="primary"
              disabled={!secretValue.trim()}
              action={{
                kind: 'DIRECT_API',
                handlerKey: 'connector.complete_key',
                payload: {
                  connectorId: props.connectorId,
                  authRequestId: props.authRequestId,
                  authType: 'API_KEY',
                  secret: { apiKey: secretValue.trim() },
                },
              }}
              onSuccess={() => {
                setErrorMsg(null);
                setSecretValue('');
                setLocalPhase('AUTHORIZED');
              }}
              onError={(err) => handleActionError(err, '保存接口密钥失败')}
            />
          </>
        ) : (
          <>
            {cancelActionBtn}
            <LiquidActionButton
              label="一键授权"
              variant="primary"
              action={{
                kind: 'DIRECT_API',
                handlerKey: 'connector.oauth_start',
                payload: {
                  connectorId: props.connectorId,
                  authRequestId: props.authRequestId,
                  extraScopes: [...props.requestedScopes],
                  mode: 'open',
                },
              }}
              onSuccess={(res) => {
                setErrorMsg(null);
                setPopupBlocked((res as { popupBlocked?: boolean } | null)?.popupBlocked === true);
                setLocalPhase('AUTHORIZING');
              }}
              onError={(err) => handleActionError(err, '发起授权失败')}
            />
          </>
        )
      }
    >
      {isPlatformShared ? (
        <p className="text-body text-content-muted">
          连接器「{props.connectorName}」由平台统一托管凭证，当前尚未完成平台侧配置，请联系平台运维开通后再试。
        </p>
      ) : !canActInPlace ? (
        <p className="text-body text-content-muted">
          {isApiKey
            ? `团队共享连接器「${props.connectorName}」尚未配置接口密钥，请联系老板或店长完成配置。`
            : `团队共享连接器「${props.connectorName}」需要由老板或店长统一完成授权，请联系管理员前往「数字员工 → 连接器」授权。`}
        </p>
      ) : (
        <div className="flex items-start gap-2 text-body text-content-muted">
          {isApiKey ? (
            <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          ) : (
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
          )}
          <p>{props.summary}</p>
        </div>
      )}

      {!isApiKey && canActInPlace && props.requestedScopes.length > 0 ? (
        <div className="space-y-1.5 rounded-md bg-surface-subtle px-3 py-2.5">
          <div className="text-micro font-medium text-content-muted">本次将申请以下访问权限：</div>
          <ul className="list-disc space-y-1 pl-4 text-label text-content">
            {visibleScopes.map((scope) => (
              <li key={scope}>{describeOAuthScope(scope)}</li>
            ))}
          </ul>
          {hiddenScopeCount > 0 ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              aria-expanded={scopesExpanded}
              onClick={() => setScopesExpanded((prev) => !prev)}
            >
              {scopesExpanded ? '收起权限清单' : `展开其余 ${hiddenScopeCount} 项权限`}
            </Button>
          ) : null}
        </div>
      ) : null}

      {isApiKey && props.canConfigureInPlace && !props.readonlyMode ? (
        <div className="space-y-1.5">
          <label
            htmlFor={`connector-key-${props.authRequestId}`}
            className="block text-label font-medium text-content"
          >
            接口密钥（提交后仅加密存储，不在本地留存明文）
          </label>
          <PasswordInput
            id={`connector-key-${props.authRequestId}`}
            value={secretValue}
            onChange={(e) => setSecretValue(e.target.value)}
            placeholder="请输入接口密钥（API Key）"
            autoComplete="off"
          />
        </div>
      ) : null}

      {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}
    </LiquidSurfaceFrame>
  );
}
