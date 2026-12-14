import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Play, Search, Sparkles } from 'lucide-react';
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
  Button,
  EmptyState,
  FormField,
  InlineCallout,
  Modal,
  RangeSlider,
  SelectInput,
  SplitCompareLayout,
  StatusBadge,
  Switch,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import type { StoreSummary } from '../../../session/merchant-session';
import { merchantKbApi, type MerchantKbDto } from '../../../api/kb-api';
import { canWriteKb, isBillingBlockError, type KbRoleContext } from '../kb-permissions';
import { useKbAssetPreview } from '../use-kb-asset-preview';
import { KbSandboxHitCard } from './KbSandboxHitCard';

interface KbSandboxTabProps {
  readonly roleCtx: KbRoleContext;
  readonly stores: readonly StoreSummary[];
  readonly initialKb?: MerchantKbDto | null;
  readonly allKbs: readonly MerchantKbDto[];
  readonly initialQuery?: string;
  readonly onClearInitialQuery?: () => void;
  readonly onJumpToQaEdit: (kbId: KbId) => void;
}

/** 商家端 Tab 3：带图溯源召回测试沙箱（RangeSlider 相关度滑块 + 原文青绿高亮 + 原位微调/转问答） */
export function KbSandboxTab(props: KbSandboxTabProps) {
  const navigate = useNavigate();
  const { urls, ensureAssetUrl } = useKbAssetPreview();
  const [query, setQuery] = useState(props.initialQuery ?? '');
  const [selectedKbId, setSelectedKbId] = useState<string>(props.initialKb?.id ?? 'ALL');
  const [selectedStoreId, setSelectedStoreId] = useState<string>(props.initialKb?.storeId ?? props.roleCtx.currentStoreId ?? 'NONE');
  const [includePlatform, setIncludePlatform] = useState(true);
  const [topK, setTopK] = useState('5');
  const [scoreThreshold, setScoreThreshold] = useState(0.25);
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

  const kbMap = useMemo(() => new Map<string, MerchantKbDto>(props.allKbs.map((kb) => [kb.id, kb])), [props.allKbs]);
  const writableKbs = useMemo(
    () => props.allKbs.filter((kb) => kb.status === 'ACTIVE' && canWriteKb(props.roleCtx, kb)),
    [props.allKbs, props.roleCtx],
  );

  const runSearch = async () => {
    const trimmed = query.trim();
    if (searching) return;
    if (!trimmed) {
      toast.error('请输入要测试的客户提问');
      return;
    }
    setResult(null);
    setSearching(true);
    setBillingBlocked(false);
    try {
      const output = await merchantKbApi.searchSandbox({
        query: trimmed,
        kbIds: selectedKbId !== 'ALL' ? [selectedKbId as KbId] : undefined,
        storeId:
          props.roleCtx.role === 'store_manager'
            ? (props.roleCtx.currentStoreId ?? undefined)
            : selectedStoreId !== 'NONE'
              ? (selectedStoreId as StoreId)
              : undefined,
        includePlatformShared:
          selectedKbId === 'ALL' ? includePlatform : kbMap.get(selectedKbId)?.scope === 'PLATFORM_SHARED',
        topK: Number(topK) || 5,
        scoreThreshold,
        enableRerank,
        callerSource: 'sandbox',
      });
      setResult(output);
      for (const hit of output.hits) {
        for (const att of hit.attachments) void ensureAssetUrl(att.assetId);
      }
    } catch (err) {
      if (isBillingBlockError(err)) setBillingBlocked(true);
      else toast.error(err instanceof Error ? err.message : '召回测试失败，请稍后重试');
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
        items: [{ question: convertQuestion.trim(), similarQuestions: [], answer: convertAnswer.trim(), attachmentFileIds: [] }],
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
    ...props.allKbs
      .filter((kb) => kb.status !== 'ARCHIVED')
      .map((kb) => ({ value: kb.id, label: `${kb.name}（${KB_SCOPE_LABELS[kb.scope]}）` })),
  ];
  const storeOptions = [
    { value: 'NONE', label: '不指定门店' },
    ...props.stores.map((s) => ({ value: s.id, label: s.name })),
  ];

  const searchFormPane = (
    <div className="space-y-4">
      <FormField label="模拟客户提问">
        {(control) => (
          <Textarea
            {...control}
            rows={4}
            value={query}
            placeholder="输入客户可能会问的问题，例如：周末可以预约到店看样板间吗？"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) void runSearch();
            }}
          />
        )}
      </FormField>

      <div className="space-y-3">
        <FormField label="检索范围">
          {(control) => (
            <SelectInput
              id={control.id}
              aria-label="限定检索知识库"
              value={selectedKbId}
              options={kbOptions}
              onValueChange={(id) => {
                setSelectedKbId(id);
                const store = kbMap.get(id)?.storeId;
                if (store) setSelectedStoreId(store);
                setResult(null);
              }}
            />
          )}
        </FormField>
        {props.roleCtx.role === 'tenant_owner' && props.stores.length > 1 ? (
          <FormField label="咨询门店">
            {(control) => (
              <SelectInput
                id={control.id}
                aria-label="模拟咨询门店"
                value={selectedStoreId}
                options={storeOptions}
                onValueChange={(id) => {
                  setSelectedStoreId(id);
                  const store = kbMap.get(selectedKbId)?.storeId;
                  if (store && store !== id) setSelectedKbId('ALL');
                  setResult(null);
                }}
              />
            )}
          </FormField>
        ) : null}
        <FormField label="返回条数">
          {(control) => (
            <SelectInput
              id={control.id}
              aria-label="返回条数"
              value={topK}
              options={[
                { value: '3', label: '最多 3 条' },
                { value: '5', label: '最多 5 条' },
                { value: '10', label: '最多 10 条' },
              ]}
              onValueChange={setTopK}
            />
          )}
        </FormField>
        <FormField label="最低相关度">
          {(control) => (
            <RangeSlider
              id={control.id}
              ariaLabel="最低相关度"
              min={0}
              max={1}
              step={0.05}
              value={scoreThreshold}
              onValueChange={setScoreThreshold}
            />
          )}
        </FormField>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2">
          <Switch checked={enableRerank} onCheckedChange={setEnableRerank} aria-label="启用结果智能重排" />
          <Text size="label" tone="muted">智能重排</Text>
        </div>
        {selectedKbId === 'ALL' ? (
          <div className="flex items-center gap-2">
            <Switch checked={includePlatform} onCheckedChange={setIncludePlatform} aria-label="包含已挂载平台行业库" />
            <Text size="label" tone="muted">包含已挂载平台库</Text>
          </div>
        ) : null}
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

      <Button type="button" variant="primary" size="sm" loading={searching} onClick={() => void runSearch()}>
        <Play className="size-3.5" aria-hidden="true" />
        开始测试
      </Button>
    </div>
  );

  const searchResultPane = !result ? (
    <EmptyState
      icon={<Search className="size-5" aria-hidden="true" />}
      title="在左侧输入客户提问"
      description="点击「开始测试」即可核对知识库召回出处、页码、相关度与命中原文。"
    />
  ) : result.hits.length === 0 ? (
    <EmptyState
      title="未命中相关知识片段"
      description="当前知识库暂未覆盖该问题，建议调整检索范围、降低最低相关度或新增标准问答。"
    />
  ) : (
    <div>
      {result.hits.map((hit, idx) => {
        const kb = kbMap.get(hit.kbId);
        return (
          <KbSandboxHitCard
            key={`${hit.parentChunkId}-${idx}`}
            hit={hit}
            query={query}
            kb={kb}
            writable={kb ? canWriteKb(props.roleCtx, kb) : false}
            canConvertQa={writableKbs.length > 0}
            urls={urls}
            onEditInline={(target) => {
              setEditingHit(target);
              setEditContent(target.content);
            }}
            onJumpToQaEdit={props.onJumpToQaEdit}
            onConvertToQa={(target) => {
              setConvertHit(target);
              setConvertKbId(writableKbs[0]?.id ?? '');
              setConvertQuestion(query.trim());
              setConvertAnswer(target.content);
            }}
            onOpenLightbox={(assetId, caption) => void openLightbox(assetId, caption)}
          />
        );
      })}
    </div>
  );

  return (
    <div className="space-y-4">
      <SplitCompareLayout
        ratio="narrow-left"
        left={{ title: '模拟客户提问', subtitle: '限定知识库范围与相关度阈值，验证召回质量', content: searchFormPane }}
        right={{
          title: result ? `命中 ${result.hits.length} 条参考片段` : '召回结果与出处',
          subtitle: result ? `检索耗时 ${result.latencyMs} ms` : '展示出处、页码、相关度与命中原文',
          badge: result?.highConfidenceQaMatch ? (
            <StatusBadge tone="green">
              <Sparkles className="size-3" aria-hidden="true" />
              高置信 Q&A
            </StatusBadge>
          ) : undefined,
          content: searchResultPane,
        }}
      />

      <Modal
        open={Boolean(editingHit)}
        onOpenChange={(open) => { if (!open) setEditingHit(null); }}
        title="微调该片段"
        description="保存后将重新构建该片段的向量索引，便于下一次召回更精准。"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditingHit(null)}>取消</Button>
            <Button type="button" variant="primary" loading={savingEdit} onClick={() => void handleSaveInlineEdit()}>保存微调</Button>
          </div>
        }
      >
        <Textarea value={editContent} rows={7} aria-label="切片正文内容" onChange={(e) => setEditContent(e.target.value)} />
      </Modal>

      <Modal
        open={Boolean(convertHit)}
        onOpenChange={(open) => { if (!open) setConvertHit(null); }}
        title="转为标准问答"
        description="将本次测试提问与参考内容沉淀为标准问答，后续命中时优先精准回复。"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConvertHit(null)}>取消</Button>
            <Button type="button" variant="primary" loading={converting} onClick={() => void handleConvertToQa()}>提交入库</Button>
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
            {(control) => <TextInput {...control} value={convertQuestion} onChange={(e) => setConvertQuestion(e.target.value)} />}
          </FormField>
          <FormField label="标准答复">
            {(control) => <Textarea {...control} value={convertAnswer} rows={5} onChange={(e) => setConvertAnswer(e.target.value)} />}
          </FormField>
        </div>
      </Modal>

      <Modal
        open={Boolean(lightbox)}
        onOpenChange={(open) => { if (!open) setLightbox(null); }}
        size="lg"
        title={lightbox?.caption ?? '溯源附图'}
      >
        {lightbox ? (
          <div className="flex justify-center">
            <img src={lightbox.url} alt={lightbox.caption} width={960} height={640} className="max-h-[70vh] w-auto object-contain" />
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
