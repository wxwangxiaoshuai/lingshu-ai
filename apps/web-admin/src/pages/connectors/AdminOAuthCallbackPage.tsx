import { OAUTH_BROADCAST_CHANNEL, type OAuthCallbackMessage } from '@lingshu/shared';
import { Button, Card, Heading, InlineCallout, Surface, Text } from '@lingshu/ui';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { adminCapabilityApi } from '../../api/capability-api';
import { useAdminSession } from '../../session/admin-session';
import { exchangeAdminOAuthCodeOnce } from './admin-oauth-popup';

type CallbackPhase = 'loading' | 'success' | 'denied' | 'error';

function notifyAdminParent(msg: OAuthCallbackMessage): boolean {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(OAUTH_BROADCAST_CHANNEL);
      ch.postMessage(msg);
      ch.close();
    }
  } catch {
    // 忽略
  }
  let hasOpener = false;
  try {
    if (window.opener && !window.opener.closed) {
      hasOpener = true;
      window.opener.postMessage(msg, window.location.origin);
    }
  } catch {
    // 忽略
  }
  return hasOpener;
}

/** 管理端同域 OAuth 2.1 回调页（位于 AdminAppShell 之外，带登录态守卫与单次换票防重） */
export function AdminOAuthCallbackPage() {
  const { status: sessionStatus } = useAdminSession();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const [phase, setPhase] = useState<CallbackPhase>('loading');
  const [errorMsg, setErrorMsg] = useState('');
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

    void exchangeAdminOAuthCodeOnce(state, () =>
      adminCapabilityApi.exchangeOAuthCallback({ state, code, error: oauthError }),
    )
      .then((res) => {
        if (cancelled) return;
        const openerDetected = notifyAdminParent({
          type: 'CONNECTOR_OAUTH_RESULT',
          trustDomain: 'admin',
          state,
          status: res.status,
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
        setErrorMsg(err instanceof Error ? err.message : '官方连接器授权回调失败');
        setPhase('error');
      });

    return () => {
      cancelled = true;
      if (closeTimer) clearTimeout(closeTimer);
    };
  }, [sessionStatus, state, code, oauthError, location.pathname, location.search, navigate]);

  return (
    <Surface tone="plain" border="hairline" className="flex min-h-screen items-center justify-center p-6">
      <Card className="w-full max-w-md space-y-4">
        {phase === 'loading' ? (
          <div role="status" aria-live="polite" className="flex flex-col items-center gap-3 py-6 text-center">
            <Loader2 className="h-6 w-6 motion-safe:animate-spin" aria-hidden="true" />
            <Heading level={2} size="section">正在完成官方连接器授权…</Heading>
            <Text as="p" size="body" tone="muted">请稍候，系统正在验证平台托管凭证。</Text>
          </div>
        ) : phase === 'success' ? (
          <div role="status" aria-live="polite" className="flex flex-col items-center gap-3 py-4 text-center">
            <CheckCircle2 className="h-8 w-8" aria-hidden="true" />
            <Heading level={2} size="section">官方连接器授权完成</Heading>
            <Text as="p" size="body" tone="muted">
              {hasOpener ? '本窗口将在 1.5 秒后自动关闭。' : '授权凭证已保存，可返回运营台。'}
            </Text>
            <div className="flex items-center justify-center gap-2 pt-2">
              {hasOpener ? (
                <Button type="button" variant="secondary" onClick={() => window.close()}>
                  立即关闭窗口
                </Button>
              ) : (
                <Button type="button" variant="primary" onClick={() => void navigate('/connectors', { replace: true })}>
                  返回插件与连接器
                </Button>
              )}
            </div>
          </div>
        ) : phase === 'denied' ? (
          <div className="flex flex-col items-center gap-3 py-4 text-center">
            <XCircle className="h-8 w-8" aria-hidden="true" />
            <Heading level={2} size="section">已取消授权</Heading>
            <Button type="button" variant="secondary" onClick={() => void navigate('/connectors', { replace: true })}>
              返回插件与连接器
            </Button>
          </div>
        ) : (
          <div className="space-y-4 py-2">
            <Heading level={2} size="section">授权验证失败</Heading>
            <InlineCallout tone="error">{errorMsg}</InlineCallout>
            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => window.close()}>
                关闭窗口
              </Button>
              <Button type="button" variant="primary" onClick={() => void navigate('/connectors', { replace: true })}>
                返回插件与连接器
              </Button>
            </div>
          </div>
        )}
      </Card>
    </Surface>
  );
}
