import type { SurfaceId } from '@lingshu/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { A2UISurfaceRenderer } from './a2ui-renderer.js';
import { ConnectorAuthCard, resolveEffectiveAuthStatus, type ConnectorAuthCardProps } from './connector-auth-card.js';
import { LiquidActionProvider, type LiquidActionHostAdapter } from './liquid-action-button.js';
import './a2ui-business-cards.js';

const FUTURE = '2099-12-31T00:00:00.000Z';
const PAST = '2020-01-01T00:00:00.000Z';

function renderCard(props: Partial<ConnectorAuthCardProps>, adapter: LiquidActionHostAdapter = {}) {
  const fullProps: ConnectorAuthCardProps = {
    authRequestId: 'cauth_test_1',
    connectorId: 'conn_test_1',
    connectorName: '协作文档',
    authMode: 'OAUTH_2_1',
    authScope: 'USER_PERSONAL',
    canConfigureInPlace: false,
    requestedScopes: ['读取日程', '读取文档', '读取联系人', '发送通知'],
    status: 'PENDING',
    expiresAt: FUTURE,
    summary: '需要完成个人账号授权后继续执行任务。',
    ...props,
  };
  return render(
    <LiquidActionProvider adapter={adapter} surfaceId="sfc_cauth_test_1" catalogId="lingshu.business">
      <ConnectorAuthCard {...fullProps} />
    </LiquidActionProvider>,
  );
}

