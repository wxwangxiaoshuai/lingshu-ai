import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Image as ImageIcon, MessageSquarePlus, PenLine } from 'lucide-react';
import type { KbChunkAssetId, KbId, KbParentChunkId, KbSandboxCitationDto } from '@lingshu/shared';
import { KB_SCOPE_LABELS } from '@lingshu/shared/kb-labels';
import {
  Button,
  FormField,
  InlineCallout,
  Modal,
  SelectInput,
  StatusBadge,
  Surface,
  Tag,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { merchantKbApi, type MerchantKbDto } from '../../../api/kb-api';
import { canWriteKb, isBillingBlockError, type KbRoleContext } from '../kb-permissions';

interface KbCitationInspectModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly citation: KbSandboxCitationDto | null;
  readonly query: string;
  readonly kbMap: ReadonlyMap<string, MerchantKbDto>;
  readonly writableKbs: readonly MerchantKbDto[];
  readonly roleCtx: KbRoleContext;
  readonly urls: Readonly<Record<string, string>>;
  readonly onEnsureAssetUrl: (assetId: KbChunkAssetId) => Promise<string | null>;
  readonly onJumpToQaEdit: (kbId: KbId) => void;
  readonly onEditedAndRetest: () => void;
}

const MATCH_LEVEL_BADGE = {
  HIGH: { label: '高度匹配', tone: 'green' as const },
  MEDIUM: { label: '相关参考', tone: 'blue' as const },
  LOW: { label: '弱相关', tone: 'gray' as const },
};

