import { ChevronLeft, ChevronRight, Sparkles } from 'lucide-react';
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import type { AssetComplianceAnnotation, AssetView } from '@lingshu/shared';
import { Button } from './button.js';
import { Modal } from './dialog.js';
import { Text } from './primitives.js';

const COMPLIANCE_LABELS = { PASS: '合规通过', WARNING: '建议优化', BLOCKED: '违规拦截', UNCHECKED: '未体检' } as const;
const COMPLIANCE_TONES = { PASS: 'success', WARNING: 'warning', BLOCKED: 'danger', UNCHECKED: 'muted' } as const;
const SOURCE_LABELS: Record<AssetView['source'], string> = {
  WEB_UPLOAD: '网页上传',
  CHAT_UPLOAD: '对话入库',
  OPEN_MEDIA: 'AI 生成',
  WORKFLOW_OUTPUT: '业务成片',
  DESKTOP_SYNC: '桌面同步',
};
const FIELD_LABELS: Record<string, string> = {
  title: '标题',
  description: '描述',
  tags: '标签',
  semanticTags: 'AI 标签',
  summary: 'AI 摘要',
  ocr: '画面文字',
  transcript: '语音转写',
};
const EDITABLE_FIELDS = new Set(['title', 'description', 'tags']);

function MediaPlayer({ asset, url }: { asset: AssetView; url: string }) {
  if (asset.mediaType === 'VIDEO') {
    return <video className="max-h-[62vh] w-full" controls src={url} preload="metadata" aria-label={asset.title} />;
  }
  if (asset.mediaType === 'AUDIO') {
    return <audio className="w-full" controls src={url} preload="metadata" aria-label={asset.title} />;
  }
  return <img width={640} height={480} className="h-full min-h-0 w-full object-contain" alt={asset.title} src={url} />;
}

export interface LibraryPreviewProps {
  asset: AssetView;
  url: string;
  onClose: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  stepIndex?: number;
  stepTotal?: number;
  onPrev?: () => void;
  onNext?: () => void;
  anchorSummary?: ReactNode;
  onAdoptReplacement?: (hit: AssetComplianceAnnotation) => void;
}

