import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { StoreId } from '@lingshu/shared';
import {
  Button,
  Checkbox,
  FormField,
  Modal,
  StatusBadge,
  Surface,
  Switch,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import {
  scrmGroupsApi,
  type ScrmGroupBroadcastDetailDto,
  type ScrmGroupItemDto,
  type ScrmGroupWelcomeTemplateDto,
} from './scrm-groups.api';

const TARGET_RECEIPT_LABELS: Readonly<Record<string, string>> = {
  QUEUED: '待群主发送',
  DELIVERED: '已送达',
  REJECTED_DAILY_LIMIT: '今日已达每日 1 次上限',
  FAILED: '发送失败',
  SKIPPED: '已自动跳过',
};

export interface ScrmGroupWelcomeModalProps {
  readonly open: boolean;
  readonly editing: ScrmGroupWelcomeTemplateDto | null;
  readonly storeId?: string;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

/** 新建/编辑入群欢迎语弹窗（支持 AI 一键起草） */
export function ScrmGroupWelcomeModal({ open, editing, storeId, onClose, onSaved }: ScrmGroupWelcomeModalProps) {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [aiDrafting, setAiDrafting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? '');
    setText(editing?.contentText ?? '');
  }, [open, editing]);

  const handleAiDraft = async () => {
    setAiDrafting(true);
    try {
      const res = await scrmGroupsApi.aiDraftWelcomeTemplate({
        storeId: (storeId as StoreId | undefined) ?? null,
        sceneHint: name.trim() || '门店客户福利群',
        idempotencyKey: `ui_gw_ai_${Date.now()}`,
      });
      if (!name.trim() && res.title) setName(res.title);
      setText(res.contentText);
      toast.success('AI 已生成合规入群欢迎语，可按需微调');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'AI 起草失败');
    } finally {
      setAiDrafting(false);
    }
  };

  const handleSave = async () => {
    if (!name.trim() || !text.trim()) {
      toast.error('请填写入群欢迎语名称与正文');
      return;
    }
    setSaving(true);
    try {
      await scrmGroupsApi.upsertWelcomeTemplate({
        ...(editing ? { id: editing.id as import('@lingshu/shared').WecomGroupWelcomeTemplateId } : {}),
        storeId: (storeId as StoreId | undefined) ?? null,
        name: name.trim(),
        contentText: text.trim(),
      });
      toast.success('入群欢迎语素材已保存并同步至企微');
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存入群欢迎语失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={editing ? '编辑入群欢迎语素材' : '新建入群欢迎语素材'}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button variant="primary" loading={saving} onClick={() => void handleSave()}>
            保存并同步企微
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <Text size="label" tone="muted">自动同步至企业微信入群欢迎语素材库</Text>
          <Button variant="primary" size="sm" loading={aiDrafting} onClick={() => void handleAiDraft()}>
            <Sparkles className="size-3.5" />
            AI 一键起草
          </Button>
        </div>
        <FormField label="欢迎语名称">
          {(field) => (
            <TextInput
              {...field}
              name="welcomeName"
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：周末体验福利群欢迎语…"
            />
          )}
        </FormField>
        <FormField label="欢迎语正文">
          {(field) => (
            <Textarea
              {...field}
              name="welcomeContentText"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              placeholder="输入合规的入群欢迎语正文，支持客户昵称占位符…"
            />
          )}
        </FormField>
      </div>
    </Modal>
  );
}

export interface ScrmGroupBroadcastModalProps {
  readonly open: boolean;
  readonly groups: readonly ScrmGroupItemDto[];
  readonly storeId?: string;
  readonly onClose: () => void;
  readonly onCreated: () => void;
}