/** 提问测试引用泡泡详情弹窗：查看完整段落、附图，支持原位微调（保存后自动重测）或转为标准问答 */
export function KbCitationInspectModal(props: KbCitationInspectModalProps) {
  const navigate = useNavigate();
  const { citation } = props;
  const [editing, setEditing] = useState(false);
  const [draftContent, setDraftContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [billingBlocked, setBillingBlocked] = useState<string | null>(null);
  const [convertOpen, setConvertOpen] = useState(false);
  const [convertKbId, setConvertKbId] = useState('');
  const [convertQuestion, setConvertQuestion] = useState('');
  const [convertAnswer, setConvertAnswer] = useState('');
  const [converting, setConverting] = useState(false);
  const [lightbox, setLightbox] = useState<{ readonly url: string; readonly caption: string } | null>(null);

  useEffect(() => {
    if (!props.open || !citation) return;
    setEditing(false);
    setDraftContent(citation.content);
    setBillingBlocked(null);
    setConvertOpen(false);
    for (const att of citation.attachments) void props.onEnsureAssetUrl(att.assetId);
  }, [props.open, citation, props.onEnsureAssetUrl]);

  if (!citation) return null;
  const kb = props.kbMap.get(citation.kbId);
  const writable = kb ? canWriteKb(props.roleCtx, kb) : false;
  const match = MATCH_LEVEL_BADGE[citation.matchLevel];

  const handleSaveEdit = async () => {
    const trimmed = draftContent.trim();
    if (!trimmed) { toast.error('内容不能为空'); return; }
    setSaving(true);
    setBillingBlocked(null);
    try {
      await merchantKbApi.updateChunk(citation.kbId, citation.parentChunkId as KbParentChunkId, { content: trimmed });
      toast.success('内容已更新，正在为你重新试问…');
      props.onOpenChange(false);
      props.onEditedAndRetest();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存失败';
      if (isBillingBlockError(err)) setBillingBlocked(msg);
      else toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleConvertQa = async () => {
    if (!convertKbId || !convertQuestion.trim() || !convertAnswer.trim()) {
      toast.error('请选择目标知识库并填写问题与答复');
      return;
    }
    setConverting(true);
    try {
      await merchantKbApi.submitQaBatch(convertKbId as KbId, {
        sourceChannel: 'manual_upload',
        items: [{ question: convertQuestion.trim(), similarQuestions: [], answer: convertAnswer.trim(), attachmentFileIds: [] }],
      });
      toast.success('已转为标准问答并提交学习');
      setConvertOpen(false);
      props.onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '提交失败');
    } finally {
      setConverting(false);
    }
  };

  const openLightbox = async (assetId: KbChunkAssetId, caption: string) => {
    const url = await props.onEnsureAssetUrl(assetId);
    if (!url) { toast.error('图片加载失败'); return; }
    setLightbox({ url, caption });
  };

  return (
    <>
      <Modal
        open={props.open}
        onOpenChange={props.onOpenChange}
        size="lg"
        title={citation.documentTitle}
        description={[
          citation.kbName || KB_SCOPE_LABELS[citation.scope],
          citation.pageNo ? `第 ${citation.pageNo} 页` : null,
          citation.sectionPath.length > 0 ? citation.sectionPath.join(' / ') : null,
        ].filter(Boolean).join(' · ')}
        footer={
          editing ? (
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setEditing(false)}>取消</Button>
              <Button type="button" variant="primary" loading={saving} onClick={() => void handleSaveEdit()}>保存并重新试问</Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {writable && citation.chunkType !== 'QA' ? (
                  <Button type="button" variant="secondary" size="sm" onClick={() => setEditing(true)}>
                    <PenLine className="size-3.5" aria-hidden="true" />
                    修改这段内容
                  </Button>
                ) : writable && citation.chunkType === 'QA' ? (
                  <Button type="button" variant="secondary" size="sm" onClick={() => { props.onOpenChange(false); props.onJumpToQaEdit(citation.kbId); }}>
                    <PenLine className="size-3.5" aria-hidden="true" />
                    前往修改问答
                  </Button>
                ) : null}
                {props.writableKbs.length > 0 && citation.chunkType !== 'QA' ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setConvertKbId(props.writableKbs[0]?.id ?? '');
                      setConvertQuestion(props.query.trim());
                      setConvertAnswer(citation.content);
                      setConvertOpen(true);
                    }}
                  >
                    <MessageSquarePlus className="size-3.5" aria-hidden="true" />
                    沉淀为标准问答
                  </Button>
                ) : null}
              </div>
              <Button type="button" variant="primary" size="sm" onClick={() => props.onOpenChange(false)}>知道了</Button>
            </div>
          )
        }
      >
        <div className="space-y-4">
          {billingBlocked ? (
            <InlineCallout tone="warn">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{billingBlocked}</span>
                <Button type="button" variant="primary" size="sm" onClick={() => { props.onOpenChange(false); void navigate('/settings/billing'); }}>
                  前往订阅与账本
                </Button>
              </div>
            </InlineCallout>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={match.tone}>{match.label}</StatusBadge>
            {citation.matchReasons.map((r) => <Tag key={r} tone="blue">{r}</Tag>)}
          </div>

          {editing ? (
            <FormField label="修改这段资料内容" description="保存后立即更新 AI 记忆，并自动重新试问刚才的问题">
              {(control) => <Textarea {...control} value={draftContent} rows={7} onChange={(e) => setDraftContent(e.target.value)} />}
            </FormField>
          ) : (
            <Surface tone="subtle" radius="md" border="hairline" padding="md">
              <Text as="p" size="body" className="whitespace-pre-wrap">{citation.content}</Text>
            </Surface>
          )}

          {citation.attachments.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {citation.attachments.map((att) => {
                const thumbUrl = props.urls[att.assetId];
                const label = att.caption || (att.pageNo ? `第 ${att.pageNo} 页附图` : '相关附图');
                return (
                  <Button key={att.assetId} type="button" variant="secondary" size="sm" onClick={() => void openLightbox(att.assetId, label)}>
                    {thumbUrl ? <img src={thumbUrl} alt={label} width={24} height={24} className="size-5 object-cover" /> : <ImageIcon className="size-3.5" aria-hidden="true" />}
                    <span>{label}</span>
                  </Button>
                );
              })}
            </div>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={convertOpen}
        onOpenChange={setConvertOpen}
        title="沉淀为标准问答"
        description="将本次提问和答复保存为标准问答，后续客户问到类似问题时 AI 将优先照此答复。"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConvertOpen(false)}>取消</Button>
            <Button type="button" variant="primary" loading={converting} onClick={() => void handleConvertQa()}>提交保存</Button>
          </div>
        }
      >
        <div className="space-y-3">
          <FormField label="保存到知识库">
            {(control) => <SelectInput id={control.id} value={convertKbId} options={props.writableKbs.map((k) => ({ value: k.id, label: k.name }))} onValueChange={setConvertKbId} />}
          </FormField>
          <FormField label="客户常问的问题">
            {(control) => <TextInput {...control} value={convertQuestion} onChange={(e) => setConvertQuestion(e.target.value)} />}
          </FormField>
          <FormField label="标准答复话术">
            {(control) => <Textarea {...control} value={convertAnswer} rows={5} onChange={(e) => setConvertAnswer(e.target.value)} />}
          </FormField>
        </div>
      </Modal>

      <Modal open={Boolean(lightbox)} onOpenChange={(open) => { if (!open) setLightbox(null); }} size="lg" title={lightbox?.caption ?? '附图预览'}>
        {lightbox ? (
          <div className="flex justify-center">
            <img src={lightbox.url} alt={lightbox.caption} width={960} height={640} className="max-h-[70vh] w-auto object-contain" />
          </div>
        ) : null}
      </Modal>
    </>
  );
}