describe('ConnectorAuthCard (T2)', () => {
  afterEach(() => {
    cleanup();
  });
  it('resolveEffectiveAuthStatus prioritizes terminal states and 24h expiry', () => {
    const now = Date.parse('2026-12-11T12:00:00.000Z');
    expect(resolveEffectiveAuthStatus('DENIED', FUTURE, 'AUTHORIZED', now)).toBe('DENIED');
    expect(resolveEffectiveAuthStatus('EXPIRED', FUTURE, 'AUTHORIZED', now)).toBe('EXPIRED');
    expect(resolveEffectiveAuthStatus('AUTHORIZED', PAST, 'IDLE', now)).toBe('AUTHORIZED');
    expect(resolveEffectiveAuthStatus('DENIED', FUTURE, 'AUTHORIZING', now)).toBe('DENIED');
    expect(resolveEffectiveAuthStatus('EXPIRED', FUTURE, 'IDLE', now)).toBe('EXPIRED');
    expect(resolveEffectiveAuthStatus('PENDING', PAST, 'IDLE', now)).toBe('EXPIRED');
    expect(resolveEffectiveAuthStatus('PENDING', FUTURE, 'AUTHORIZING', now)).toBe('AUTHORIZING');
    expect(resolveEffectiveAuthStatus('PENDING', FUTURE, 'IDLE', now)).toBe('PENDING');
  });

  it('用中文解释常见读取权限，同时保留授权协议原值', async () => {
    const oauthStart = vi.fn().mockResolvedValue({ status: 'PENDING' });
    const { unmount } = renderCard({ requestedScopes: ['orders.read'] }, {
      directApiHandlers: { 'connector.oauth_start': oauthStart },
    });
    expect(screen.getByText('读取订单')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '一键授权' }));
    await waitFor(() => expect(oauthStart).toHaveBeenCalledWith(
      expect.objectContaining({ extraScopes: ['orders.read'] }),
    ));
    unmount();
  });

  it('transitions OAuth PENDING -> AUTHORIZING immediately and surfaces popupBlocked fallback', async () => {
    const oauthStart = vi.fn().mockResolvedValueOnce({ status: 'PENDING', popupBlocked: true });
    renderCard({}, { directApiHandlers: { 'connector.oauth_start': oauthStart } });

    expect(screen.getByText('个人账号授权')).toBeTruthy();
    expect(screen.getByText('展开其余 1 项权限')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '展开其余 1 项权限' }));
    expect(screen.getByText('发送通知')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '一键授权' }));

    await waitFor(() => {
      expect(screen.getByText('正在等待完成 协作文档 授权…')).toBeTruthy();
      expect(screen.getByText(/输入框上方的链接/)).toBeTruthy();
      expect(oauthStart).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: '已完成，刷新状态' })).toBeTruthy();
    });
    expect(oauthStart).toHaveBeenCalledWith(
      expect.objectContaining({ connectorId: 'conn_test_1', authRequestId: 'cauth_test_1', mode: 'open' }),
    );
  });

  it('supports in-place API Key completion and clears local secret state after success', async () => {
    const completeKey = vi.fn().mockResolvedValueOnce({ status: 'AUTHORIZED' });
    renderCard(
      { authMode: 'API_KEY_REQUIRED', authScope: 'TENANT_SHARED', canConfigureInPlace: true, requestedScopes: [] },
      { directApiHandlers: { 'connector.complete_key': completeKey } },
    );

    const input = screen.getByPlaceholderText('请粘贴系统连接密钥，若不清楚可点下方转给同事配置');
    expect(input.getAttribute('autocomplete')).toBe('off');
    fireEvent.change(input, { target: { value: 'sk-live-secret-999' } });
    fireEvent.click(screen.getByRole('button', { name: '保存并继续' }));

    await waitFor(() => {
      expect(screen.getByText('已完成 协作文档 授权 · 正在继续执行')).toBeTruthy();
    });
    expect(completeKey).toHaveBeenCalledWith(
      expect.objectContaining({
        connectorId: 'conn_test_1',
        authRequestId: 'cauth_test_1',
        secret: { apiKey: 'sk-live-secret-999' },
      }),
    );
  });

  it('renders copy reminder for operator without API Key write permission', async () => {
    renderCard({
      authMode: 'API_KEY_REQUIRED',
      authScope: 'TENANT_SHARED',
      canConfigureInPlace: false,
      requestedScopes: [],
    });

    expect(
      screen.getByText('团队共享连接器「协作文档」尚未配置接口密钥，请联系老板或店长完成配置。'),
    ).toBeTruthy();
    expect(screen.queryByPlaceholderText('请粘贴系统连接密钥，若不清楚可点下方转给同事配置')).toBeNull();
    expect(screen.getByRole('button', { name: '复制提醒' })).toBeTruthy();
  });

  it('hides OAuth authorize button for operator on TENANT_SHARED and for everyone on PLATFORM_SHARED', () => {
    const { unmount } = renderCard({
      authMode: 'OAUTH_2_1',
      authScope: 'TENANT_SHARED',
      canConfigureInPlace: false,
    });
    expect(screen.queryByRole('button', { name: '一键授权' })).toBeNull();
    expect(screen.getByRole('button', { name: '复制提醒' })).toBeTruthy();
    expect(screen.getByText(/需要由老板或店长统一完成授权/)).toBeTruthy();
    unmount();

    renderCard({
      authMode: 'OAUTH_2_1',
      authScope: 'PLATFORM_SHARED',
      canConfigureInPlace: false,
    });
    expect(screen.queryByRole('button', { name: '一键授权' })).toBeNull();
    expect(screen.queryByRole('button', { name: '复制提醒' })).toBeNull();
    expect(screen.getByText(/由平台统一托管凭证/)).toBeTruthy();
  });

  it('handles 402 creditInsufficient upfront and as fallback on action 402 error', async () => {
    const onSafeNavigate = vi.fn();
    const { unmount } = renderCard(
      { creditInsufficient: true, availablePoints: 10, requiredPoints: 30 },
      { onSafeNavigate },
    );
    expect(screen.getByText(/当前算力余额不足/)).toBeTruthy();
    expect(screen.getByText('10')).toBeTruthy();
    expect(screen.getByText('30')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '前往充值' }));
    expect(onSafeNavigate).toHaveBeenCalledWith('/settings/billing');
    unmount();

    // 点击授权时返回 402 兜底切换为算力不足态
    const oauthStart402 = vi.fn().mockRejectedValueOnce({ status: 402, code: 'BILLING_INSUFFICIENT_CREDITS' });
    renderCard({}, { directApiHandlers: { 'connector.oauth_start': oauthStart402 }, onSafeNavigate });
    fireEvent.click(screen.getByRole('button', { name: '一键授权' }));
    await waitFor(() => {
      expect(screen.getByText(/当前算力余额不足/)).toBeTruthy();
    });
  });

  it('renders neutral converged state on cancel (DENIED) and reauthorize action on EXPIRED', async () => {
    const authCancel = vi.fn().mockResolvedValueOnce({ status: 'DENIED' });
    const { unmount } = renderCard({}, { directApiHandlers: { 'connector.auth_cancel': authCancel } });
    fireEvent.click(screen.getByRole('button', { name: '暂不授权' }));
    await waitFor(() => {
      expect(screen.getByText('已取消 协作文档 授权请求')).toBeTruthy();
    });
    unmount();

    const onAgentContinue = vi.fn().mockResolvedValueOnce(undefined);
    renderCard({ expiresAt: PAST }, { onAgentContinue });
    expect(screen.getByText('本次授权请求已过期，重新发起即可继续任务。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重新发起授权' }));
    await waitFor(() => {
      expect(onAgentContinue).toHaveBeenCalledTimes(1);
    });
  });

  it('prefers live dataModel.status over initial props.status when rendered via A2UISurfaceRenderer', () => {
    render(
      <A2UISurfaceRenderer
        adapter={{}}
        frames={[
          {
            version: '1.0',
            createSurface: {
              surfaceId: 'sfc_cauth_live_1' as SurfaceId,
              catalogId: 'lingshu.business',
              catalogVersion: '1.0',
            },
          },
          {
            version: '1.0',
            updateComponents: {
              surfaceId: 'sfc_cauth_live_1' as SurfaceId,
              components: [
                {
                  id: 'cauth_cauth_live_1',
                  component: 'connector_auth',
                  props: {
                    authRequestId: 'cauth_live_1',
                    connectorId: 'conn_live_1',
                    connectorName: '实时状态连接器',
                    authMode: 'OAUTH_2_1',
                    canConfigureInPlace: false,
                    requestedScopes: [],
                    status: 'PENDING',
                    expiresAt: FUTURE,
                    summary: '需要授权',
                  },
                },
              ],
            },
          },
          {
            version: '1.0',
            updateDataModel: {
              surfaceId: 'sfc_cauth_live_1' as SurfaceId,
              path: '/status',
              value: 'AUTHORIZED',
            },
          },
        ]}
      />,
    );

    expect(screen.getByText('已完成 实时状态连接器 授权 · 正在继续执行')).toBeTruthy();
  });
});
