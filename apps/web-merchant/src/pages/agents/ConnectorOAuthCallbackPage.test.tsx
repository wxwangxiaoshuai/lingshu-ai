import { StrictMode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { merchantCapabilityApi } from '../../api/capability-api';
import { ConnectorOAuthCallbackPage } from './ConnectorOAuthCallbackPage';
import { resetOAuthCallbackExchangeCache } from './oauth-popup';

let mockSessionStatus: 'loading' | 'authenticated' | 'unauthenticated' = 'authenticated';

vi.mock('../../session/merchant-session', () => ({
  useMerchantSession: () => ({ status: mockSessionStatus }),
}));

describe('ConnectorOAuthCallbackPage (T3)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetOAuthCallbackExchangeCache();
    mockSessionStatus = 'authenticated';
  });

  it('redirects unauthenticated visitors to /login with full callback redirect', async () => {
    mockSessionStatus = 'unauthenticated';
    const exchangeSpy = vi.spyOn(merchantCapabilityApi, 'exchangeOAuthCallback');

    render(
      <MemoryRouter initialEntries={['/connectors/oauth/callback?state=st_1&code=code_1']}>
        <Routes>
          <Route path="/connectors/oauth/callback" element={<ConnectorOAuthCallbackPage />} />
          <Route path="/login" element={<div>LOGIN_PAGE</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('LOGIN_PAGE')).toBeTruthy();
    });
    expect(exchangeSpy).not.toHaveBeenCalled();
  });

  it('calls exchangeOAuthCallback strictly once under React 19 StrictMode double-mount', async () => {
    mockSessionStatus = 'authenticated';
    const exchangeSpy = vi
      .spyOn(merchantCapabilityApi, 'exchangeOAuthCallback')
      .mockResolvedValue({ status: 'AUTHORIZED', resumeRunId: 'run_strict_1' });

    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/connectors/oauth/callback?state=st_strict&code=code_strict']}>
          <Routes>
            <Route path="/connectors/oauth/callback" element={<ConnectorOAuthCallbackPage />} />
          </Routes>
        </MemoryRouter>
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByText('授权已完成')).toBeTruthy();
    });
    expect(exchangeSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '返回工作台' })).toBeTruthy();
  });
});
