import { Film, Loader2 } from 'lucide-react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';

export type ViralPhoneSubtitleStyle = 'stroke' | 'warm' | 'capsule';
export type ViralPhoneRenderStatus = 'IDLE' | 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';

export interface ViralPhoneStageProps {
  readonly formatLabel: string;
  readonly durationText: string;
  readonly coverUrl?: string | null;
  readonly videoUrl?: string | null;
  readonly subtitleText: string;
  readonly bgmLabel: string;
  readonly hasAttributionHook?: boolean;
  readonly subtitleStyle?: ViralPhoneSubtitleStyle;
  readonly renderStatus?: ViralPhoneRenderStatus;
  readonly staleVideoNotice?: boolean;
  readonly onCancelRender?: () => void;
}

const SUB_CLASS: Record<ViralPhoneSubtitleStyle, string> = {
  stroke: 'viral-sub-stroke',
  warm: 'viral-sub-warm rounded-md px-2.5 py-1.5',
  capsule: 'viral-sub-capsule rounded-md px-2.5 py-1.5',
};

/** 9:16 竖屏预览舞台：真实成片播放优先，无成片时展示字幕/BGM 预览与合成进度 */
export function ViralPhoneStage(props: ViralPhoneStageProps) {
  const style = props.subtitleStyle ?? 'stroke';
  const isRendering = props.renderStatus === 'QUEUED' || props.renderStatus === 'RUNNING';
  const hasRealVideo = Boolean(props.videoUrl && !isRendering);

  return (
    <div className="viral-phone-stage relative mx-auto flex aspect-[9/16] w-full max-w-[253px] flex-col justify-between overflow-hidden rounded-xl border border-outline p-3.5">
      {hasRealVideo && props.videoUrl ? (
        <video
          src={props.videoUrl}
          poster={props.coverUrl ?? undefined}
          controls
          playsInline
          aria-label="9:16 竖屏成片预览视频"
          className="absolute inset-0 h-full w-full object-cover"
        >
          <track kind="captions" label="中文字幕" />
        </video>
      ) : props.coverUrl ? (
        <img
          src={props.coverUrl}
          alt=""
          width={253}
          height={450}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <Film className="absolute inset-0 m-auto h-8 w-8 text-surface/50" aria-hidden="true" />
      )}

      {!hasRealVideo ? (
        <div className="viral-phone-fade pointer-events-none absolute inset-0" aria-hidden="true" />
      ) : null}

      <div className="pointer-events-none relative z-10 flex items-center justify-between text-caption text-surface/90">
        <span>{props.formatLabel}</span>
        <span className="num font-mono">{props.durationText}</span>
      </div>

      {isRendering ? (
        <div
          role="status"
          aria-live="polite"
          className="relative z-10 my-auto flex flex-col items-center gap-2 rounded-lg bg-viral-cover-chip px-3 py-3 text-center text-caption text-surface backdrop-blur-sm"
        >
          <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <span>{props.renderStatus === 'QUEUED' ? '正在排队合成成片…' : '正在自动配音与合成视频…'}</span>
          {props.onCancelRender ? (
            <Button size="sm" variant="ghost" className="text-surface" onClick={props.onCancelRender}>
              取消合成
            </Button>
          ) : null}
        </div>
      ) : null}

      {!hasRealVideo && !isRendering ? (
        <>
          <p className={cn('viral-phone-sub-slot relative z-10 mt-auto text-center text-body font-semibold leading-snug', SUB_CLASS[style])}>
            {props.subtitleText || '字幕预览区域'}
          </p>
          <div className="relative z-10 flex items-center justify-between gap-2 text-caption text-surface/90">
            <span className="min-w-0 truncate">背景音乐：{props.bgmLabel}</span>
            {props.hasAttributionHook ? <span>已添暗号</span> : null}
          </div>
        </>
      ) : null}

      {hasRealVideo && props.staleVideoNotice ? (
        <div className="pointer-events-none relative z-10 mb-10 self-center rounded-md bg-viral-cover-chip px-2.5 py-1 text-caption text-surface backdrop-blur-sm">
          文案已修改，建议重新合成
        </div>
      ) : null}
    </div>
  );
}
