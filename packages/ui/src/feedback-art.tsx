import type { ReactNode } from 'react';

export type FeedbackArtTone = 'default' | 'ok' | 'err';

export interface FeedbackArtProps {
  /** 居中图标（建议 20–24px stroke 图标） */
  readonly icon?: ReactNode;
  readonly tone?: FeedbackArtTone;
  readonly className?: string;
}

const TONE_ICON_CLS: Record<FeedbackArtTone, string> = {
  default: 'feedback-art-icon',
  ok: 'feedback-art-icon feedback-art-icon-ok',
  err: 'feedback-art-icon feedback-art-icon-err',
};

/**
 * 通用状态插画：双斜方块 + 径向光晕 + 白底图标块。
 * 1:1 对齐 feedback.css `.fbArt`，供 Empty / ComingSoon / Error 等状态页复用。
 */
export function FeedbackArt(props: FeedbackArtProps) {
  const tone = props.tone ?? 'default';
  return (
    <div className={['feedback-art-stage', props.className].filter(Boolean).join(' ')} aria-hidden="true">
      <span className="feedback-art-tile-a" />
      <span className="feedback-art-tile-b" />
      <span className={TONE_ICON_CLS[tone]}>{props.icon}</span>
    </div>
  );
}
