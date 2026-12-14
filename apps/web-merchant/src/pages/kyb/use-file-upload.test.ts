import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UploadAttempt } from '@lingshu/ui';
import { fileApi, previewUploadedFile } from '../../api/file-api';
import { putWithProgress, useFileUpload } from './use-file-upload';

class MockXHR {
  static last: MockXHR | null = null;
  status = 200;
  upload = { onprogress: null as ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  headers: Record<string, string> = {};
  static hang = false;
  constructor() {
    MockXHR.last = this;
  }
  open = vi.fn();
  setRequestHeader = vi.fn((key: string, value: string) => {
    this.headers[key] = value;
  });
  send = vi.fn(() => {
    if (!MockXHR.hang) this.onload?.();
  });
  abort = vi.fn();
}

const file = new File(['hello'], 'license.png', { type: 'image/png' });

function attempt(key = 'idem-1'): UploadAttempt {
  return { key, putDone: false };
}

beforeEach(() => {
  MockXHR.last = null;
  MockXHR.hang = false;
  vi.stubGlobal('XMLHttpRequest', MockXHR);
  vi.spyOn(fileApi, 'presign');
  vi.spyOn(fileApi, 'confirm');
  vi.spyOn(fileApi, 'downloadUrl');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useFileUpload', () => {
  it('预签名头原样带上，确认后返回 fileId', async () => {
    vi.mocked(fileApi.presign).mockResolvedValue({
      fileId: 'file_1',
      status: 'PENDING',
      uploadUrl: 'https://upload.example/put',
      method: 'PUT',
      headers: { 'Content-Type': 'image/png', 'Content-Length': '5' },
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
    vi.mocked(fileApi.confirm).mockResolvedValue({
      fileId: 'file_1',
      status: 'CONFIRMED',
      actualSizeBytes: 5,
      actualMimeType: 'image/png',
      confirmedAt: '2030-01-01T00:00:00.000Z',
    });
    const { result } = renderHook(() => useFileUpload({ bizDomain: 'kyb', bizScene: 'business_license' }));
    const current = attempt();
    const uploaded = await result.current(file, current, vi.fn(), new AbortController().signal);
    expect(uploaded.fileId).toBe('file_1');
    expect(MockXHR.last?.headers['Content-Type']).toBe('image/png');
    expect(MockXHR.last?.headers['Content-Length']).toBeUndefined();
    expect(vi.mocked(fileApi.presign)).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: 'idem-1' }));
  });

  it('presign 失败后用同一把键重试', async () => {
    vi.mocked(fileApi.presign)
      .mockRejectedValueOnce(new Error('presign down'))
      .mockResolvedValueOnce({
        fileId: 'file_1',
        status: 'CONFIRMED',
        expiresAt: '2030-01-01T00:00:00.000Z',
      });
    const { result } = renderHook(() => useFileUpload({ bizDomain: 'kyb', bizScene: 'business_license' }));
    const current = attempt('same-key');
    await expect(result.current(file, current, vi.fn(), new AbortController().signal)).rejects.toThrow('presign down');
    await result.current(file, current, vi.fn(), new AbortController().signal);
    const keys = vi.mocked(fileApi.presign).mock.calls.map((call) => call[0].idempotencyKey);
    expect(keys).toEqual(['same-key', 'same-key']);
    expect(MockXHR.last).toBeNull();
  });

  it('confirm 失败后重试不再 PUT', async () => {
    vi.mocked(fileApi.presign).mockResolvedValue({
      fileId: 'file_1',
      status: 'PENDING',
      uploadUrl: 'https://upload.example/put',
      method: 'PUT',
      headers: {},
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
    vi.mocked(fileApi.confirm).mockRejectedValueOnce(new Error('confirm down')).mockResolvedValueOnce({
      fileId: 'file_1',
      status: 'CONFIRMED',
      actualSizeBytes: 5,
      actualMimeType: 'image/png',
      confirmedAt: '2030-01-01T00:00:00.000Z',
    });
    const { result } = renderHook(() => useFileUpload({ bizDomain: 'kyb', bizScene: 'business_license' }));
    const current = attempt();
    await expect(result.current(file, current, vi.fn(), new AbortController().signal)).rejects.toThrow('confirm down');
    expect(current.putDone).toBe(true);
    const sends = MockXHR.last?.send;
    await result.current(file, current, vi.fn(), new AbortController().signal);
    expect(sends).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fileApi.presign)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fileApi.confirm)).toHaveBeenCalledTimes(2);
  });

  it('已确认的回放不再 PUT', async () => {
    vi.mocked(fileApi.presign).mockResolvedValue({
      fileId: 'file_9',
      status: 'CONFIRMED',
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
    const { result } = renderHook(() => useFileUpload({ bizDomain: 'kyb', bizScene: 'supplement_doc' }));
    await result.current(file, attempt('confirmed'), vi.fn(), new AbortController().signal);
    expect(vi.mocked(fileApi.confirm)).not.toHaveBeenCalled();
    expect(MockXHR.last).toBeNull();
  });

  it('取消上传不会进入确认', async () => {
    MockXHR.hang = true;
    const controller = new AbortController();
    const pending = putWithProgress(
      { uploadUrl: 'https://upload.example/put', method: 'PUT', headers: { 'Content-Type': 'image/png' } },
      file,
      vi.fn(),
      controller.signal,
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(vi.mocked(fileApi.confirm)).not.toHaveBeenCalled();
  });

  it('直传失败透出 COS/JSON 错误原文，网络中断给出可排查提示', async () => {
    class FailXhr extends MockXHR {
      override status = 403;
      responseText = '<Error><Code>AccessDenied</Code><Message>CORS 未放行该来源</Message></Error>';
      override send = vi.fn(() => {
        this.onload?.();
      });
    }
    vi.stubGlobal('XMLHttpRequest', FailXhr);
    await expect(
      putWithProgress(
        { uploadUrl: 'https://upload.example/put', method: 'PUT', headers: { 'Content-Type': 'image/png' } },
        file,
        vi.fn(),
        new AbortController().signal,
      ),
    ).rejects.toThrow('CORS 未放行该来源（AccessDenied）');

    class NetFailXhr extends MockXHR {
      override status = 0;
      responseText = '';
      override send = vi.fn(() => {
        this.onerror?.();
      });
    }
    vi.stubGlobal('XMLHttpRequest', NetFailXhr);
    await expect(
      putWithProgress(
        { uploadUrl: 'https://upload.example/put', method: 'PUT', headers: { 'Content-Type': 'image/png' } },
        file,
        vi.fn(),
        new AbortController().signal,
      ),
    ).rejects.toThrow(/跨域未放行|网络中断/);
  });

  it('预览每次重新要地址', async () => {
    vi.mocked(fileApi.downloadUrl).mockResolvedValue({
      fileId: 'file_1',
      downloadUrl: 'https://files.example/a',
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
    await previewUploadedFile('file_1');
    await previewUploadedFile('file_1');
    expect(vi.mocked(fileApi.downloadUrl)).toHaveBeenCalledTimes(2);
  });
});
