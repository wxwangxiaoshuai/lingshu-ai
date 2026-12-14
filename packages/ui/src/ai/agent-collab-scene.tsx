import { Check, FileText } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { AgentMechaAvatar } from './agent-mecha-avatar.js';

const PAPER_DEST = [
  [0.605, 0.68],
  [0.215, 0.515],
  [0.715, 0.48],
] as const;

export interface AgentCollabSceneProps {
  /** 0 总管家 / 1 获客官 / 2 法务官；null 表示日常静止 */
  readonly activeIndex: 0 | 1 | 2 | null;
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

/** 总管家首屏右侧三机甲舞台：底座、交接文件与完成勾，日常静止 */
export function AgentCollabScene({ activeIndex }: AgentCollabSceneProps) {
  const sceneRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLSpanElement>(null);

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
      <div className="team-platform team-platform-left">
        <AgentMechaAvatar roleCode="acquisition" size="scene" animated={false} />
      </div>
      <div className="team-platform team-platform-right">
        <AgentMechaAvatar roleCode="legal" size="scene" face={-1} animated={false} />
      </div>
      <div className="team-platform team-platform-main">
        <AgentMechaAvatar roleCode="orchestrator" size="scene" animated={false} />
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
