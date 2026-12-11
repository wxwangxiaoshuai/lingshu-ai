import type { AgentThinkingMode, FileId } from '@lingshu/shared';
import {
  Button,
  InlineCallout,
  IntentComposerShell,
  LocalFilePicker,
  StatusBadge,
  Text,
  Textarea,
  toast,
} from '@lingshu/ui';
import { Brain, Send, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { AgentSkillItemDto } from '../../api/agent-api';
import { fileApi } from '../../api/file-api';
import { MAX_CHAT_ATTACHMENTS, validateChatAttachmentFile } from './workbench-rules';

export interface UploadedAttachmentItem {
  readonly fileId: FileId;
  readonly fileName: string;
  readonly mimeType: string;
}

export interface WorkbenchComposerProps {
  readonly value: string;
  readonly onChange: (val: string) => void;
  readonly selectedSkills: readonly AgentSkillItemDto[];
  readonly onAddSkill: (skill: AgentSkillItemDto) => void;
  readonly onRemoveSkill: (skillCode: string) => void;
  readonly availableSkills: readonly AgentSkillItemDto[];
  readonly attachments: readonly UploadedAttachmentItem[];
  readonly onAddAttachment: (att: UploadedAttachmentItem) => void;
  readonly onRemoveAttachment: (fileId: FileId) => void;
  readonly thinkingMode: AgentThinkingMode;
  readonly onToggleThinkingMode: () => void;
  readonly isStreaming: boolean;
  readonly disabledReason?: string | null;
  readonly sending: boolean;
  /** 预留 968 连接器快选扩展槽位（零改动挂接） */
  readonly connectorLeadingSlot?: ReactNode;
  /** 仅当用户显式固定或屏蔽连接器时展示的紧凑范围胶囊 */
  readonly connectorScopeCapsule?: { readonly label: string; readonly onReset: () => void } | null;
  readonly onSend: () => Promise<void>;
  readonly onStop: () => Promise<void>;
}

/** 一体化意图组装器：/技能菜单、拖拽/粘贴/选文件直传前置校验、深度思考切换与 968 连接器扩展位 */
export function WorkbenchComposer(props: WorkbenchComposerProps) {
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const slashMatch = /(?:^|\s)\/([^\s/]*)$/.exec(props.value);
  const slashQuery = slashMatch ? (slashMatch[1] ?? '').toLowerCase() : null;

  const matchedSkills = useMemo(() => {
    if (slashQuery === null) return [];
    const selectedSet = new Set(props.selectedSkills.map((s) => s.skillCode));
    return props.availableSkills
      .filter((s) => !selectedSet.has(s.skillCode))
      .filter(
        (s) =>
          !slashQuery ||
          s.title.toLowerCase().includes(slashQuery) ||
          s.skillCode.toLowerCase().includes(slashQuery),
      )
      .slice(0, 6);
  }, [props.availableSkills, props.selectedSkills, slashQuery]);

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  async function uploadFiles(files: readonly File[]) {
    if (props.disabledReason) return;
    let curCount = props.attachments.length;
    setUploading(true);
    try {
      for (const file of files) {
        const check = validateChatAttachmentFile(file, curCount);
        if (!check.ok) {
          toast.warning(check.reason);
          continue;
        }
        const idempotencyKey = `chat_att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const presign = await fileApi.presign({
          bizDomain: 'agent',
          bizScene: 'chat_attachment',
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          declaredSizeBytes: file.size,
          idempotencyKey,
        });
        if (presign.uploadUrl) {
          const putRes = await fetch(presign.uploadUrl, {
            method: presign.method ?? 'PUT',
            headers: presign.headers ?? { 'content-type': file.type || 'application/octet-stream' },
            body: file,
          });
          if (!putRes.ok) {
            throw new Error(`上传「${file.name}」失败`);
          }
          await fileApi.confirm(presign.fileId);
        }
        props.onAddAttachment({
          fileId: presign.fileId as FileId,
          fileName: file.name,
          mimeType: file.type,
        });
        curCount += 1;
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '附件上传失败，请重试');
    } finally {
      setUploading(false);
    }
  }

  function pickSkill(skill: AgentSkillItemDto) {
    props.onAddSkill(skill);
    props.onChange(props.value.replace(/(?:^|\s)\/[^\s/]*$/, (m) => (m.startsWith(' ') ? ' ' : '')));
    textareaRef.current?.focus();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // 中文等输入法组字阶段禁止触发回车发送或斜杠菜单确认
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    if (matchedSkills.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % matchedSkills.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + matchedSkills.length) % matchedSkills.length);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const picked = matchedSkills[slashIndex];
        if (picked) pickSkill(picked);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        props.onChange(props.value.replace(/\/[^\s/]*$/, ''));
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!props.sending && !uploading && props.value.trim()) {
        void props.onSend();
      }
    }
  }

  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length > 0) {
      e.preventDefault();
      void uploadFiles(files);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) {
      void uploadFiles(files);
    }
  }

  if (props.disabledReason) {
    return <InlineCallout tone="info">{props.disabledReason}</InlineCallout>;
  }

  const capsules = [
    ...(props.connectorScopeCapsule
      ? [
          {
            id: 'connector_scope_override',
            label: props.connectorScopeCapsule.label,
            kind: 'connector' as const,
            onRemove: props.connectorScopeCapsule.onReset,
          },
        ]
      : []),
    ...props.selectedSkills.map((s) => ({
      id: `skill_${s.skillCode}`,
      label: `/${s.title}`,
      kind: 'skill' as const,
      onRemove: () => props.onRemoveSkill(s.skillCode),
    })),
    ...props.attachments.map((a) => ({
      id: `file_${a.fileId}`,
      label: a.fileName,
      kind: 'file' as const,
      onRemove: () => props.onRemoveAttachment(a.fileId),
    })),
  ];

  return (
    <IntentComposerShell
      capsules={capsules}
      dragging={dragging}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
      slashMenu={
        matchedSkills.length > 0 ? (
          <div role="listbox" aria-label="选择技能" className="space-y-1">
            {matchedSkills.map((skill, idx) => (
              <Button
                key={skill.skillCode}
                type="button"
                role="option"
                aria-selected={idx === slashIndex}
                variant={idx === slashIndex ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => pickSkill(skill)}
                className="w-full justify-between"
              >
                <span className="truncate">{skill.title}</span>
                <StatusBadge tone={skill.scope === 'TENANT' ? 'green' : 'blue'}>
                  {skill.scope === 'TENANT' ? '企业技能' : '官方'}
                </StatusBadge>
              </Button>
            ))}
          </div>
        ) : null
      }
      inputSlot={
        <Textarea
          ref={textareaRef}
          aria-label="输入经营目标"
          rows={3}
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder="说出您的经营目标，输入 / 可唤起专业技能…"
          className="border-0 bg-transparent px-1 py-1 shadow-none focus:border-transparent focus:ring-0"
        />
      }
      leadingSlot={
        <>
          <LocalFilePicker
            variant="toolbar"
            accept={['image/jpeg', 'image/png', 'image/webp', '.pdf', '.docx', '.xlsx', '.csv', '.md', '.txt']}
            maxSizeBytes={20 * 1024 * 1024}
            disabled={uploading || props.attachments.length >= MAX_CHAT_ATTACHMENTS}
            label={uploading ? '上传中…' : '附件'}
            onSelect={(file) => void uploadFiles([file])}
            onReject={(reason) => toast.warning(reason)}
          />
          {props.connectorLeadingSlot}
          <Button
            type="button"
            variant={props.thinkingMode === 'DEEP' ? 'secondary' : 'ghost'}
            size="sm"
            onClick={props.onToggleThinkingMode}
            aria-pressed={props.thinkingMode === 'DEEP'}
          >
            <Brain className="h-3.5 w-3.5" aria-hidden="true" />
            深度思考
          </Button>
        </>
      }
      trailingSlot={
        props.isStreaming ? (
          <Button type="button" variant="danger" size="sm" onClick={() => void props.onStop()}>
            <Square className="h-3.5 w-3.5" aria-hidden="true" />
            停止生成
          </Button>
        ) : (
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={props.sending || uploading || !props.value.trim()}
            onClick={() => void props.onSend()}
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            {props.sending ? '发送中…' : '发送'}
          </Button>
        )
      }
      footerNotice={
        <Text size="label" tone="subtle">
          Enter 发送 · Shift+Enter 换行 · 可拖拽或粘贴附件
        </Text>
      }
    />
  );
}
