import type { AgentSessionDto, AgentSessionStatus, AgentSessionVisibility, SessionId } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Modal,
  SegmentedControl,
  SessionListItem,
  Text,
  TextInput,
} from '@lingshu/ui';
import { Archive, MessageSquarePlus, MoreHorizontal, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { MerchantRole } from '../../session/merchant-session';
import { buildSessionListSubtitle, getSessionVisibilityOptions } from './workbench-rules';

export interface WorkbenchSidebarPanelProps {
  readonly sessions: readonly AgentSessionDto[];
  readonly activeSessionId: SessionId | null;
  readonly unreadSessionIds: ReadonlySet<string>;
  readonly loading: boolean;
  readonly hasMore: boolean;
  readonly statusFilter: 'ALL' | 'ACTIVE' | 'ARCHIVED';
  readonly keyword: string;
  readonly role: MerchantRole;
  readonly isSingleStore: boolean;
  /** 页头当前数字员工称呼；单店列表副标题避免与页头重复 */
  readonly pageAgentLabel?: string;
  readonly onKeywordChange: (val: string) => void;
  readonly onStatusFilterChange: (val: 'ALL' | 'ACTIVE' | 'ARCHIVED') => void;
  readonly onCreateNew: () => void;
  /** 窄屏轨道展开时，返回对话并收起轨道 */
  readonly onCollapse?: () => void;
  readonly onSelectSession: (id: SessionId) => void;
  readonly onLoadMore: () => void;
  readonly onRename: (id: SessionId, title: string) => Promise<void>;
  readonly onChangeVisibility: (id: SessionId, scope: AgentSessionVisibility) => Promise<void>;
  readonly onArchiveToggle: (id: SessionId, nextStatus: AgentSessionStatus) => Promise<void>;
  readonly onDelete: (id: SessionId) => Promise<void>;
}

/** 左侧多任务会话轨道（搜索、筛选、游标分页、重命名弹窗、单多店可见性切换与删除确认） */
export function WorkbenchSidebarPanel(props: WorkbenchSidebarPanelProps) {
  const [renamingSession, setRenamingSession] = useState<AgentSessionDto | null>(null);
  const [renameText, setRenameText] = useState('');
  const [deletingSession, setDeletingSession] = useState<AgentSessionDto | null>(null);
  const [busy, setBusy] = useState(false);

  const visibilityOptions = getSessionVisibilityOptions({
    role: props.role,
    isSingleStore: props.isSingleStore,
  });

  async function confirmRename() {
    if (!renamingSession || !renameText.trim()) return;
    setBusy(true);
    try {
      await props.onRename(renamingSession.id, renameText.trim());
      setRenamingSession(null);
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deletingSession) return;
    setBusy(true);
    try {
      await props.onDelete(deletingSession.id);
      setDeletingSession(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full flex-col gap-2.5 p-3">
      {props.onCollapse ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={props.onCollapse}
          className="justify-start sm:hidden"
        >
          返回对话
        </Button>
      ) : null}
      <Button type="button" variant="rail" size="md" onClick={props.onCreateNew}>
        <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
        新对话
      </Button>

      <TextInput
        aria-label="搜索历史会话"
        placeholder="搜索对话标题…"
        value={props.keyword}
        onChange={(e) => props.onKeywordChange(e.target.value)}
      />

      <SegmentedControl
        aria-label="筛选会话状态"
        variant="text"
        size="sm"
        value={props.statusFilter}
        onValueChange={(val) => props.onStatusFilterChange(val as 'ALL' | 'ACTIVE' | 'ARCHIVED')}
        options={[
          { value: 'ALL', label: '全部' },
          { value: 'ACTIVE', label: '进行中' },
          { value: 'ARCHIVED', label: '已归档' },
        ]}
      />

      <div className="flex-1 space-y-1 overflow-y-auto">
        {props.sessions.length === 0 && !props.loading ? (
          <div className="px-2 pt-10 text-center">
            <Text as="p" size="label" tone="subtle">
              还没有对话，说出第一个目标吧
            </Text>
          </div>
        ) : null}

        {props.sessions.map((session) => {
          const subtitle = buildSessionListSubtitle({
            lastActiveAt: session.lastActiveAt,
            agentName: session.agentName,
            storeName: session.storeName,
            isSingleStore: props.isSingleStore,
            pageAgentLabel: props.pageAgentLabel,
          });
          const canManage = session.canWrite !== false;

          return (
            <SessionListItem
              key={session.id}
              title={session.title}
              subtitle={subtitle || undefined}
              active={session.id === props.activeSessionId}
              hasActiveRun={Boolean(session.hasActiveRun)}
              hasPendingApproval={Boolean(session.hasPendingApproval)}
              unread={props.unreadSessionIds.has(session.id)}
              archived={session.status === 'ARCHIVED'}
              onSelect={() => props.onSelectSession(session.id)}
              actions={
                canManage ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" variant="ghost" size="sm" aria-label={`管理会话 ${session.title}`}>
                        <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onSelect={() => {
                          setRenamingSession(session);
                          setRenameText(session.title);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        重命名
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      {visibilityOptions.map((opt) => (
                        <DropdownMenuItem
                          key={opt.value}
                          onSelect={() => void props.onChangeVisibility(session.id, opt.value)}
                        >
                          {session.visibilityScope === opt.value ? '✓ ' : ''}
                          设为{opt.label}
                        </DropdownMenuItem>
                      ))}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() =>
                          void props.onArchiveToggle(
                            session.id,
                            session.status === 'ARCHIVED' ? 'ACTIVE' : 'ARCHIVED',
                          )
                        }
                      >
                        {session.status === 'ARCHIVED' ? (
                          <>
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            恢复会话
                          </>
                        ) : (
                          <>
                            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                            归档会话
                          </>
                        )}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        tone="danger"
                        disabled={Boolean(session.hasActiveRun)}
                        onSelect={() => setDeletingSession(session)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        删除会话
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null
              }
            />
          );
        })}

        {props.hasMore ? (
          <div className="pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={props.loading}
              onClick={props.onLoadMore}
              className="w-full justify-center"
            >
              {props.loading ? '加载中…' : '加载更多'}
            </Button>
          </div>
        ) : null}
      </div>

      <Modal
        open={Boolean(renamingSession)}
        onOpenChange={(open) => {
          if (!open) setRenamingSession(null);
        }}
        title="重命名对话"
        size="md"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setRenamingSession(null)}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={busy || !renameText.trim()}
              onClick={() => void confirmRename()}
            >
              保存
            </Button>
          </div>
        }
      >
        <div className="space-y-2">
          <Text size="label" tone="muted">
            请输入新的对话标题（最多 100 字）
          </Text>
          <TextInput
            aria-label="新的对话标题"
            value={renameText}
            maxLength={100}
            onChange={(e) => setRenameText(e.target.value)}
          />
        </div>
      </Modal>

      <AlertDialog
        open={Boolean(deletingSession)}
        onOpenChange={(open) => {
          if (!open) setDeletingSession(null);
        }}
        title="删除这条对话？"
        description={`删除后「${deletingSession?.title ?? ''}」将从历史列表中移除，无法再继续对话。`}
        confirmLabel="确认删除"
        tone="danger"
        loading={busy}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
