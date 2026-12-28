import { describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { GeoAnchorPageItemDto } from '@lingshu/shared';
import { GeoAnchor } from './GeoAnchor';

const merchantFetchMock = vi.fn();
vi.mock('../../api-client', () => ({
  merchantFetch: (...args: unknown[]) => merchantFetchMock(...args),
}));

const upsertMock = vi.fn();
const publishMock = vi.fn();

vi.mock('../../api/geo-api', () => ({
  geoApi: {
    preview: vi.fn(async () => ({ data: '<html><body>名片预览</body></html>' })),
    upsertAnchorPage: (...args: unknown[]) => upsertMock(...args),
    publishAnchorPage: (...args: unknown[]) => publishMock(...args),
    settings: vi.fn(async () => ({ data: {} })),
  },
}));

const samplePage: GeoAnchorPageItemDto = {
  id: 'gap_01',
  storeId: 'str_a',
  tenantSlug: 'demo-brand',
  storeSlug: 'store-a',
  city: '上海',
  templateCode: 'LOCAL_RETAIL',
  indexState: 'PREVIEW_NOINDEX',
  complianceState: 'PASS',
  factsComplete: true,
  adminForceOffline: false,
  adminOfflineReason: null,
  autoRefreshOnCompliancePass: false,
  snapshotVersion: 1,
  crawlerHits30d: 0,
  qrOpens: 0,
  phoneClicks: 0,
  publicUrl: null,
  draftSnapshotJson: { storeName: '静安店', mainBusiness: '精品咖啡', city: '上海', contactPhone: '13800138000' },
  publishedSnapshotJson: null,
  conversionConfigJson: {},
  pendingDiffJson: null,
};

describe('GeoAnchor 双栏预览、一步公开与素材库闭环回归', () => {
  beforeEach(() => {
    cleanup();
    merchantFetchMock.mockReset();
    upsertMock.mockReset().mockResolvedValue({ data: { ...samplePage, snapshotVersion: 2 } });
    publishMock.mockReset().mockResolvedValue({ data: { ...samplePage, snapshotVersion: 2, indexState: 'INDEXABLE' } });
  });

  it('同窗完成「保存并核对公开 → 确认公开更新」，携带最新 snapshotVersion 发布', async () => {
    render(<GeoAnchor page={samplePage} edit publish reload={async () => undefined} />);
    expect(screen.getByText('顾客点开看到的样子')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '修改名片内容' }));
    fireEvent.click(screen.getByRole('button', { name: '保存并核对公开 →' }));

    await waitFor(() => {
      expect(upsertMock).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByRole('button', { name: '确认公开更新' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '确认公开更新' }));
    await waitFor(() => {
      expect(publishMock).toHaveBeenCalledWith('gap_01', 2);
    });
  });

  it('P1-2：选图弹窗按 storeId 过滤他店素材、UNCHECKED 不误标绿、BLOCKED 卡片禁用', async () => {
    merchantFetchMock.mockResolvedValueOnce({
      items: [
        { id: 'ast_brand', title: '品牌通用图', light: 'UNCHECKED', storeId: null },
        { id: 'ast_store_a', title: '本店合规图', light: 'PASS', storeId: 'str_a' },
        { id: 'ast_store_b', title: '他店专属图', light: 'PASS', storeId: 'str_b' },
        { id: 'ast_blocked', title: '违规拦截图', light: 'BLOCKED', storeId: 'str_a' },
      ],
    });

    render(<GeoAnchor page={samplePage} edit publish reload={async () => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: '修改名片内容' }));
    fireEvent.click(screen.getByRole('button', { name: '从素材库选择' }));

    await waitFor(() => {
      expect(merchantFetchMock).toHaveBeenCalledWith(
        '/api/v1/merchant/assets?status=ACTIVE&mediaType=IMAGE&limit=24&storeId=str_a',
        expect.any(Object),
      );
    });

    expect(await screen.findByText('品牌通用图')).toBeTruthy();
    expect(screen.getByText('本店合规图')).toBeTruthy();
    expect(screen.queryByText('他店专属图')).toBeNull();

    const blockedBtn = screen.getByRole('button', { name: /违规拦截图/ }) as HTMLButtonElement;
    expect(blockedBtn.disabled).toBe(true);
    expect(screen.getByText('未体检')).toBeTruthy();
  });

  it('P0-1：本地上传同步存入素材库时显式传 understand: false 完成 presign -> PUT -> confirm', async () => {
    const createImageBitmapOrig = globalThis.createImageBitmap;
    const fetchOrig = globalThis.fetch;
    const getContextOrig = HTMLCanvasElement.prototype.getContext;
    const toDataURLOrig = HTMLCanvasElement.prototype.toDataURL;

    globalThis.createImageBitmap = vi.fn(async () => ({ width: 100, height: 100, close: vi.fn() })) as never;
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      fillStyle: '',
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    })) as never;
    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/webp;base64,AA==') as never;
    globalThis.fetch = vi.fn(async () => new Response(null, { status: 200 })) as never;

    merchantFetchMock
      .mockResolvedValueOnce({
        fileId: 'fil_01',
        uploadUrl: 'https://cos.example.com/upload',
        headers: { 'content-type': 'image/png' },
        expiresAt: '2026-12-22T01:00:00.000Z',
      })
      .mockResolvedValueOnce({ assetId: 'ast_uploaded_01' });

    try {
      render(<GeoAnchor page={samplePage} edit publish reload={async () => undefined} />);
      fireEvent.click(screen.getByRole('button', { name: '修改名片内容' }));
      const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
      const file = new File([new Uint8Array([1, 2, 3])], 'cover.png', { type: 'image/png' });
      fireEvent.change(fileInput, { target: { files: [file] } });

      await waitFor(() => {
        expect(merchantFetchMock).toHaveBeenCalledTimes(2);
      });

      const [presignUrl, presignOpts] = merchantFetchMock.mock.calls[0] as [string, { body: string }];
      expect(presignUrl).toBe('/api/v1/merchant/assets/presign');
      const parsedPresign = JSON.parse(presignOpts.body);
      expect(parsedPresign.understand).toBe(false);
      expect(parsedPresign.target).toEqual({ scope: 'STORE_ONLY', storeId: 'str_a' });

      const [confirmUrl, confirmOpts] = merchantFetchMock.mock.calls[1] as [string, { body: string }];
      expect(confirmUrl).toBe('/api/v1/merchant/assets/confirm');
      expect(JSON.parse(confirmOpts.body).fileId).toBe('fil_01');
      expect(await screen.findByText('已关联素材库（发布后防误删）')).toBeTruthy();
    } finally {
      globalThis.createImageBitmap = createImageBitmapOrig;
      globalThis.fetch = fetchOrig;
      HTMLCanvasElement.prototype.getContext = getContextOrig;
      HTMLCanvasElement.prototype.toDataURL = toDataURLOrig;
    }
  });
});
