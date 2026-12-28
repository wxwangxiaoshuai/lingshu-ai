import type { AgentTurnId, QueuedTurnViewDto } from '@lingshu/shared';
import { AlertTriangle, ChevronDown, ChevronUp, CornerUpRight, Images, ListOrdered, Paperclip, Pencil } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';

export interface WorkbenchQueueStripProps {
  readonly items: readonly QueuedTurnViewDto[];
  readonly busyTurnId?: AgentTurnId | null;
  readonly readonlyMode?: boolean;
  /** 融入输入胶囊时去掉外框，队列贴在输入框上方 */
  readonly embedded?: boolean;
  /** 会话空闲但排队消息长时间未被后台认领时的异常提示 */
  readonly stalledNotice?: string | null;
  /** 当前会话存在活跃轮次时，允许把纯文字排队消息补充到当前任务 */
  readonly hasActiveRun?: boolean;
  /** 正在主输入框中编辑的排队消息 */
  readonly editingTurnId?: AgentTurnId | null;
  readonly onEdit?: (turnId: AgentTurnId) => void;
  readonly onCancelEdit?: () => void;
  readonly onWithdraw?: (turnId: AgentTurnId) => Promise<void> | void;
  readonly onSteer?: (turnId: AgentTurnId, text: string) => Promise<void> | void;
  readonly className?: string;
}

const DEFAULT_VISIBLE_COUNT = 2;

/**
 * 工作台排队队列：展示在输入框上方。
 * 编辑回填主输入框，不在队列行内再开输入框；支持撤回与补充到当前任务。
 */
export function WorkbenchQueueStrip({
  items,
  busyTurnId = null,
  readonlyMode = false,
  embedded = false,
  stalledNotice = null,
  hasActiveRun = false,
  editingTurnId = null,
  onEdit,
  onCancelEdit,
  onWithdraw,
  onSteer,
  className,
}: WorkbenchQueueStripProps) {
  const [expanded, setExpanded] = useState(false);
  const [activeOp, setActiveOp] = useState<{
    readonly turnId: AgentTurnId;
    readonly kind: 'withdraw' | 'steer';
  } | null>(null);

  if (items.length === 0) return null;

  const hasOverflow = items.length > DEFAULT_VISIBLE_COUNT && !editingTurnId;
  const visibleItems = expanded || editingTurnId ? items : items.slice(0, DEFAULT_VISIBLE_COUNT);
  const editingIndex = editingTurnId ? items.findIndex((item) => item.turnId === editingTurnId) : -1;

  async function handleWithdraw(turnId: AgentTurnId) {
    if (!onWithdraw) return;
    setActiveOp({ turnId, kind: 'withdraw' });
    try {
      await onWithdraw(turnId);
    } finally {
      setActiveOp(null);
    }
  }

  async function handleSteer(turnId: AgentTurnId, text: string) {
    if (!onSteer) return;
    setActiveOp({ turnId, kind: 'steer' });
    try {
      await onSteer(turnId, text);
    } finally {
      setActiveOp(null);
    }
  }

  return (
    <div className={cn('workbench-queue-strip', embedded && 'workbench-queue-strip-embedded', className)}>
      <div className="workbench-queue-header">
        <div className={cn('workbench-queue-label', stalledNotice && 'workbench-queue-label-warn')}>
          {stalledNotice ? (
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ListOrdered className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>
            {stalledNotice ? '任务执行服务暂未响应 · ' : '排队中 · '}
            <span className="font-mono tabular-nums">{items.length}</span> 条
          </span>
        </div>
        {hasOverflow ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? (
              <>
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                <span>收起</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                <span>展开全部</span>
              </>
            )}
          </Button>
        ) : null}
      </div>

      {stalledNotice ? (
        <div role="alert" className="workbench-queue-stalled">
          {stalledNotice}
        </div>
      ) : null}

      <ol className="workbench-queue-list" aria-label="待发送消息">
        {visibleItems.map((item, idx) => {
          const isEditing = editingTurnId === item.turnId;
          const isBusy = busyTurnId === item.turnId || activeOp?.turnId === item.turnId;
          const isWithdrawing = isBusy && activeOp?.kind === 'withdraw';
          const isSteering = isBusy && activeOp?.kind === 'steer';
          const assetCount = item.selectedAssetCount ?? 0;
          const steerBlocked = item.fileCount > 0 || assetCount > 0 || !item.text.trim();
          return (
            <li
              key={item.turnId}
              className={cn('workbench-queue-line', isEditing && 'workbench-queue-line-editing')}
              aria-current={isEditing ? 'true' : undefined}
            >
              <span className="workbench-queue-index" aria-hidden="true">
                {idx + 1}
              </span>
              <div className="workbench-queue-text">
                <span className="truncate">{item.text || (assetCount > 0 ? '（企业素材消息）' : '（附件消息）')}</span>
                {item.fileCount > 0 ? (
                  <span className="workbench-queue-files">
                    <Paperclip className="h-3 w-3" aria-hidden="true" />
                    {item.fileCount}
                  </span>
                ) : null}
                {assetCount > 0 ? (
                  <span className="workbench-queue-files" title={`已选 ${assetCount} 项企业素材`}>
                    <Images className="h-3 w-3" aria-hidden="true" />
                    {assetCount}
                  </span>
                ) : null}
              </div>
              {isEditing ? (
                <span className="workbench-queue-editing-label">
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  正在编辑
                </span>
              ) : !readonlyMode ? (
                <div className="workbench-queue-actions">
                  {item.editable && onEdit ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isBusy || Boolean(editingTurnId)}
                      onClick={() => onEdit(item.turnId)}
                    >
                      编辑
                    </Button>
                  ) : null}
                  {onWithdraw ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      loading={isWithdrawing}
                      disabled={isBusy}
                      onClick={() => void handleWithdraw(item.turnId)}
                    >
                      撤回
                    </Button>
                  ) : null}
                  {hasActiveRun && onSteer ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="workbench-queue-to-current"
                      loading={isSteering}
                      disabled={isBusy || Boolean(editingTurnId) || steerBlocked}
                      title={
                        assetCount > 0
                          ? '含素材的消息不支持插入补充，将按顺序执行'
                          : item.fileCount > 0
                            ? '仅文字可补充，含附件的消息将保留在队列中'
                            : '补充到当前正在执行的任务'
                      }
                      onClick={() => void handleSteer(item.turnId, item.text)}
                    >
                      <CornerUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                      补充到当前任务
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      {editingIndex >= 0 ? (
        <div className="workbench-queue-edit-notice" role="status">
          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
          <span>编辑第 {editingIndex + 1} 条排队消息</span>
          {onCancelEdit ? (
            <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={onCancelEdit}>
              取消
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
