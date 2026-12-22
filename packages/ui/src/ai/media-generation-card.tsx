import {AssetIdSchema} from '@lingshu/shared';
import type { FileId, MediaGenerationCardProps, OpenMediaKind } from '@lingshu/shared';
import {
  AlertCircle,
  CheckCircle2,
  Film,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Volume2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import {
  LiquidActionButton,
  LiquidSurfaceFrame,
  useLiquidActionDispatch,
} from './liquid-action-button.js';

export type MediaGenerationCardComponentProps = MediaGenerationCardProps & {
  readonly readonlyMode?: boolean;
};

const MEDIA_LABEL: Readonly<Record<OpenMediaKind, string>> = {
  image: '图片',
  video: '短视频',
  speech: '口播语音',
};

const MEDIA_TITLE_BY_STATUS: Readonly<
  Record<MediaGenerationCardProps['status'], (kind: OpenMediaKind) => string>
> = {
  AWAITING_CONFIRM: (k) => `待确认生成${MEDIA_LABEL[k]}`,
  GENERATING: (k) => `正在生成${MEDIA_LABEL[k]}…`,
  COMPLETED: (k) => `${MEDIA_LABEL[k]}已生成`,
  FAILED: (k) => `${MEDIA_LABEL[k]}生成未完成`,
  CANCELLED: (k) => `已取消${MEDIA_LABEL[k]}生成`,
};

function aspectRatioClass(ratio?: MediaGenerationCardProps['aspectRatio']): string {
  switch (ratio) {
    case '9:16':
      return 'aspect-[9/16] max-h-64';
    case '16:9':
      return 'aspect-video max-h-56';
    case '3:4':
      return 'aspect-[3/4] max-h-64';
    case '4:3':
      return 'aspect-[4/3] max-h-56';
    default:
      return 'aspect-square max-h-56';
  }
}

/** 通过宿主注入的只读 resolveMediaUrl 获取受控 COS 签名预览链接（组件内零 fetch，满足 U8） */
function useResolvedMediaUrl(
  fileId: FileId | undefined,
  resolver?: (id: FileId) => Promise<string>,
): { readonly url: string | null; readonly loading: boolean } {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!fileId || !resolver) {
      setUrl(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    resolver(fileId)
      .then((signed) => {
        if (!cancelled) {
          setUrl(signed || null);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setUrl(null);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [fileId, resolver]);

  return { url, loading };
}

/**
 * 945 AIGC 异步媒资生成单卡五态组件（media_generation · lingshu.business）
 * 严格遵循单卡单态单底部操作栏、零紫色、零裸 fetch（预览 URL 经宿主 resolveMediaUrl 注入）。
 */
export function MediaGenerationCard(props: MediaGenerationCardComponentProps) {
  const { adapter, dispatch } = useLiquidActionDispatch();
  const [saved,setSaved]=useState<{fileId:string;assetId:string}>();
  const [actionError, setActionError] = useState<string | null>(null);
  const primaryAsset = props.status === 'COMPLETED' ? props.outputAssets?.[0] : undefined;
  const { url: previewUrl, loading: previewLoading } = useResolvedMediaUrl(
    primaryAsset?.fileId,
    adapter.resolveMediaUrl,
  );

  const showInteractive = !props.readonlyMode && !adapter.readonlyMode;
  const frameState = props.status === 'CANCELLED' ? 'converged' : 'interactive';

  const MediaIcon =
    props.mediaKind === 'video' ? Film : props.mediaKind === 'speech' ? Volume2 : ImageIcon;

  const specParts: string[] = [];
  if (props.aspectRatio) specParts.push(props.aspectRatio);
  if (props.durationSeconds) specParts.push(`${props.durationSeconds}s`);
  if (props.resolution) specParts.push(props.resolution);

  const headerExtra = (() => {
    switch (props.status) {
      case 'AWAITING_CONFIRM':
        return (
          <div className="flex items-center gap-1.5">
            {props.compliancePassed !== false ? (
              <StatusBadge tone="green">提示词合规已通过</StatusBadge>
            ) : null}
            <StatusBadge tone="blue">需确认</StatusBadge>
          </div>
        );
      case 'GENERATING':
        return (
          <StatusBadge tone="blue">
            <span className="inline-flex items-center gap-1">
              <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" />
              生成中
            </span>
          </StatusBadge>
        );
      case 'COMPLETED':
        return <StatusBadge tone="green">已完成</StatusBadge>;
      case 'FAILED':
        return <StatusBadge tone="red">未完成</StatusBadge>;
      case 'CANCELLED':
        return null;
    }
  })();

  const footerActions = (() => {
    if (!showInteractive) return null;
    switch (props.status) {
      case 'AWAITING_CONFIRM': {
        if (!props.approvalId) return null;
        const canDecide = props.canDecide !== false && adapter.canDecide !== false;
        if (!canDecide) return null;
        return (
          <>
            <LiquidActionButton
              variant="secondary"
              label="取消"
              action={{
                kind: 'HITL_DECISION',
                approvalId: props.approvalId,
                decision: 'REJECTED',
                idempotencyKey: `media_reject_${props.approvalId}`,
              }}
              onError={(err) => setActionError(err instanceof Error ? err.message : '操作失败，请稍后重试')}
            />
            <LiquidActionButton
              variant="primary"
              label="确认并开始生成"
              action={{
                kind: 'HITL_DECISION',
                approvalId: props.approvalId,
                decision: 'APPROVED',
                idempotencyKey: `media_approve_${props.approvalId}`,
              }}
              onError={(err) => setActionError(err instanceof Error ? err.message : '确认失败，请稍后重试')}
            />
          </>
        );
      }
      case 'GENERATING':
        return props.executionId ? (
          <LiquidActionButton
            variant="secondary"
            label="取消生成"
            action={{
              kind: 'DIRECT_API',
              handlerKey: 'media.cancel_job',
              payload: { executionId: props.executionId },
            }}
            onError={(err) => setActionError(err instanceof Error ? err.message : '取消失败，请稍后重试')}
          />
        ) : null;
      case 'COMPLETED':
        return (
          <>
            {primaryAsset && (saved?.fileId===primaryAsset.fileId?
              <LiquidActionButton variant="secondary" label="✓ 已沉淀至素材库 · 查看"
                action={{kind:'INSPECT_NAV',target:{routePath:'/assets?assetId='+saved.assetId}}}/>:
              <LiquidActionButton variant="secondary" label="沉淀入素材库" disabled={props.readonlyMode}
                action={{kind:'DIRECT_API',handlerKey:'assets.save_from_media',payload:{fileId:primaryAsset.fileId}}}
                onSuccess={res=>{
                  if(res&&typeof res==='object'&&'assetId' in res){
                    setSaved({fileId:primaryAsset.fileId,assetId:AssetIdSchema.parse(res.assetId)});
                    setActionError(null);
                  }
                }}
                onError={err=>setActionError(err instanceof Error?err.message:'沉淀失败，请重试')}/>)}
            {primaryAsset ? (
              <LiquidActionButton
                variant="secondary"
                label="下载原件"
                action={{
                  kind: 'DIRECT_API',
                  handlerKey: 'media.download_url',
                  payload: { fileId: primaryAsset.fileId },
                }}
                onError={(err) => setActionError(err instanceof Error ? err.message : '获取下载链接失败')}
              />
            ) : null}
            <LiquidActionButton
              variant="ghost"
              label={
                props.mediaKind === 'speech'
                  ? '重新合成'
                  : props.mediaKind === 'video'
                    ? '再生成一条'
                    : '再生成一张'
              }
              action={{
                kind: 'AGENT_CONTINUE',
                actionName: 'media_regenerate',
                readableIntent: `请按原需求再生成一版${MEDIA_LABEL[props.mediaKind]}`,
              }}
            />
            <LiquidActionButton
              variant="primary"
              label="配营销文案"
              action={{
                kind: 'AGENT_CONTINUE',
                actionName: 'media_write_copy',
                readableIntent: '请结合刚生成的素材帮我写一段适配朋友圈和小红书的营销文案',
              }}
            />
          </>
        );
      case 'FAILED':
        return (
          <LiquidActionButton
            variant="secondary"
            label="重新生成"
            action={{
              kind: 'AGENT_CONTINUE',
              actionName: 'media_retry',
              readableIntent: `上次${MEDIA_LABEL[props.mediaKind]}生成未完成，请重新帮我生成`,
            }}
          />
        );
      case 'CANCELLED':
        return null;
    }
  })();

  return (
    <LiquidSurfaceFrame
      state={frameState}
      title={MEDIA_TITLE_BY_STATUS[props.status](props.mediaKind)}
      headerExtra={headerExtra}
      convergedSummary="已取消生成 · 未扣积分"
      convergedTone="neutral"
      footerActions={footerActions}
    >
      {props.status === 'AWAITING_CONFIRM' ? (
        <div className="space-y-2.5">
          <p className="text-body leading-relaxed text-content">{props.promptSummary}</p>
          <div className="flex flex-wrap items-center gap-3 text-label text-content-muted">
            {specParts.length > 0 ? (
              <span className="mono tabular-nums">{specParts.join(' · ')}</span>
            ) : null}
            {props.estimatedPoints !== undefined ? (
              <span>
                预计消耗 <strong className="mono font-semibold text-brand tabular-nums">{props.estimatedPoints}</strong> 点
              </span>
            ) : null}
            {props.etaText ? <span>{props.etaText}</span> : null}
          </div>
          {props.canDecide === false ? (
            <InlineCallout tone="warn">
              {props.cannotDecideReason || '等待门店负责人确认后开始生成'}
            </InlineCallout>
          ) : null}
        </div>
      ) : null}

      {props.status === 'GENERATING' ? (
        <div className="space-y-2.5">
          <div
            role="status"
            aria-label={`正在生成${MEDIA_LABEL[props.mediaKind]}`}
            className={
              props.mediaKind === 'speech'
                ? 'flex h-16 items-center justify-center gap-2 rounded-lg border border-brand/20 bg-surface-selected/60 px-4 motion-safe:animate-pulse'
                : `flex w-full items-center justify-center rounded-lg border border-brand/20 bg-surface-selected/60 motion-safe:animate-pulse ${aspectRatioClass(props.aspectRatio)}`
            }
          >
            <div className="flex items-center gap-2 text-label text-brand">
              <MediaIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{props.etaText || '正在云端渲染并转存至私有素材库…'}</span>
            </div>
          </div>
          <p className="line-clamp-2 text-label text-content-muted">{props.promptSummary}</p>
        </div>
      ) : null}

      {props.status === 'COMPLETED' ? (
        <div className="space-y-2.5">
          {primaryAsset ? (
            props.mediaKind === 'image' ? (
              <div className="relative overflow-hidden rounded-lg border border-outline bg-surface-subtle">
                {previewUrl ? (
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="放大预览生成图片"
                    onClick={() => {
                      void dispatch({
                        kind: 'INSPECT_NAV',
                        target: { modalKind: 'media_preview', source:'generated', refId: primaryAsset.fileId },
                      });
                    }}
                    className="group relative block h-auto w-full p-0"
                  >
                    <img
                      src={previewUrl}
                      alt={props.promptSummary}
                      width={primaryAsset.width ?? 640}
                      height={primaryAsset.height ?? 640}
                      loading="lazy"
                      className="max-h-72 w-full object-contain"
                    />
                    <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-md bg-surface/90 px-2 py-1 text-label text-content shadow-xs">
                      <Maximize2 className="h-3 w-3" aria-hidden="true" />
                      放大预览
                    </span>
                  </Button>
                ) : (
                  <div className="flex h-36 items-center justify-center gap-2 text-label text-content-muted">
                    {previewLoading ? (
                      <>
                        <Loader2 className="h-4 w-4 motion-safe:animate-spin text-brand" aria-hidden="true" />
                        <span>正在加载预览图…</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />
                        <span>图片已保存至私有素材库，可点击下方下载原件</span>
                      </>
                    )}
                  </div>
                )}
              </div>
            ) : props.mediaKind === 'video' ? (
              <div className="overflow-hidden rounded-lg border border-outline bg-surface-subtle">
                {previewUrl ? (
                  <video
                    src={previewUrl}
                    controls
                    playsInline
                    preload="metadata"
                    className="max-h-72 w-full"
                  />
                ) : (
                  <div className="flex h-32 items-center justify-center gap-2 text-label text-content-muted">
                    {previewLoading ? (
                      <>
                        <Loader2 className="h-4 w-4 motion-safe:animate-spin text-brand" aria-hidden="true" />
                        <span>正在加载视频预览…</span>
                      </>
                    ) : (
                      <span>视频已保存至私有素材库，可点击下方下载原件</span>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-lg border border-outline bg-surface-subtle p-3">
                {previewUrl ? (
                  <audio src={previewUrl} controls preload="metadata" className="w-full" />
                ) : (
                  <div className="flex items-center gap-2 text-label text-content-muted">
                    <Volume2 className="h-4 w-4 text-brand" aria-hidden="true" />
                    <span>{previewLoading ? '正在加载音频…' : '语音已保存至私有素材库，可点击下方下载原件'}</span>
                  </div>
                )}
              </div>
            )
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 text-label text-content-muted">
            <span className="min-w-0 flex-1 truncate">{props.promptSummary}</span>
            <div className="flex shrink-0 items-center gap-2 mono tabular-nums">
              {specParts.length > 0 ? <span>{specParts.join(' · ')}</span> : null}
              {props.chargedPoints !== undefined ? <span>实扣 {props.chargedPoints} 点</span> : null}
            </div>
          </div>
        </div>
      ) : null}

      {props.status === 'FAILED' ? (
        <div className="flex items-start gap-2 text-label text-danger">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="space-y-1">
            <p>{props.errorReason || '素材生成服务暂时繁忙，未扣除积分，请稍后重试'}</p>
            <p className="text-label text-content-muted">未扣除积分 · 可点击下方重新生成</p>
          </div>
        </div>
      ) : null}

      {actionError ? <InlineCallout tone="error">{actionError}</InlineCallout> : null}
    </LiquidSurfaceFrame>
  );
}
