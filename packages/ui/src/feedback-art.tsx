import type { ReactNode } from 'react';

export type FeedbackArtTone = 'default' | 'ok' | 'err';

export interface FeedbackArtProps {
  /** 居中图标（建议 18–20px 细描边图标） */
  readonly icon?: ReactNode;
  readonly tone?: FeedbackArtTone;
  readonly className?: string;
}

const TONE_STAGE_CLS: Record<FeedbackArtTone, string> = {
  default: 'feedback-art-stage',
  ok: 'feedback-art-stage feedback-art-stage-ok',
  err: 'feedback-art-stage feedback-art-stage-err',
};

const TONE_ICON_CLS: Record<FeedbackArtTone, string> = {
  default: 'feedback-art-icon',
  ok: 'feedback-art-icon feedback-art-icon-ok',
  err: 'feedback-art-icon feedback-art-icon-err',
};

/**
 * 轻盈极简状态图标底座：44px 微透底色 + 1px 细描边，无斜块/重投影，
 * 供全站 EmptyState / ComingSoonState / ErrorPage 统一复用。
 */
export function FeedbackArt(props: FeedbackArtProps) {
  const tone = props.tone ?? 'default';
  return (
    <div className={[TONE_STAGE_CLS[tone], props.className].filter(Boolean).join(' ')} aria-hidden="true">
      <span className={TONE_ICON_CLS[tone]}>{props.icon}</span>
    </div>
  );
}
