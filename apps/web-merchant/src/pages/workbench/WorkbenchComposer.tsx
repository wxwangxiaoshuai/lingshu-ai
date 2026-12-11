import type { AgentThinkingMode, FileId } from '@lingshu/shared';
import {
  AiChatComposer,
  Button,
  InlineCallout,
  LocalFilePicker,
  StatusBadge,
  Text,
  toast,
  type AiChatComposerCapsule,
  type AiChatComposerHandle,
} from '@lingshu/ui';
import { Brain } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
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
  /** 技能列表加载失败标志：/ 菜单据此给出可感知空态而非静默不弹 */
  readonly skillsLoadError?: boolean;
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

/** 商家工作台业务输入装配器：基于通用 AiChatComposer 挂接 /技能菜单、直传附件、连接器快选与深度思考 */
export function WorkbenchComposer(props: WorkbenchComposerProps) {
  const [uploading, setUploading] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const composerRef = useRef<AiChatComposerHandle | null>(null);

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
    composerRef.current?.focus();
  }

  function handleSlashKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (matchedSkills.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSlashIndex((i) => (i + 1) % matchedSkills.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSlashIndex((i) => (i - 1 + matchedSkills.length) % matchedSkills.length);
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const picked = matchedSkills[slashIndex];
      if (picked) pickSkill(picked);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      props.onChange(props.value.replace(/\/[^\s/]*$/, ''));
    }
  }

  if (props.disabledReason) {
    return <InlineCallout tone="info">{props.disabledReason}</InlineCallout>;
  }

  const capsules: AiChatComposerCapsule[] = [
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
    <AiChatComposer
      composerRef={composerRef}
      ariaLabel="输入经营目标"
      placeholder="描述你想推进的经营目标，输入 / 唤起专业技能…"
      value={props.value}
      onChange={props.onChange}
      onSend={props.onSend}
      onStop={props.onStop}
      isStreaming={props.isStreaming}
      sending={props.sending}
      sendDisabled={uploading}
      capsules={capsules}
      onKeyDown={handleSlashKeyDown}
      onPasteFiles={(files) => void uploadFiles(files)}
      onDropFiles={(files) => void uploadFiles(files)}
      slashMenu={
        slashQuery !== null ? (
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
          ) : (
            <div className="px-2 py-3 text-center">
              <Text size="label" tone="muted">
                {props.skillsLoadError ? '技能列表加载失败，请稍后重试' : '没有匹配的技能'}
              </Text>
            </div>
          )
        ) : null
      }
      leadingTools={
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
    />
  );
}