/** 发起客户群合规群发弹窗（支持 AI 自动生成正文） */
export function ScrmGroupBroadcastModal({ open, groups, storeId, onClose, onCreated }: ScrmGroupBroadcastModalProps) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [useAiDraft, setUseAiDraft] = useState(false);
  const [selectedChatIds, setSelectedChatIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setText('');
    setUseAiDraft(false);
    setSelectedChatIds(groups.slice(0, 20).map((g) => g.chatId));
  }, [open, groups]);

  const toggleChat = (chatId: string, checked: boolean) => {
    setSelectedChatIds((prev) => (checked ? [...new Set([...prev, chatId])] : prev.filter((id) => id !== chatId)));
  };

  const handleCreate = async () => {
    if (!title.trim() || selectedChatIds.length === 0 || (!useAiDraft && !text.trim())) {
      toast.error('请填写群发标题、勾选目标群并输入正文（或开启 AI 起草）');
      return;
    }
    setSaving(true);
    try {
      await scrmGroupsApi.draftBroadcast({
        storeId: (storeId as StoreId | undefined) ?? null,
        title: title.trim(),
        chatIds: selectedChatIds,
        ...(text.trim() ? { contentText: text.trim() } : {}),
        useAiDraft,
        idempotencyKey: `ui_gb_${Date.now()}`,
      });
      toast.success('客户群群发草稿已创建，请核对后批准下发');
      onCreated();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '创建客户群群发草稿失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="发起客户群合规群发"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button variant="primary" loading={saving} onClick={() => void handleCreate()}>
            {useAiDraft ? 'AI 生成群发草稿' : '生成群发草稿'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <FormField label="群发标题">
          {(field) => (
            <TextInput
              {...field}
              name="broadcastTitle"
              autoComplete="off"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：本周末老客专属福利通知…"
            />
          )}
        </FormField>
        <FormField label={`选择目标客户群（已选 ${selectedChatIds.length}/${groups.length} 个）`}>
          {() => (
            <Surface tone="plain" border="hairline" radius="md" padding="sm">
              <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto overscroll-contain">
                {groups.map((g) => (
                  <Checkbox
                    key={g.chatId}
                    name={`targetChat_${g.chatId}`}
                    checked={selectedChatIds.includes(g.chatId)}
                    onCheckedChange={(checked) => toggleChat(g.chatId, checked)}
                    label={`${g.name}（${g.memberCount} 人）`}
                  />
                ))}
              </div>
            </Surface>
          )}
        </FormField>
        <Switch
          name="broadcastUseAiDraft"
          checked={useAiDraft}
          onCheckedChange={setUseAiDraft}
          label="由 AI 结合标题与品牌知识库自动生成合规群发正文"
        />
        {!useAiDraft && (
          <FormField label="群发正文">
            {(field) => (
              <Textarea
                {...field}
                name="broadcastContentText"
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={4}
                placeholder="输入合规的客户群通知正文（同群每日限 1 次）…"
              />
            )}
          </FormField>
        )}
      </div>
    </Modal>
  );
}

export interface ScrmGroupReceiptModalProps {
  readonly open: boolean;
  readonly loading: boolean;
  readonly detail: ScrmGroupBroadcastDetailDto | null;
  readonly canManage: boolean;
  readonly onClose: () => void;
  readonly onNudge: (broadcastId: string) => void;
}

/** 客户群群发回执明细弹窗 */
export function ScrmGroupReceiptModal({ open, loading, detail, canManage, onClose, onNudge }: ScrmGroupReceiptModalProps) {
  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={detail ? `群发回执明细 · ${detail.broadcast.title}` : '群发回执明细'}
      footer={
        <div className="flex justify-end gap-2">
          {canManage && detail && detail.broadcast.status !== 'COMPLETED' && (
            <Button variant="secondary" onClick={() => onNudge(detail.broadcast.id)}>
              提醒未确认群主
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>关闭</Button>
        </div>
      }
    >
      {loading ? (
        <div role="status" aria-live="polite" className="py-6">
          <Text size="label" tone="muted">正在加载群发回执明细…</Text>
        </div>
      ) : detail ? (
        <div className="flex flex-col gap-3">
          <Text size="label" tone="muted" mono>
            群主确认进度：{detail.broadcast.confirmedOwnerCount}/{detail.broadcast.totalOwnerCount} 位 ·
            送达 {detail.broadcast.deliveredGroupCount}/{detail.broadcast.totalGroupCount} 群
          </Text>
          <div className="flex max-h-72 flex-col gap-2 overflow-y-auto overscroll-contain">
            {detail.targets.map((t) => (
              <Surface key={t.id} tone="plain" border="hairline" radius="md" padding="sm">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <Text size="body" weight="semibold" truncate>{t.groupName}</Text>
                    {t.rejectReasonText && <Text as="p" size="label" tone="danger">{t.rejectReasonText}</Text>}
                  </div>
                  <StatusBadge tone={t.receiptStatus === 'DELIVERED' ? 'green' : t.receiptStatus === 'QUEUED' ? 'blue' : 'orange'}>
                    {TARGET_RECEIPT_LABELS[t.receiptStatus] ?? t.receiptStatus}
                  </StatusBadge>
                </div>
              </Surface>
            ))}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
