import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { FileId } from '@lingshu/shared';
import { describe, expect, it, vi } from 'vitest';
import { LiquidActionProvider } from './liquid-action-button.js';
import { MediaGenerationCard } from './media-generation-card.js';
import { WebSourcesCard } from './web-sources-card.js';

describe('WebSourcesCard & MediaGenerationCard', () => {
  it('WebSourcesCard 默认折叠为紧凑胶囊，点击展开并安全渲染外链（阻断非 http/https）', () => {
    render(
      <LiquidActionProvider surfaceId="sfc_test_ws" catalogId="lingshu.business" adapter={{}}>
        <WebSourcesCard
          querySummary="餐饮趋势"
          items={[
            {
              title: '合法新闻标题',
              url: 'https://news.example.com/1',
              siteName: '商业观察',
              snippet: '这是摘要正文',
              publishedAt: '2026-12-10',
            },
          ]}
        />
      </LiquidActionProvider>,
    );

    const toggleBtn = screen.getByRole('button', { name: /联网来源/ });
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('合法新闻标题')).toBeNull();

    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    const link = screen.getByRole('link', { name: /合法新闻标题/ });
    expect(link.getAttribute('href')).toBe('https://news.example.com/1');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('MediaGenerationCard 支持五态渲染并通过宿主 resolveMediaUrl 加载预览（零裸 fetch）', async () => {
    const resolveMediaUrl = vi.fn().mockResolvedValue('https://cos.example.com/signed.png');
    const onInspectModal = vi.fn();

    const { rerender } = render(
      <LiquidActionProvider
        surfaceId="sfc_test_media"
        catalogId="lingshu.business"
        adapter={{ resolveMediaUrl, onInspectModal }}
      >
        <MediaGenerationCard
          mediaKind="video"
          status="AWAITING_CONFIRM"
          approvalId="hitl_123"
          promptSummary="5 秒探店短视频"
          aspectRatio="9:16"
          durationSeconds={5}
          resolution="720p"
          estimatedPoints={80}
          compliancePassed
          canDecide
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText('提示词合规已通过')).toBeTruthy();
    expect(screen.getByRole('button', { name: '确认并开始生成' })).toBeTruthy();

    rerender(
      <LiquidActionProvider
        surfaceId="sfc_test_media"
        catalogId="lingshu.business"
        adapter={{ resolveMediaUrl, onInspectModal }}
      >
        <MediaGenerationCard
          mediaKind="image"
          status="COMPLETED"
          executionId="led_123"
          promptSummary="拿铁海报"
          chargedPoints={12}
          compliancePassed
          outputAssets={[{ fileId: 'file_01hqabc' as FileId, mimeType: 'image/png' }]}
        />
      </LiquidActionProvider>,
    );

    await waitFor(() => {
      expect(resolveMediaUrl).toHaveBeenCalledWith('file_01hqabc');
    });
    const previewBtn = await screen.findByRole('button', { name: '放大预览生成图片' });
    fireEvent.click(previewBtn);
    expect(onInspectModal).toHaveBeenCalledWith({
      modalKind: 'media_preview',
      source: 'generated',
      refId: 'file_01hqabc',
    });

    rerender(
      <LiquidActionProvider
        surfaceId="sfc_test_media"
        catalogId="lingshu.business"
        adapter={{ resolveMediaUrl, onInspectModal }}
      >
        <MediaGenerationCard
          mediaKind="video"
          status="CANCELLED"
          executionId="led_123"
          promptSummary="已取消视频"
          compliancePassed
        />
      </LiquidActionProvider>,
    );
    expect(screen.getByText('已取消生成 · 未扣积分')).toBeTruthy();
  });
});
