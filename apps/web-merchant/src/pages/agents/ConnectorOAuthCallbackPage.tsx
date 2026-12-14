import { OAUTH_BROADCAST_CHANNEL, type OAuthCallbackMessage } from '@lingshu/shared';
import { Button, ConnectorAuthBridge } from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { merchantCapabilityApi } from '../../api/capability-api';
import { useMerchantSession } from '../../session/merchant-session';
import { exchangeOAuthCodeOnce } from './oauth-popup';

type CallbackPhase = 'loading' | 'success' | 'denied' | 'error';

function notifyParentWindow(msg: OAuthCallbackMessage): boolean {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(OAUTH_BROADCAST_CHANNEL);
      ch.postMessage(msg);
      ch.close();
    }
  } catch {
    // 忽略不支持 BroadcastChannel 的环境
  }
  let hasOpener = false;
  try {
    if (window.opener && !window.opener.closed) {
      hasOpener = true;
      window.opener.postMessage(msg, window.location.origin);
    }
  } catch {
    // 忽略跨窗句柄异常
  }
  return hasOpener;
}

/** 商家端同域 OAuth 2.1 回调页（位于 MerchantAppShell 之外，自带登录态守卫与 StrictMode 单次换票） */
export function ConnectorOAuthCallbackPage() {
  const { status: sessionStatus } = useMerchantSession();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const [phase, setPhase] = useState<CallbackPhase>('loading');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [hasOpener, setHasOpener] = useState(false);

  const state = searchParams.get('state')?.trim() ?? '';
  const code = searchParams.get('code')?.trim() || undefined;
  const oauthError = searchParams.get('error')?.trim() || undefined;

  useEffect(() => {
    if (sessionStatus === 'unauthenticated') {
      const redirect = encodeURIComponent(`${location.pathname}${location.search}`);
      void navigate(`/login?redirect=${redirect}`, { replace: true });
      return;
    }
    if (sessionStatus !== 'authenticated') return;

    if (!state) {
      setPhase('error');
      setErrorMsg('回调参数缺少 state，请关闭页面后重新发起授权。');
      return;
    }

    let cancelled = false;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;

    void exchangeOAuthCodeOnce(state, () =>
      merchantCapabilityApi.exchangeOAuthCallback({ state, code, error: oauthError }),
    )
      .then((res) => {
        if (cancelled) return;
        const openerDetected = notifyParentWindow({
          type: 'CONNECTOR_OAUTH_RESULT',
          trustDomain: 'merchant',
          state,
          status: res.status,
          turnId: res.turnId ?? null,
        });
        setHasOpener(openerDetected);
        setPhase(res.status === 'AUTHORIZED' ? 'success' : 'denied');
        if (openerDetected) {
          closeTimer = setTimeout(() => {
            window.close();
          }, 1500);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : '授权回调处理失败，请重试';
        setErrorMsg(msg);
        setPhase('error');
      });

    return () => {
      cancelled = true;
      if (closeTimer) clearTimeout(closeTimer);
    };
  }, [sessionStatus, state, code, oauthError, location.pathname, location.search, navigate]);

  const title =
    phase === 'loading' ? '正在完成授权验证…'
    : phase === 'success' ? '授权已完成'
    : phase === 'denied' ? '已取消本次授权'
    : '授权验证未通过';
  const description =
    phase === 'loading' ? '正在同步授权状态'
    : phase === 'success'
      ? hasOpener
        ? '已通知原页面自动继续执行，本窗口将在 1.5 秒后自动关闭。'
        : '授权凭证已保存，你可以返回工作台继续任务。'
      : phase === 'denied'
        ? '你已拒绝或取消外部系统授权，不会保存任何凭证。'
        : errorMsg || '授权回调处理失败，请重试';

  return (
    <ConnectorAuthBridge title={title} description={description}>
      {phase === 'success' || phase === 'denied' ? (
        hasOpener ? (
          <Button type="button" variant="secondary" onClick={() => window.close()}>
            {phase === 'success' ? '立即关闭窗口' : '关闭窗口'}
          </Button>
        ) : (
          <Button type="button" variant="primary" onClick={() => void navigate('/workbench', { replace: true })}>
            返回工作台
          </Button>
        )
      ) : phase === 'error' ? (
        <>
          <Button type="button" variant="secondary" onClick={() => window.close()}>
            关闭窗口
          </Button>
          <Button type="button" variant="primary" onClick={() => void navigate('/agents?tab=connectors', { replace: true })}>
            返回连接器
          </Button>
        </>
      ) : null}
    </ConnectorAuthBridge>
  );
}
