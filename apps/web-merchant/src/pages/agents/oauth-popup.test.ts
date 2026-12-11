import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  exchangeOAuthCodeOnce,
  resetOAuthCallbackExchangeCache,
  startOAuthPopupSession,
} from './oauth-popup';

describe('oauth-popup coordinator (T3)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetOAuthCallbackExchangeCache();
  });

  it('opens blank popup synchronously, navigates to authorizeUrl, and resolves on same-origin postMessage', async () => {
    const fakePopup = {
      closed: false,
      location: { href: 'about:blank' },
      focus: vi.fn(),
      close: vi.fn(),
    };
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakePopup as unknown as Window);

    const session = await startOAuthPopupSession({
      authorize: async () => ({ authorizeUrl: 'https://oauth.example.com/auth', state: 'st_msg_1' }),
    });

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(session.popupBlocked).toBe(false);
    expect(fakePopup.location.href).toBe('https://oauth.example.com/auth');
    expect(fakePopup.focus).toHaveBeenCalledTimes(1);

    // 跨源消息必须被忽略
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://evil.example.com',
        data: {
          type: 'CONNECTOR_OAUTH_RESULT',
          trustDomain: 'merchant',
          state: 'st_msg_1',
          status: 'AUTHORIZED',
          resumeRunId: 'run_evil',
        },
      }),
    );

    // 同源消息触发完成
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: window.location.origin,
        data: {
          type: 'CONNECTOR_OAUTH_RESULT',
          trustDomain: 'merchant',
          state: 'st_msg_1',
          status: 'AUTHORIZED',
          resumeRunId: 'run_ok_1',
        },
      }),
    );

    await expect(session.completion).resolves.toEqual({
      status: 'AUTHORIZED',
      resumeRunId: 'run_ok_1',
    });
  });

  it('detects popupBlocked immediately and settles via 2s polling fallback', async () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'open').mockReturnValue(null);

    let pollCount = 0;
    const session = await startOAuthPopupSession({
      authorize: async () => ({ authorizeUrl: 'https://oauth.example.com/auth', state: 'st_poll_1' }),
      pollIntervalMs: 2000,
      pollStatus: async () => {
        pollCount += 1;
        if (pollCount >= 2) {
          return { status: 'AUTHORIZED', resumeRunId: 'run_polled_1' };
        }
        return { status: 'PENDING' };
      },
    });

    expect(session.popupBlocked).toBe(true);
    expect(session.fallbackUrl).toBe('https://oauth.example.com/auth');

    await vi.advanceTimersByTimeAsync(4100);
    await expect(session.completion).resolves.toEqual({
      status: 'AUTHORIZED',
      resumeRunId: 'run_polled_1',
    });
  });

  it('cleans up polling timers immediately on cancel()', async () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'open').mockReturnValue(null);
    const pollSpy = vi.fn().mockResolvedValue({ status: 'PENDING' });

    const session = await startOAuthPopupSession({
      authorize: async () => ({ authorizeUrl: 'https://oauth.example.com/auth', state: 'st_cancel_1' }),
      pollIntervalMs: 2000,
      pollStatus: pollSpy,
    });

    session.cancel();
    await expect(session.completion).resolves.toEqual({ status: 'PENDING' });
    await vi.advanceTimersByTimeAsync(6000);
    expect(pollSpy).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent code exchange by state (R-01 StrictMode guard)', async () => {
    const executor = vi.fn().mockResolvedValue({ status: 'AUTHORIZED' as const, resumeRunId: 'run_1' });
    const [r1, r2] = await Promise.all([
      exchangeOAuthCodeOnce('st_dedupe', executor),
      exchangeOAuthCodeOnce('st_dedupe', executor),
    ]);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(r1).toEqual(r2);
  });
});
