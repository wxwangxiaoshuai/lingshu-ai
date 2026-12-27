import type { AgentTurnId, QueuedTurnViewDto } from '@lingshu/shared';
import { AlertTriangle, ChevronDown, ChevronUp, CornerUpRight, ListOrdered, Paperclip } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { Button } from '../button.js';
import { TextInput } from '../form-field.js';
import { cn } from '../utils/cn.js';

export interface WorkbenchQueueStripProps {
  readonly items: readonly QueuedTurnViewDto[];
  readonly busyTurnId?: AgentTurnId | null;
  readonly readonlyMode?: boolean;
  /** FR-19：融入纯白一体输入胶囊时去掉灰底与外框，对齐 workbench-liquid.html .queue-strip */
  readonly embedded?: boolean;
  /** 当会话空闲但排队消息长时间未被后台执行服务认领时展示明确异常提示，避免误导用户以为在正常排队 */
  readonly stalledNotice?: string | null;
  /** 当前会话存在活跃轮次时，允许将纯文字排队消息一键补充到当前任务（双发裁决） */
  readonly hasActiveRun?: boolean;
  readonly onEdit?: (turnId: AgentTurnId, nextText: string) => Promise<void> | void;
  readonly onWithdraw?: (turnId: AgentTurnId) => Promise<void> | void;
  readonly onSteer?: (turnId: AgentTurnId, text: string) => Promise<void> | void;
  readonly className?: string;
}

const DEFAULT_VISIBLE_COUNT = 2;

/**
 * 工作台排队队列条（严格对齐 PRD COPY-10）：
 * - 空队列返回 null；
 * - 默认最多展示 2 条，超过时支持折叠/展开；
 * - 支持原地行内编辑（Enter 保存 / Esc 取消）与撤回，不弹抽屉或弹窗。
 */
export function WorkbenchQueueStrip({
  items,
  busyTurnId = null,
  readonlyMode = false,
  embedded = false,
  stalledNotice = null,
  hasActiveRun = false,
  onEdit,
  onWithdraw,
  onSteer,
  className,
}: WorkbenchQueueStripProps) {
  const [expanded, setExpanded] = useState(false);
  const [editingTurnId, setEditingTurnId] = useState<AgentTurnId | null>(null);
  const [draftText, setDraftText] = useState('');
  const [activeOp, setActiveOp] = useState<{
    readonly turnId: AgentTurnId;
    readonly kind: 'edit' | 'withdraw' | 'steer';
  } | null>(null);

  if (items.length === 0) return null;

  const hasOverflow = items.length > DEFAULT_VISIBLE_COUNT;
  const visibleItems = expanded ? items : items.slice(0, DEFAULT_VISIBLE_COUNT);

  function startEdit(item: QueuedTurnViewDto) {
    setEditingTurnId(item.turnId);
    setDraftText(item.text);
  }

  function cancelEdit() {
    setEditingTurnId(null);
    setDraftText('');
  }

  async function commitEdit(turnId: AgentTurnId) {
    const trimmed = draftText.trim();
    if (!trimmed || !onEdit) return;
    setActiveOp({ turnId, kind: 'edit' });
    try {
      await onEdit(turnId, trimmed);
    } finally {
      setActiveOp(null);
      setEditingTurnId(null);
      setDraftText('');
    }
  }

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

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>, turnId: AgentTurnId) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void commitEdit(turnId);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelEdit();
    }
  }

  return (
    <div
      className={cn(
        embedded
          ? 'bg-transparent px-0 py-0.5 text-label'
          : 'rounded-lg border border-hairline bg-surface-subtle/50 px-3 py-2 text-label',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div
          className={cn(
            'flex items-center gap-1.5 text-label font-medium',
            stalledNotice ? 'text-warning' : 'text-content-muted',
          )}
        >
          {stalledNotice ? (
            <AlertTriangle className="h-3.5 w-3.5 text-hue-orange" aria-hidden="true" />
          ) : (
            <ListOrdered className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
          )}
          <span>
            {stalledNotice ? '任务执行服务暂未响应 · ' : '排队中 · '}
            <span
              className={cn(
                'font-mono tabular-nums',
                stalledNotice ? 'text-warning' : 'text-content',
              )}
            >
              {items.length}
            </span>{' '}
            条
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
        <div
          role="alert"
          className="mt-1.5 rounded-md border border-hue-orange/30 bg-warning-subtle px-2.5 py-1.5 text-label text-warning"
        >
          {stalledNotice}
        </div>
      ) : null}

      <ul className="mt-1.5 space-y-1">
        {visibleItems.map((item, idx) => {
          const isEditing = editingTurnId === item.turnId;
          const isBusy = busyTurnId === item.turnId || activeOp?.turnId === item.turnId;
          const isWithdrawing = isBusy && activeOp?.kind === 'withdraw';
          const isSteering = isBusy && activeOp?.kind === 'steer';
          const isSavingEdit = isBusy && activeOp?.kind === 'edit';
          return (
            <li
              key={item.turnId}
              className={cn(
                'flex items-center justify-between gap-2',
                embedded
                  ? 'py-1'
                  : 'rounded-md border border-hairline bg-surface px-2.5 py-1.5',
              )}
            >
              {embedded && !isEditing ? (
                <span className="shrink-0 rounded-full bg-surface-selected px-2 py-0.5 text-label font-medium text-brand-action tabular-nums">
                  排队 #{idx + 1}
                </span>
              ) : null}
              {isEditing ? (
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <TextInput
                    name="queuedTurnText"
                    autoComplete="off"
                    aria-label="编辑排队消息"
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    onKeyDown={(e) => handleKeyDown(e, item.turnId)}
                    disabled={isBusy}
                    autoFocus
                  />
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={isSavingEdit}
                    disabled={!draftText.trim() || isBusy}
                    onClick={() => void commitEdit(item.turnId)}
                  >
                    保存
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isBusy}
                    onClick={cancelEdit}
                  >
                    取消
                  </Button>
                </div>
              ) : (
                <>
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="truncate text-body text-content">{item.text || '（附件消息）'}</span>
                    {item.fileCount > 0 ? (
                      <span className="inline-flex shrink-0 items-center gap-0.5 font-mono text-label text-content-subtle tabular-nums">
                        <Paperclip className="h-3 w-3" aria-hidden="true" />
                        {item.fileCount}
                      </span>
                    ) : null}
                  </div>
                  {!readonlyMode ? (
                    <div className="flex shrink-0 items-center gap-1">
                      {item.editable && onEdit ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => startEdit(item)}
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
                          variant="secondary"
                          size="sm"
                          loading={isSteering}
                          disabled={isBusy || item.fileCount > 0 || !item.text.trim()}
                          title={
                            item.fileCount > 0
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
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
