import type { AgentSessionDto, AgentSessionStatus, AgentSessionVisibility, SessionId } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Modal,
  SegmentedControl,
  SessionListItem,
  StatusBadge,
  Text,
  TextInput,
  TooltipProvider,
} from '@lingshu/ui';
import { Bell, PanelLeftClose, Search, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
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
  /** 左侧置顶固定「管家播报」收件箱入口状态与未读数（UI-01） */
  readonly broadcastSelected?: boolean;
  readonly broadcastUnreadCount?: number;
  readonly onSelectBroadcast?: () => void;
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
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // FR-19：支持 ⌘K / Ctrl+K 快捷键聚焦历史对话搜索框
  useEffect(() => {
    const onGlobalKeyDown = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, []);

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
    <div className="flex h-full flex-col gap-2 p-3">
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
      <div className="flex shrink-0 items-center gap-2">
        <Button type="button" variant="rail" size="md" onClick={props.onCreateNew}>
          <Sparkles aria-hidden="true" />
          新会话
        </Button>
        {props.onCollapse ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="收起会话列表"
            title="收起会话列表"
            onClick={props.onCollapse}
            className="max-sm:hidden"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {props.onSelectBroadcast ? (
        <Button
          type="button"
          variant={props.broadcastSelected ? 'secondary' : 'ghost'}
          size="md"
          aria-current={props.broadcastSelected ? 'page' : undefined}
          onClick={() => {
            props.onSelectBroadcast?.();
            if (
              typeof window.matchMedia === 'function' &&
              window.matchMedia('(max-width: 639px)').matches
            ) {
              props.onCollapse?.();
            }
          }}
          className="w-full justify-between"
        >
          <span className="flex items-center gap-2">
            <Bell className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>管家播报</span>
          </span>
          {props.broadcastUnreadCount && props.broadcastUnreadCount > 0 ? (
            <StatusBadge tone="blue">
              {props.broadcastUnreadCount > 99 ? '99+' : props.broadcastUnreadCount}
            </StatusBadge>
          ) : null}
        </Button>
      ) : null}

      <TextInput
        ref={searchInputRef}
        aria-label="搜索历史会话"
        autoComplete="off"
        spellCheck={false}
        prefixIcon={<Search className="size-4" />}
        controlSize="md"
        className="workbench-rail-find"
        placeholder="搜索会话"
        suffix={<kbd className="workbench-kbd">⌘ K</kbd>}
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

      <TooltipProvider delayDuration={350}>
        <div className="mt-0.5 flex-1 space-y-1 overflow-y-auto">
          {props.sessions.length === 0 && !props.loading ? (
            <div className="px-2 pt-10 text-center">
              <Text as="p" size="label" tone="subtle">
                新会话会显示在这里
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
                showTooltip
                onSelect={() => props.onSelectSession(session.id)}
              menu={canManage ? {
                visibility: session.visibilityScope,
                options: visibilityOptions,
                onVisibility: (scope) => void props.onChangeVisibility(session.id, scope),
                onRename: () => {
                  setRenamingSession(session);
                  setRenameText(session.title);
                },
                onArchive: () => void props.onArchiveToggle(
                  session.id, session.status === 'ARCHIVED' ? 'ACTIVE' : 'ARCHIVED',
                ),
                onDelete: () => setDeletingSession(session),
              } : undefined}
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
              {props.loading ? '加载中…' : '加载更多历史会话'}
            </Button>
          </div>
        ) : null}
        </div>
      </TooltipProvider>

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
