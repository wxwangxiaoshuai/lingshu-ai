import { useEffect, useState } from 'react';
import type { WecomFeedbackTarget } from '@lingshu/shared';
import { Button, FormField, InlineCallout, Modal, SelectInput, Text, TextInput, Textarea, toast } from '@lingshu/ui';
import { scrmNurtureApi, type ScrmFeedbackInsightDto } from './scrm-nurture.api';

export interface ScrmFeedbackApplyModalProps {
  readonly open: boolean;
  readonly insight: ScrmFeedbackInsightDto | null;
  readonly insightId?: string | null;
  readonly canApplyKb: boolean;
  readonly stores: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly onClose: () => void;
  readonly onApplied?: () => void;
}

const TARGET_LANDING_COPY: Readonly<Record<WecomFeedbackTarget, string>> = {
  KB_QA: '确认后将通过合规检查并直接加入商家知识库，AI 客服立即生效。',
  GEO_FAQ_DRAFT: '确认后将写入品牌名片页「常见问题」草稿，需您在品牌页确认后才会更新至公开页面。',
  VIRAL_TOPIC_DRAFT: '确认后将作为「破抗拒」选题存入追爆中心草稿池，随时可一键生成短视频或图文。',
};

/** 私域盲区与流失抗拒点一键反哺轻量居中确认弹窗（/scrm 与 /workbench 复用，P2-6C） */
export function ScrmFeedbackApplyModal(props: ScrmFeedbackApplyModalProps) {
  const [resolved, setResolved] = useState<ScrmFeedbackInsightDto | null>(props.insight);
  const [target, setTarget] = useState<WecomFeedbackTarget>('KB_QA');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [storeId, setStoreId] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    const initFrom = (item: ScrmFeedbackInsightDto) => {
      setResolved(item);
      setTarget(item.suggestedTarget);
      setTitle(item.suggestedTitle);
      setContent(item.suggestedContent);
      setStoreId(item.storeId ?? props.stores[0]?.id ?? '');
    };
    if (props.insight) {
      initFrom(props.insight);
      return;
    }
    if (props.insightId) {
      void scrmNurtureApi
        .getFeedbackInsightById(props.insightId)
        .then(initFrom)
        .catch((err) => toast.error(err instanceof Error ? err.message : '加载洞察详情失败'));
    }
  }, [props.open, props.insight, props.insightId, props.stores]);

  const handleConfirm = async () => {
    if (!resolved) return;
    setSubmitting(true);
    try {
      const res = await scrmNurtureApi.applyFeedback(resolved.id, {
        target,
        title: title.trim(),
        content: content.trim(),
        ...(storeId ? { storeId: storeId as import('@lingshu/shared').StoreId } : {}),
        idempotencyKey: `ui_wfbk_${resolved.id}_${target}`,
      });
      toast.success(res.reused ? '该洞察此前已完成反哺，已复用既有产物' : '反哺沉淀成功');
      props.onApplied?.();
      props.onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '反哺失败');
    } finally {
      setSubmitting(false);
    }
  };

  const kbBlocked = target === 'KB_QA' && !props.canApplyKb;

  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title="确认一键反哺沉淀"
      size="md"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={props.onClose}>取消</Button>
          <Button
            variant="primary"
            disabled={!resolved || !title.trim() || !content.trim() || kbBlocked}
            loading={submitting}
            onClick={() => void handleConfirm()}
          >
            确认写入
          </Button>
        </div>
      }
    >
      {!resolved ? (
        <Text size="body" tone="muted">正在加载洞察内容…</Text>
      ) : (
        <div className="flex flex-col gap-3">
          <InlineCallout tone="info">
            <Text size="label">{TARGET_LANDING_COPY[target]}</Text>
          </InlineCallout>
          <FormField label="沉淀目标">
            {(field) => (
              <SelectInput
                id={field.id}
                value={target}
                onValueChange={(v) => setTarget(v as WecomFeedbackTarget)}
                options={[
                  { value: 'KB_QA', label: props.canApplyKb ? '沉淀至商家知识库问答' : '沉淀至商家知识库问答（需知识库管理权限）' },
                  { value: 'GEO_FAQ_DRAFT', label: '补进品牌名片页常见问题草稿' },
                  { value: 'VIRAL_TOPIC_DRAFT', label: '生成追爆破抗拒选题草稿' },
                ]}
              />
            )}
          </FormField>
          {props.stores.length > 1 && target !== 'KB_QA' && (
            <FormField label="归属门店">
              {(field) => (
                <SelectInput
                  id={field.id}
                  value={storeId}
                  onValueChange={setStoreId}
                  options={props.stores.map((s) => ({ value: s.id, label: s.name }))}
                />
              )}
            </FormField>
          )}
          <FormField label="问题 / 选题标题">
            {(field) => (
              <TextInput {...field} name="title" autoComplete="off" value={title} onChange={(e) => setTitle(e.target.value)} />
            )}
          </FormField>
          <FormField label="回答 / 抗拒点拆解正文">
            {(field) => (
              <Textarea {...field} name="content" rows={4} value={content} onChange={(e) => setContent(e.target.value)} />
            )}
          </FormField>
        </div>
      )}
    </Modal>
  );
}
