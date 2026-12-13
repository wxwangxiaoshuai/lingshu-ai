import type { AgentTurnId, QueuedTurnViewDto } from '@lingshu/shared';
import { ChevronDown, ChevronUp, ListOrdered, Paperclip } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { Button } from '../button.js';
import { TextInput } from '../form-field.js';
import { cn } from '../utils/cn.js';

export interface WorkbenchQueueStripProps {
  readonly items: readonly QueuedTurnViewDto[];
  readonly busyTurnId?: AgentTurnId | null;
  readonly readonlyMode?: boolean;
  readonly onEdit?: (turnId: AgentTurnId, nextText: string) => Promise<void> | void;
  readonly onWithdraw?: (turnId: AgentTurnId) => Promise<void> | void;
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
  onEdit,
  onWithdraw,
  className,
}: WorkbenchQueueStripProps) {
  const [expanded, setExpanded] = useState(false);
  const [editingTurnId, setEditingTurnId] = useState<AgentTurnId | null>(null);
  const [draftText, setDraftText] = useState('');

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
    try {
      await onEdit(turnId, trimmed);
    } finally {
      setEditingTurnId(null);
      setDraftText('');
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
        'rounded-lg border border-hairline bg-surface-subtle/50 px-3 py-2 text-label',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-caption font-medium text-content-muted">
          <ListOrdered className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
          <span>
            排队中 · <span className="font-mono tabular-nums text-content">{items.length}</span> 条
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

      <ul className="mt-1.5 space-y-1.5">
        {visibleItems.map((item) => {
          const isEditing = editingTurnId === item.turnId;
          const isBusy = busyTurnId === item.turnId;
          return (
            <li
              key={item.turnId}
              className="flex items-center justify-between gap-2 rounded-md border border-hairline bg-surface px-2.5 py-1.5"
            >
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
                    loading={isBusy}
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
                      <span className="inline-flex shrink-0 items-center gap-0.5 font-mono text-caption text-content-subtle tabular-nums">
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
                          loading={isBusy}
                          disabled={isBusy}
                          onClick={() => void onWithdraw(item.turnId)}
                        >
                          撤回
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