export function LibraryPreview({
  asset,
  url,
  onClose,
  children,
  footer,
  stepIndex,
  stepTotal,
  onPrev,
  onNext,
  anchorSummary,
  onAdoptReplacement,
}: LibraryPreviewProps) {
  // 支持键盘左右方向键连续浏览（聚焦在输入框时不拦截）。
  useEffect(() => {
    if (!onPrev && !onNext) return;
    const handleKey = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft' && onPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === 'ArrowRight' && onNext) {
        e.preventDefault();
        onNext();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onPrev, onNext]);

  const showStepper = typeof stepIndex === 'number' && typeof stepTotal === 'number' && stepTotal > 1;
  const headerIdentity = (
    <span className="flex flex-wrap items-center gap-3">
      <Text size="section" weight="semibold">素材详情</Text>
      {showStepper && (
        <span className="flex items-center gap-1.5">
          <Text size="label" mono tone="muted">{stepIndex + 1} / {stepTotal}</Text>
          <Button size="sm" variant="secondary" disabled={!onPrev} onClick={onPrev} aria-label="上一张素材">
            <ChevronLeft aria-hidden size={14} /> 上一张
          </Button>
          <Button size="sm" variant="secondary" disabled={!onNext} onClick={onNext} aria-label="下一张素材">
            下一张 <ChevronRight aria-hidden size={14} />
          </Button>
        </span>
      )}
    </span>
  );

  return (
    <Modal
      footer={footer}
      appearance="library"
      size="xl"
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title="素材详情"
      identity={headerIdentity}
    >
      <div className="grid items-start gap-5 md:grid-cols-[1.05fr_1fr]">
        <div className="grid gap-3">
          <div className="relative grid aspect-[1.24] place-items-center overflow-hidden rounded-xl bg-workspace">
            <MediaPlayer asset={asset} url={url} />
            {asset.mediaType === 'IMAGE' && (
              <span className="library-badge absolute bottom-3 left-3 rounded-md px-2 py-1">
                {asset.aspectRatio ?? '图片'} · {(asset.sizeBytes / 1024 ** 2).toFixed(1)} MB
              </span>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2 rounded-xl bg-workspace px-3 py-3 text-center">
            <div className="grid gap-0.5">
              <Text size="label" tone="muted">使用次数</Text>
              <Text mono weight="semibold">{asset.usageCount}</Text>
            </div>
            <div className="grid gap-0.5">
              <Text size="label" tone="muted">贡献线索</Text>
              <Text mono weight="semibold">{asset.leads}</Text>
            </div>
            <div className="grid gap-0.5">
              <Text size="label" tone="muted">来源</Text>
              <Text size="label" weight="medium">{SOURCE_LABELS[asset.source]}</Text>
            </div>
          </div>
          {anchorSummary}
          {asset.aiSummary && (
            <div className="library-understand grid gap-1">
              <span className="flex items-center gap-1.5">
                <Sparkles aria-hidden size={14} className="text-brand" />
                <Text tone="brand" weight="semibold" size="label">AI 理解摘要</Text>
              </span>
              <Text size="label" className="whitespace-pre-wrap break-words">{asset.aiSummary}</Text>
            </div>
          )}
        </div>
        <div className="grid min-w-0 gap-3">
          <div className="grid gap-1.5">
            <Text tone={COMPLIANCE_TONES[asset.light]} weight="semibold">{COMPLIANCE_LABELS[asset.light]}</Text>
            {(asset.light === 'BLOCKED' || asset.light === 'WARNING') && (
              <div role={asset.light === 'BLOCKED' ? 'alert' : 'status'} className="library-upload-warning grid gap-1.5">
                <Text size="label" tone={asset.light === 'BLOCKED' ? 'danger' : 'warning'}>
                  {asset.light === 'BLOCKED'
                    ? '检测到广告合规拦截风险，已自动从品牌锚点摘除。请修改标题/描述/标签并保存以免费复检，或更换合规原件。'
                    : '检测到潜在水印或表述优化项，建议优化标题/标签后复检，降低多平台分发限流风险。'}
                </Text>
                {!!asset.complianceHits?.length && (
                  <ul className="grid gap-1.5 pt-1">
                    {asset.complianceHits.map((hit) => {
                      const canAdopt = Boolean(onAdoptReplacement && hit.suggestedReplacement && EDITABLE_FIELDS.has(hit.field));
                      return (
                        <li key={`${hit.field}-${hit.matchedText}-${hit.severity}`} className="flex flex-wrap items-center gap-1.5">
                          <Text size="label" tone="muted">{FIELD_LABELS[hit.field] ?? hit.field}</Text>
                          <mark
                            className={
                              hit.severity === 'BLOCK'
                                ? 'rounded bg-danger-subtle px-1 py-0.5 text-label font-medium text-danger'
                                : 'rounded bg-warning-subtle px-1 py-0.5 text-label font-medium text-warning'
                            }
                          >
                            {hit.matchedText}
                          </mark>
                          {hit.legalBasis && <Text size="label" tone="muted">（{hit.legalBasis}）</Text>}
                          {hit.suggestedReplacement && (
                            <Text size="label" tone="default">建议替换为「{hit.suggestedReplacement}」</Text>
                          )}
                          {canAdopt && (
                            <Button size="sm" variant="secondary" onClick={() => onAdoptReplacement!(hit)}>
                              一键采纳替换
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>
          {children}
          {!footer && asset.description && <Text className="whitespace-pre-wrap break-words">{asset.description}</Text>}
          {asset.semanticTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Text size="label" tone="muted">AI 自动标签：</Text>
              {[...new Set(asset.semanticTags)].map((tag) => (
                <Text key={tag} size="label" className="library-tag-ai px-1.5 py-0.5">✦ {tag}</Text>
              ))}
            </div>
          )}
          {asset.ocrText && (
            <details>
              <summary className="cursor-pointer rounded-md text-label text-content-muted focus-visible:outline-2 focus-visible:outline-brand">查看画面文字</summary>
              <Text size="label" className="whitespace-pre-wrap break-words">{asset.ocrText}</Text>
            </details>
          )}
          {asset.transcript && (
            <details>
              <summary className="cursor-pointer rounded-md text-label text-content-muted focus-visible:outline-2 focus-visible:outline-brand">查看语音转写</summary>
              <Text size="label" className="whitespace-pre-wrap break-words">{asset.transcript}</Text>
            </details>
          )}
        </div>
      </div>
    </Modal>
  );
}
