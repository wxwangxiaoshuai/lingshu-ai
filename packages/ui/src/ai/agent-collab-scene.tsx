import { Check, FileText } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AgentMechaAvatar } from './agent-mecha-avatar.js';

const PAPER_DEST = [
  [0.605, 0.68],
  [0.215, 0.515],
  [0.715, 0.48],
] as const;

export interface AgentCollabSceneProps {
  /** 0 总管家 / 1 获客官 / 2 法务官；null 表示日常静止 */
  readonly activeIndex: 0 | 1 | 2 | null;
  /** 鼠标移入/移出某个机甲时回调（不自动流转，仅响应悬停交互） */
  readonly onHoverIndex?: (index: 0 | 1 | 2 | null) => void;
  /** 弹窗打开等场景暂停眨眼与抬头微动效 */
  readonly paused?: boolean;
}

/** 把交接文件平移到当前角色手边，只改 transform，不触发布局重排 */
function placePaper(scene: HTMLElement, paper: HTMLElement, activeIndex: 0 | 1 | 2 | null) {
  if (activeIndex === null) {
    paper.style.transform = '';
    return;
  }
  const [dx, dy] = PAPER_DEST[activeIndex];
  const x = Math.round(scene.clientWidth * dx - paper.offsetLeft);
  const y = Math.round(scene.clientHeight * dy - paper.offsetTop);
  paper.style.transform = `translate(${x}px, ${y}px)`;
}

/** 总管家首屏右侧三机甲舞台：日常静止，鼠标移动到哪个机甲，哪个机甲产生高亮流转动画并慢慢眨眼 */
export function AgentCollabScene({ activeIndex, onHoverIndex, paused = false }: AgentCollabSceneProps) {
  const sceneRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLSpanElement>(null);
  const [wakeTokens, setWakeTokens] = useState<[number, number, number]>([0, 0, 0]);

  useEffect(() => {
    if (activeIndex === null || paused) return;
    setWakeTokens((prev) => {
      const next: [number, number, number] = [prev[0], prev[1], prev[2]];
      next[activeIndex] = prev[activeIndex] + 1;
      return next;
    });
  }, [activeIndex, paused]);

  useLayoutEffect(() => {
    const scene = sceneRef.current;
    const paper = paperRef.current;
    if (!scene || !paper) return;
    const place = () => placePaper(scene, paper, activeIndex);
    place();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(place);
    observer.observe(scene);
    return () => observer.disconnect();
  }, [activeIndex]);

  return (
    <div ref={sceneRef} className="team-scene" aria-hidden="true">
      <div className="team-path" />
      <div className="team-path team-path-dash" />
      <div
        className="team-platform team-platform-left"
        data-platform-index="1"
        onPointerEnter={() => onHoverIndex?.(1)}
        onPointerLeave={() => onHoverIndex?.(null)}
      >
        <AgentMechaAvatar
          roleCode="acquisition"
          size="scene"
          animated
          autoBlink={false}
          lifted={activeIndex === 1}
          wakeToken={wakeTokens[1]}
          paused={paused}
        />
      </div>
      <div
        className="team-platform team-platform-right"
        data-platform-index="2"
        onPointerEnter={() => onHoverIndex?.(2)}
        onPointerLeave={() => onHoverIndex?.(null)}
      >
        <AgentMechaAvatar
          roleCode="legal"
          size="scene"
          face={-1}
          animated
          autoBlink={false}
          lifted={activeIndex === 2}
          wakeToken={wakeTokens[2]}
          paused={paused}
        />
      </div>
      <div
        className="team-platform team-platform-main"
        data-platform-index="0"
        onPointerEnter={() => onHoverIndex?.(0)}
        onPointerLeave={() => onHoverIndex?.(null)}
      >
        <AgentMechaAvatar
          roleCode="orchestrator"
          size="scene"
          animated
          autoBlink={false}
          lifted={activeIndex === 0}
          wakeToken={wakeTokens[0]}
          paused={paused}
        />
      </div>
      <span ref={paperRef} className="team-badge team-paper">
        <FileText aria-hidden="true" />
      </span>
      <span className="team-badge team-check">
        <Check aria-hidden="true" />
      </span>
    </div>
  );
}
