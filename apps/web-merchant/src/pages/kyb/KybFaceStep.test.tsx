import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { kybApi } from '../../api/kyb-api';
import { KybFaceStep } from './KybFaceStep';

vi.mock('qrcode', () => ({
  default: { toDataURL: () => Promise.resolve('data:image/png;base64,aaa') },
}));

const person = { legalPersonName: '林晚', legalPersonIdNo: '110101199001011234' };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('KybFaceStep', () => {
  it('刷脸失败只说明未通过，不写成二维码过期', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T08:00:00.000Z'));
    vi.spyOn(kybApi, 'initFace').mockResolvedValue({
      faceSessionId: 'face_1',
      verifyUrl: 'https://face.example/v',
      sdkToken: 'tok',
      expiresAt: '2026-12-04T08:01:00.000Z',
    });
    vi.spyOn(kybApi, 'pollFace').mockResolvedValue({
      faceSessionId: 'face_1',
      status: 'FAILED',
      pollAfterMs: 2500,
    });
    const onPassed = vi.fn();
    render(<KybFaceStep {...person} onPassed={onPassed} onBack={() => undefined} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    expect(screen.getByText('刷脸未通过，本次不扣次数')).toBeTruthy();
    expect(screen.queryByText('二维码已过期')).toBeNull();
    expect(onPassed).not.toHaveBeenCalled();
  });

  it('本地倒计时到点后，迟到的通过结果不再提交', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T08:00:00.000Z'));
    vi.spyOn(kybApi, 'initFace').mockResolvedValue({
      faceSessionId: 'face_1',
      verifyUrl: 'https://face.example/v',
      sdkToken: 'tok',
      expiresAt: '2026-12-04T08:00:02.000Z',
    });
    let release: () => void = () => undefined;
    vi.spyOn(kybApi, 'pollFace').mockImplementation(() => new Promise((resolve) => {
      release = () => resolve({ faceSessionId: 'face_1', status: 'PASSED', pollAfterMs: 2500 });
    }));
    const onPassed = vi.fn();
    render(<KybFaceStep {...person} onPassed={onPassed} onBack={() => undefined} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getByText('二维码已过期')).toBeTruthy();
    await act(async () => {
      release();
      await Promise.resolve();
    });
    expect(onPassed).not.toHaveBeenCalled();
  });
});
