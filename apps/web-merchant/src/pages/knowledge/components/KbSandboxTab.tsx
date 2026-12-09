import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Image as ImageIcon, Search, Sparkles } from 'lucide-react';
import type {
  KbChunkAssetId,
  KbId,
  KbParentChunkId,
  KbSearchHitDto,
  KbSearchOutputDto,
  StoreId,
} from '@lingshu/shared';
import { KB_SCOPE_LABELS } from '@lingshu/shared/kb-labels';
import {
  Accordion,
  Button,
  Card,
  EmptyState,
  FormField,
  InlineCallout,
  Modal,
  SelectInput,
  StatusBadge,
  Surface,
  Switch,
  Tag,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import type { StoreSummary } from '../../../session/merchant-session';
import { merchantKbApi, type MerchantKbDto } from '../../../api/kb-api';
import { canWriteKb, isBillingBlockError, type KbRoleContext } from '../kb-permissions';
import {
  buildHumanMatchReasons,
  buildNaturalAttribution,
  mapMatchLevel,
  resolveSandboxEditAction,
} from '../kb-sandbox-helpers';
import { useKbAssetPreview } from '../use-kb-asset-preview';

interface KbSandboxTabProps {
  readonly roleCtx: KbRoleContext;
  readonly stores: readonly StoreSummary[];
  readonly allKbs: readonly MerchantKbDto[];
  readonly initialQuery?: string;
  readonly onClearInitialQuery?: () => void;
  readonly onJumpToQaEdit: (kbId: KbId) => void;
}

/** 商家端 Tab 3：带图溯源召回测试沙箱（定性匹配度、人话依据、P1-5 权限与 QA 分流编辑） */
export function KbSandboxTab(props: KbSandboxTabProps) {
  const navigate = useNavigate();
  const { urls, ensureAssetUrl } = useKbAssetPreview();
  const [query, setQuery] = useState(props.initialQuery ?? '');
  const [selectedKbId, setSelectedKbId] = useState<string>('ALL');
  const [selectedStoreId, setSelectedStoreId] = useState<string>(props.roleCtx.currentStoreId ?? 'NONE');
  const [includePlatform, setIncludePlatform] = useState(true);
  const [topK, setTopK] = useState('5');
  const [scoreThreshold, setScoreThreshold] = useState('0.25');
  const [enableRerank, setEnableRerank] = useState(true);
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<KbSearchOutputDto | null>(null);
  const [billingBlocked, setBillingBlocked] = useState(false);

  const [editingHit, setEditingHit] = useState<KbSearchHitDto | null>(null);
  const [editContent, setEditContent] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [convertHit, setConvertHit] = useState<KbSearchHitDto | null>(null);
  const [convertKbId, setConvertKbId] = useState<string>('');
  const [convertQuestion, setConvertQuestion] = useState('');
  const [convertAnswer, setConvertAnswer] = useState('');
  const [converting, setConverting] = useState(false);

  const [lightbox, setLightbox] = useState<{ readonly url: string; readonly caption: string } | null>(null);

  useEffect(() => {
    if (props.initialQuery) {
      setQuery(props.initialQuery);
      props.onClearInitialQuery?.();
    }
  }, [props.initialQuery, props.onClearInitialQuery]);

  const kbMap = useMemo(() => {
    const map = new Map<string, MerchantKbDto>();
    for (const kb of props.allKbs) map.set(kb.id, kb);
    return map;
  }, [props.allKbs]);

  const writableKbs = useMemo(
    () => props.allKbs.filter((kb) => kb.status === 'ACTIVE' && canWriteKb(props.roleCtx, kb)),
    [props.allKbs, props.roleCtx],
  );

  const runSearch = async () => {
    const trimmed = query.trim();
    if (!trimmed) {
      toast.error('请输入要测试的客户提问');
      return;
    }
    setSearching(true);
    setBillingBlocked(false);
    try {
      const parsedThreshold = Number(scoreThreshold);
      const clampedThreshold = Number.isFinite(parsedThreshold)
        ? Math.min(1, Math.max(0, parsedThreshold))
        : 0.25;
      const output = await merchantKbApi.searchSandbox({
        query: trimmed,
        kbIds: selectedKbId !== 'ALL' ? [selectedKbId as KbId] : undefined,
        storeId:
          props.roleCtx.role === 'store_manager'
            ? (props.roleCtx.currentStoreId ?? undefined)
            : selectedStoreId !== 'NONE'
              ? (selectedStoreId as StoreId)
              : undefined,
        includePlatformShared: includePlatform,
        topK: Number(topK) || 5,
        scoreThreshold: clampedThreshold,
        enableRerank,
        callerSource: 'sandbox',
      });
      setResult(output);
      for (const hit of output.hits) {
        for (const att of hit.attachments) {
          void ensureAssetUrl(att.assetId);
        }
      }
    } catch (err) {
      if (isBillingBlockError(err)) {
        setBillingBlocked(true);
      } else {
        toast.error(err instanceof Error ? err.message : '召回测试失败，请稍后重试');
      }
    } finally {
      setSearching(false);
    }
  };

  const handleSaveInlineEdit = async () => {
    if (!editingHit || !editContent.trim()) return;
    setSavingEdit(true);
    try {
      await merchantKbApi.updateChunk(editingHit.kbId, editingHit.parentChunkId as KbParentChunkId, {
        content: editContent.trim(),
      });
      toast.success('片段内容已更新，建议重新点击「开始测试」验证效果');
      setEditingHit(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新片段失败');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConvertToQa = async () => {
    if (!convertKbId || !convertQuestion.trim() || !convertAnswer.trim()) {
      toast.error('请选择目标知识库并填写标准问与标准答');
      return;
    }
    setConverting(true);
    try {
      await merchantKbApi.submitQaBatch(convertKbId as KbId, {
        sourceChannel: 'manual_upload',
        items: [
          {
            question: convertQuestion.trim(),
            similarQuestions: [],
            answer: convertAnswer.trim(),
            attachmentFileIds: [],
          },
        ],
      });
      toast.success('已转为标准 Q&A 并提交入库');
      setConvertHit(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '转为标准 Q&A 失败');
    } finally {
      setConverting(false);
    }
  };

  const openLightbox = async (assetId: KbChunkAssetId, caption: string) => {
    const url = await ensureAssetUrl(assetId);
    if (!url) {
      toast.error('图片链接加载失败');
      return;
    }
    setLightbox({ url, caption });
  };

  const kbOptions = [
    { value: 'ALL', label: '全部可用知识库' },
    ...props.allKbs.map((kb) => ({ value: kb.id, label: `${kb.name}（${KB_SCOPE_LABELS[kb.scope]}）` })),
  ];

  const storeOptions = [
    { value: 'NONE', label: '不指定门店' },
    ...props.stores.map((s) => ({ value: s.id, label: s.name })),
  ];

  return (
    <div className="space-y-4">
      <Card className="space-y-4">
        <FormField label="模拟客户提问">
          {(control) => (
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="flex-1">
                <TextInput
                  {...control}
                  value={query}
                  placeholder="输入客户可能会问的问题，例如：热玛吉单次多少钱？周末营业吗？"
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) void runSearch();
                  }}
                />
              </div>
              <Button type="button" variant="primary" loading={searching} onClick={() => void runSearch()}>
                <Search className="size-4" aria-hidden="true" />
                开始测试
              </Button>
            </div>
          )}
        </FormField>

        <div className="flex flex-wrap items-center gap-3">
          <div className="w-56">
            <SelectInput
              aria-label="限定检索知识库"
              value={selectedKbId}
              options={kbOptions}
              onValueChange={setSelectedKbId}
            />
          </div>
          {props.roleCtx.role === 'tenant_owner' && props.stores.length > 1 ? (
            <div className="w-44">
              <SelectInput
                aria-label="模拟咨询门店"
                value={selectedStoreId}
                options={storeOptions}
                onValueChange={setSelectedStoreId}
              />
            </div>
          ) : null}
          <div className="w-32">
            <SelectInput
              aria-label="返回条数"
              value={topK}
              options={[
                { value: '3', label: '最多 3 条' },
                { value: '5', label: '最多 5 条' },
                { value: '10', label: '最多 10 条' },
              ]}
              onValueChange={setTopK}
            />
          </div>
          <div className="flex items-center gap-2">
            <Text size="label" tone="muted">
              最低相关度
            </Text>
            <div className="w-24">
              <TextInput
                type="number"
                min={0}
                max={1}
                step={0.05}
                aria-label="最低相关度阈值"
                value={scoreThreshold}
                onChange={(e) => setScoreThreshold(e.target.value)}
              />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              checked={enableRerank}
              onCheckedChange={setEnableRerank}
              aria-label="启用结果智能重排"
            />
            <Text size="label" tone="muted">
              智能重排
            </Text>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              checked={includePlatform}
              onCheckedChange={setIncludePlatform}
              aria-label="包含已挂载平台行业库"
            />
            <Text size="label" tone="muted">
              包含已挂载平台库
            </Text>
          </div>
        </div>

        {billingBlocked ? (
          <InlineCallout tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>当前算力积分不足或账户已冻结，暂无法执行入库或召回测试。</span>
              <Button type="button" variant="secondary" size="sm" onClick={() => void navigate('/settings/billing')}>
                前往订阅与账本
              </Button>
            </div>
          </InlineCallout>
        ) : null}
      </Card>

      {result ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Text size="body" weight="semibold">
                命中 {result.hits.length} 条参考片段
              </Text>
              {result.highConfidenceQaMatch ? (
                <StatusBadge tone="green">
                  <Sparkles className="size-3" aria-hidden="true" />
                  已命中高置信标准 Q&A
                </StatusBadge>
              ) : null}
            </div>
            <Text size="label" tone="muted" mono>
              检索耗时 {result.latencyMs} ms
            </Text>
          </div>

          {result.hits.length === 0 ? (
            <EmptyState
              title="未命中相关知识片段"
              description="当前知识库暂未覆盖该问题，建议补充对应文档或新增标准 Q&A。"
            />
          ) : (
            <div className="space-y-3">
              {result.hits.map((hit, idx) => {
                const match = mapMatchLevel(hit.score);
                const reasons = buildHumanMatchReasons(hit);
                const kb = kbMap.get(hit.kbId);
                const writable = kb ? canWriteKb(props.roleCtx, kb) : false;
                const editAction = resolveSandboxEditAction(hit, writable);

                return (
                  <Card key={`${hit.parentChunkId}-${idx}`} className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusBadge tone={match.tone}>{match.label}</StatusBadge>
                        <Text size="body" weight="semibold">
                          {hit.documentTitle}
                        </Text>
                        <Tag tone="gray">{kb?.name ?? KB_SCOPE_LABELS[hit.scope]}</Tag>
                        {hit.pageNo ? <Tag tone="gray">第 {hit.pageNo} 页</Tag> : null}
                        {hit.sectionPath.length > 0 ? (
                          <Text size="label" tone="muted" truncate>
                            {hit.sectionPath.join(' / ')}
                          </Text>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {reasons.map((r) => (
                          <Tag key={r} tone="blue">
                            {r}
                          </Tag>
                        ))}
                      </div>
                    </div>

                    <Text as="p" size="body" className="whitespace-pre-wrap">
                      {hit.content}
                    </Text>

                    {hit.attachments.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {hit.attachments.map((att) => {
                          const thumbUrl = urls[att.assetId];
                          const label = att.caption || (att.pageNo ? `第 ${att.pageNo} 页附图` : '溯源附图');
                          return (
                            <Button
                              key={att.assetId}
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => void openLightbox(att.assetId, label)}
                            >
                              {thumbUrl ? (
                                <img
                                  src={thumbUrl}
                                  alt={label}
                                  width={24}
                                  height={24}
                                  className="size-5 object-cover"
                                />
                              ) : (
                                <ImageIcon className="size-3.5" aria-hidden="true" />
                              )}
                              <span>{label}</span>
                            </Button>
                          );
                        })}
                      </div>
                    ) : null}

                    <Accordion
                      type="single"
                      collapsible
                      items={[
                        {
                          value: 'why',
                          title: '为什么找到这条？',
                          content: (
                            <div className="space-y-3">
                              <Text as="p" size="label" tone="muted">
                                {buildNaturalAttribution(hit)}
                              </Text>
                              {hit.debug?.matchedChildSnippet ? (
                                <Surface tone="subtle" radius="md" border="hairline" padding="sm">
                                  <Text size="label" tone="muted">
                                    最相关原文子片段：
                                  </Text>
                                  <Text as="p" size="label" className="mt-1 whitespace-pre-wrap">
                                    {hit.debug.matchedChildSnippet}
                                  </Text>
                                </Surface>
                              ) : null}
                              <div className="flex flex-wrap items-center gap-2">
                                {editAction === 'INLINE_CONTENT' ? (
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => {
                                      setEditingHit(hit);
                                      setEditContent(hit.content);
                                    }}
                                  >
                                    微调该片段
                                  </Button>
                                ) : editAction === 'REDIRECT_QA' ? (
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => props.onJumpToQaEdit(hit.kbId)}
                                  >
                                    微调该片段
                                  </Button>
                                ) : null}
                                {writableKbs.length > 0 ? (
                                  <Button
                                    type="button"
                                    variant="text"
                                    size="sm"
                                    onClick={() => {
                                      setConvertHit(hit);
                                      setConvertKbId(writableKbs[0]?.id ?? '');
                                      setConvertQuestion(query.trim());
                                      setConvertAnswer(hit.content);
                                    }}
                                  >
                                    转为标准 Q&A
                                  </Button>
                                ) : null}
                              </div>
                            </div>
                          ),
                        },
                      ]}
                    />
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      <Modal
        open={Boolean(editingHit)}
        onOpenChange={(open) => {
          if (!open) setEditingHit(null);
        }}
        title="微调该片段"
        description="保存后将重新构建该片段的向量索引，便于下一次召回更精准。"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditingHit(null)}>
              取消
            </Button>
            <Button type="button" variant="primary" loading={savingEdit} onClick={() => void handleSaveInlineEdit()}>
              保存微调
            </Button>
          </div>
        }
      >
        <Textarea
          value={editContent}
          rows={7}
          aria-label="切片正文内容"
          onChange={(e) => setEditContent(e.target.value)}
        />
      </Modal>

      <Modal
        open={Boolean(convertHit)}
        onOpenChange={(open) => {
          if (!open) setConvertHit(null);
        }}
        title="转为标准 Q&A"
        description="将本次测试提问与参考内容沉淀为标准问答，后续命中时优先精准回复。"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConvertHit(null)}>
              取消
            </Button>
            <Button type="button" variant="primary" loading={converting} onClick={() => void handleConvertToQa()}>
              提交为标准 Q&A
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <FormField label="目标知识库">
            {(control) => (
              <SelectInput
                id={control.id}
                value={convertKbId}
                options={writableKbs.map((k) => ({ value: k.id, label: k.name }))}
                onValueChange={setConvertKbId}
              />
            )}
          </FormField>
          <FormField label="标准问">
            {(control) => (
              <TextInput
                {...control}
                value={convertQuestion}
                onChange={(e) => setConvertQuestion(e.target.value)}
              />
            )}
          </FormField>
          <FormField label="标准答复">
            {(control) => (
              <Textarea
                {...control}
                value={convertAnswer}
                rows={5}
                onChange={(e) => setConvertAnswer(e.target.value)}
              />
            )}
          </FormField>
        </div>
      </Modal>

      <Modal
        open={Boolean(lightbox)}
        onOpenChange={(open) => {
          if (!open) setLightbox(null);
        }}
        size="lg"
        title={lightbox?.caption ?? '溯源附图'}
      >
        {lightbox ? (
          <div className="flex justify-center">
            <img
              src={lightbox.url}
              alt={lightbox.caption}
              width={960}
              height={640}
              className="max-h-[70vh] w-auto object-contain"
            />
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
