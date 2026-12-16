import { ArrowUpRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';
import { AgentCollabScene } from './agent-collab-scene.js';
import type { AgentMechaRole } from './agent-mecha-avatar.js';

export interface AgentCollabStep {
  readonly id: string;
  readonly label: string;
  readonly activeRole: AgentMechaRole;
  readonly headline: string;
  readonly deliverable: string;
}

export interface AgentCollabStageProps {
  readonly title: string;
  readonly description: string;
  readonly primaryActionLabel: string;
  readonly onPrimaryAction: () => void;
  /** 可选次按钮（例如总管家 Hero 舞台的「查看档案」按钮） */
  readonly secondaryActionLabel?: string;
  readonly onSecondaryAction?: () => void;
  /** 保留可选签名供外部兼容 */
  readonly steps?: readonly AgentCollabStep[];
  readonly demoButtonLabel?: string;
  readonly demoTitle?: string;
  /** 弹窗打开时暂停悬停动效与眨眼 */
  readonly paused?: boolean;
  /** ready：套餐内随时待命；metered：按次雇佣 */
  readonly availability?: 'ready' | 'metered';
  readonly className?: string;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * 数字员工首屏：左文右三机甲舞台。
 * 日常静止，鼠标移动到右侧哪个机甲上，哪个机甲产生高亮流转动画并慢慢眨眼；
 * 左侧始终保留「进入工作台」与「查看档案」入口。
 */
export function AgentCollabStage({
  title,
  description,
  primaryActionLabel,
  onPrimaryAction,
  secondaryActionLabel,
  onSecondaryAction,
  paused = false,
  availability = 'ready',
  className,
}: AgentCollabStageProps) {
  const [hoveredIndex, setHoveredIndex] = useState<0 | 1 | 2 | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReducedMotion(media.matches);
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, []);

  const activeIndex: 0 | 1 | 2 | null = paused || reducedMotion ? null : hoveredIndex;

  return (
    <div className={cn('team-stage', className)}>
      <section
        className="team-lead"
        data-active={activeIndex === null ? undefined : String(activeIndex)}
        aria-label={title}
      >
        <AgentCollabScene
          activeIndex={activeIndex}
          onHoverIndex={setHoveredIndex}
          paused={paused || reducedMotion}
        />
        <div className="team-intro">
          <div className={cn('team-status', availability === 'metered' && 'is-paid')}>
            {availability === 'metered' ? '按次雇佣' : '随时待命'}
          </div>
          <h2>{title}</h2>
          <p>{description}</p>
          <div className="team-actions">
            <Button type="button" variant="primary" className="team-cta" onClick={onPrimaryAction}>
              <span>{primaryActionLabel}</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
            {secondaryActionLabel && onSecondaryAction ? (
              <Button type="button" variant="secondary" onClick={onSecondaryAction}>
                <span>{secondaryActionLabel}</span>
              </Button>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}
