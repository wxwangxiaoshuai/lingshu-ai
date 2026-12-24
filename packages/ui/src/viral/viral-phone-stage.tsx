import { Film } from 'lucide-react';
import { cn } from '../utils/cn.js';

export type ViralPhoneSubtitleStyle = 'stroke' | 'warm' | 'capsule';

export interface ViralPhoneStageProps {
  readonly formatLabel: string;
  readonly durationText: string;
  readonly coverUrl?: string | null;
  readonly videoUrl?: string | null;
  readonly subtitleText: string;
  readonly bgmLabel: string;
  readonly hasAttributionHook?: boolean;
  readonly subtitleStyle?: ViralPhoneSubtitleStyle;
}

const SUB_CLASS: Record<ViralPhoneSubtitleStyle, string> = {
  stroke: 'viral-sub-stroke',
  warm: 'viral-sub-warm rounded-md px-2.5 py-1.5',
  capsule: 'viral-sub-capsule rounded-md px-2.5 py-1.5',
};

/** 9:16 竖屏预览舞台：深色成片底 + 字幕样式切换 */
export function ViralPhoneStage(props: ViralPhoneStageProps) {
  const style = props.subtitleStyle ?? 'stroke';
  return (
    <div className="viral-phone-stage relative mx-auto flex aspect-[9/16] w-full max-w-[253px] flex-col justify-between overflow-hidden rounded-xl border border-outline p-3.5">
      {props.videoUrl ? (
        <video
          src={props.videoUrl}
          controls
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
      <div className="viral-phone-fade pointer-events-none absolute inset-0" aria-hidden="true" />
      <div className="relative z-10 flex items-center justify-between text-caption text-surface/90">
        <span>{props.formatLabel}</span>
        <span className="num font-mono">{props.durationText}</span>
      </div>
      <p className={cn('viral-phone-sub-slot relative z-10 mt-auto text-center text-body font-semibold leading-snug', SUB_CLASS[style])}>
        {props.subtitleText || '字幕预览区域'}
      </p>
      <div className="relative z-10 flex items-center justify-between gap-2 text-caption text-surface/90">
        <span className="min-w-0 truncate">背景音乐：{props.bgmLabel}</span>
        {props.hasAttributionHook ? <span>已添加专属暗号</span> : null}
      </div>
    </div>
  );
}
