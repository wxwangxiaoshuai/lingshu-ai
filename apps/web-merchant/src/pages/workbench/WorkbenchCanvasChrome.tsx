import type { AgentSessionDto, AgentSessionStatus, AgentSessionVisibility, SessionId } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Modal,
  Text,
  TextInput,
  WorkbenchCanvasBar,
  type WorkbenchCanvasPlanPill,
} from '@lingshu/ui';
import { useState } from 'react';
import type { MerchantRole } from '../../session/merchant-session';
import { getSessionVisibilityOptions } from './workbench-rules';

export interface WorkbenchCanvasChromeProps {
  readonly session: AgentSessionDto | null;
  readonly railOpen: boolean;
  readonly role: MerchantRole;
  readonly isSingleStore: boolean;
  readonly onToggleRail: () => void;
  readonly onCreateNew: () => void;
  readonly onRename: (id: SessionId, title: string) => Promise<void>;
  readonly onChangeVisibility: (id: SessionId, scope: AgentSessionVisibility) => Promise<void>;
  readonly onArchiveToggle: (id: SessionId, nextStatus: AgentSessionStatus) => Promise<void>;
  readonly onDelete: (id: SessionId) => Promise<void>;
  readonly activePlanPill?: WorkbenchCanvasPlanPill | null;
}

/** 总管家对话画布标题栏：会话名、只读标记与会话选项（重命名/归档/可见范围/删除） */
export function WorkbenchCanvasChrome(props: WorkbenchCanvasChromeProps) {
  const [renaming, setRenaming] = useState(false);
  const [renameText, setRenameText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const session = props.session;
  const canManage = Boolean(session && session.canWrite !== false);
  const visibilityOptions = getSessionVisibilityOptions({
    role: props.role,
    isSingleStore: props.isSingleStore,
  });

  async function confirmRename() {
    if (!session || !renameText.trim()) return;
    setBusy(true);
    try {
      await props.onRename(session.id, renameText.trim());
      setRenaming(false);
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!session) return;
    setBusy(true);
    try {
      await props.onDelete(session.id);
      setDeleting(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <WorkbenchCanvasBar
        title={session?.title}
        readonly={Boolean(session && session.canWrite === false)}
        railOpen={props.railOpen}
        onToggleRail={props.onToggleRail}
        onCreateNew={props.onCreateNew}
        activePlanPill={props.activePlanPill}
        menu={
          canManage && session
            ? {
                archived: session.status === 'ARCHIVED',
                running: Boolean(session.hasActiveRun),
                visibility: session.visibilityScope,
                options: visibilityOptions,
                onVisibility: (scope) => void props.onChangeVisibility(session.id, scope),
                onRename: () => {
                  setRenameText(session.title);
                  setRenaming(true);
                },
                onArchive: () =>
                  void props.onArchiveToggle(
                    session.id,
                    session.status === 'ARCHIVED' ? 'ACTIVE' : 'ARCHIVED',
                  ),
                onDelete: () => setDeleting(true),
              }
            : undefined
        }
      />
      <Modal
        open={renaming}
        onOpenChange={(open) => {
          if (!open) setRenaming(false);
        }}
        title="重命名对话"
        size="md"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setRenaming(false)}>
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
            name="sessionTitle"
            autoComplete="off"
            value={renameText}
            maxLength={100}
            onChange={(e) => setRenameText(e.target.value)}
          />
        </div>
      </Modal>
      <AlertDialog
        open={deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(false);
        }}
        title="删除这条对话？"
        description={`删除后「${session?.title ?? ''}」将从历史列表中移除，无法再继续对话。`}
        confirmLabel="确认删除"
        tone="danger"
        loading={busy}
        onConfirm={() => void confirmDelete()}
      />
    </>
  );
}
