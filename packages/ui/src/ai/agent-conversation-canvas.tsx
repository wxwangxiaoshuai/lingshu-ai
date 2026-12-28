import type { ReactNode } from 'react';
import { InlineCallout } from '../banner.js';
import { WorkbenchHeader, WorkbenchLayout } from './workbench-primitives.js';

export interface AgentIdentityMeta {
  readonly agentCode: string;
  readonly name: string;
  readonly subtitle?: string;
}

export interface AgentConversationCanvasProps {
  /** 当前对话角色信息（不耦合总管家或门店业务概念） */
  readonly identity: AgentIdentityMeta;
  /** 可选页头标题覆盖（如总管家有活跃会话时优先显示会话标题；默认回退 identity.name） */
  readonly headerTitle?: string;
  /** 可选左侧会话栏；不传则按无会话栏独立 Agent 单轴画布渲染 */
  readonly sidebar?: ReactNode;
  readonly sidebarOpen?: boolean;
  /** 桌面端分割线微浮收起/展开把手回调（不占用全局顶栏） */
  readonly onToggleSidebar?: () => void;
  readonly headerLeading?: ReactNode;
  readonly headerMeta?: ReactNode;
  readonly headerActions?: ReactNode;
  /** 叠在画布顶缘的横幅，不参与布局，避免把居中首屏往下挤 */
  readonly topCallout?: ReactNode;
  /** 空会话时的居中首屏舞台（自行承载居中输入区与任务建议，避免与底部输入区重复） */
  readonly emptyCanvas: ReactNode;
  readonly hasMessages: boolean;
  /**
   * 消息流节点（由内部 WorkbenchMessageStream 独占滚动、粘底与 760px 阅读列，
   * 且由 A2UISurfaceRenderer 按每张 Surface 独立挂载 LiquidActionProvider）
   */
  readonly messageStream: ReactNode;
  /** 仅在有消息态渲染于底部的输入区节点（如 WorkbenchComposer / AiChatComposer） */
  readonly composer: ReactNode;
  /** 归档/冻结/只读/OAuth 回退等输入区上方提示节点（仅在有消息态展示） */
  readonly composerNotice?: ReactNode;
  readonly readonlyNotice?: string | null;
  /** 隐藏内部 WorkbenchHeader（当宿主已将标题栏与控制按钮融合到外部壳层顶栏时使用） */
  readonly hideHeader?: boolean;
  /** 壳层顶栏已承接总管家标题时，对话态改由画布标题栏展示会话名与选项 */
  readonly canvasBar?: ReactNode;
  readonly className?: string;
}

/**
 * 跨 Agent 原生一体化对话视图布局壳：
 * - 统一复用 WorkbenchLayout（保留极光光斑层），有 sidebar 时展示双栏，无 sidebar 时自动退化为单轴画布
 * - 不在最外层叠套 overflow-y-auto，避免破坏 WorkbenchMessageStream 粘底与「回到最新」
 * - 不在最外层重复包裹 LiquidActionProvider，保持 A2UISurfaceRenderer 的 Surface 级安全隔离
 */
export function AgentConversationCanvas(props: AgentConversationCanvasProps) {
  const title = props.headerTitle ?? props.identity.name;

  return (
    <WorkbenchLayout
      sidebar={props.sidebar}
      sidebarOpen={Boolean(props.sidebar && props.sidebarOpen)}
      onToggleSidebar={props.onToggleSidebar}
      className={props.className}
    >
      {props.hideHeader ? props.canvasBar : (
        <WorkbenchHeader
          leading={props.headerLeading}
          agentCode={props.identity.agentCode}
          title={title}
          meta={props.headerMeta}
          actions={props.headerActions}
        />
      )}
      {props.topCallout ? (
        <div className="mx-auto w-full max-w-[760px] shrink-0 px-4 pt-2">
          {props.topCallout}
        </div>
      ) : null}

      {props.hasMessages ? (
        <>
          {props.messageStream}
          <div className="mx-auto w-full max-w-[760px] shrink-0 space-y-2 px-4 pb-4 pt-2">
            {props.readonlyNotice ? (
              <InlineCallout tone="warn">{props.readonlyNotice}</InlineCallout>
            ) : null}
            {props.composerNotice}
            {props.composer}
            <small className="workbench-ai-disclaimer">内容由 AI 生成，请核实重要信息</small>
          </div>
        </>
      ) : (
        props.emptyCanvas
      )}
    </WorkbenchLayout>
  );
}
