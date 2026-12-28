import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Bot, ChevronDown, ChevronUp, MessageSquarePlus, Sparkles } from 'lucide-react';
import type { KbId, KbSandboxAskOutputDto, KbSandboxCitationDto, StoreId } from '@lingshu/shared';
import { KB_SCOPE_LABELS } from '@lingshu/shared/kb-labels';
import {
  AiMarkdown,
  Button,
  EmptyState,
  FormField,
  InlineCallout,
  Modal,
  RangeSlider,
  SelectInput,
  SplitCompareLayout,
  Surface,
  Switch,
  Text,
  Textarea,
  TextInput,
  toast,
  type InlineCitationEntry,
  type InlineCitationIndex,
} from '@lingshu/ui';
import type { StoreSummary } from '../../../session/merchant-session';
import { merchantKbApi, type MerchantKbDto } from '../../../api/kb-api';
import { canWriteKb, isBillingBlockError, type KbRoleContext } from '../kb-permissions';
import { useKbAssetPreview } from '../use-kb-asset-preview';
import { KbCitationInspectModal } from './KbCitationInspectModal';

interface KbSandboxTabProps {
  readonly roleCtx: KbRoleContext;
  readonly stores: readonly StoreSummary[];
  readonly initialKb?: MerchantKbDto | null;
  readonly allKbs: readonly MerchantKbDto[];
  readonly initialQuery?: string;
  readonly onClearInitialQuery?: () => void;
  readonly onJumpToQaEdit: (kbId: KbId) => void;
}

const SAMPLE_QUESTIONS = [
  '你们门店的营业时间是几点到几点？',
  '最近有什么优惠活动或套餐价格？',
  '预约到店需要提前多久？可以改期吗？',
] as const;

function buildCitationIndex(citations: readonly KbSandboxCitationDto[]): InlineCitationIndex {
  const kb = new Map<number, InlineCitationEntry>();
  for (const c of citations) {
    const meta = [
      c.kbName,
      c.pageNo ? `第 ${c.pageNo} 页` : null,
      c.sectionPath.length > 0 ? c.sectionPath.join(' / ') : null,
    ].filter(Boolean).join(' · ');
    kb.set(c.index, {
      kind: 'kb',
      index: c.index,
      key: c.citationKey,
      shortLabel: c.documentTitle,
      title: c.documentTitle,
      meta,
      snippet: c.content.slice(0, 180),
    });
  }
  return { kb, web: new Map() };
}

/** 商家端 Tab 3：真实 AI 提问测试（右侧复刻总管家句内引用泡泡，无切片列表；未命中一键补问答） */
export function KbSandboxTab(props: KbSandboxTabProps) {
  const navigate = useNavigate();
  const { urls, ensureAssetUrl } = useKbAssetPreview();
  const canAsk = props.roleCtx.role !== 'store_operator';

  const [query, setQuery] = useState(props.initialQuery ?? '');
  const [lastAskedQuery, setLastAskedQuery] = useState('');
  const [selectedKbId, setSelectedKbId] = useState<string>(props.initialKb?.id ?? 'ALL');
  const [selectedStoreId, setSelectedStoreId] = useState<string>(props.initialKb?.storeId ?? props.roleCtx.currentStoreId ?? 'NONE');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [includePlatform, setIncludePlatform] = useState(true);
  const [topK, setTopK] = useState('5');
  const [scoreThreshold, setScoreThreshold] = useState(0.25);
  const [enableRerank, setEnableRerank] = useState(true);

  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<KbSandboxAskOutputDto | null>(null);
  const [billingBlocked, setBillingBlocked] = useState(false);
  const [inspectCitation, setInspectCitation] = useState<KbSandboxCitationDto | null>(null);

  const [quickQaOpen, setQuickQaOpen] = useState(false);
  const [quickQaKbId, setQuickQaKbId] = useState('');
  const [quickQaQuestion, setQuickQaQuestion] = useState('');
  const [quickQaAnswer, setQuickQaAnswer] = useState('');
  const [savingQa, setSavingQa] = useState(false);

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
  const citationIndex = useMemo(() => buildCitationIndex(result?.citations ?? []), [result]);

  const runAsk = useCallback(
    async (overrideQuery?: string) => {
      const trimmed = (overrideQuery ?? query).trim();
      if (!canAsk || asking) return;
      if (!trimmed) { toast.error('请先输入想测试的客户提问'); return; }
      setAsking(true);
      setBillingBlocked(false);
      setLastAskedQuery(trimmed);
      try {
        const output = await merchantKbApi.askSandbox({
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
        });
        setResult(output);
      } catch (err) {
        if (isBillingBlockError(err)) setBillingBlocked(true);
        else toast.error(err instanceof Error ? err.message : '提问测试失败，请稍后重试');
      } finally {
        setAsking(false);
      }
    },
    [asking, canAsk, enableRerank, includePlatform, kbMap, props.roleCtx.currentStoreId, props.roleCtx.role, query, scoreThreshold, selectedKbId, selectedStoreId, topK],
  );

  const handleQuickAddQa = async () => {
    if (!quickQaKbId || !quickQaQuestion.trim() || !quickQaAnswer.trim()) {
      toast.error('请选择知识库并填写问题与答复');
      return;
    }
    setSavingQa(true);
    try {
      await merchantKbApi.submitQaBatch(quickQaKbId as KbId, {
        sourceChannel: 'zero_hit_convert',
        items: [{ question: quickQaQuestion.trim(), similarQuestions: [], answer: quickQaAnswer.trim(), attachmentFileIds: [] }],
      });
      setQuickQaOpen(false);
      toast.success('标准问答已提交学习，稍候几秒即可再次试问验证');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '提交失败');
    } finally {
      setSavingQa(false);
    }
  };

  const kbOptions = [
    { value: 'ALL', label: '全部可用知识库' },
    ...props.allKbs
      .filter((kb) => kb.status !== 'ARCHIVED')
      .map((kb) => ({ value: kb.id, label: `${kb.name}（${KB_SCOPE_LABELS[kb.scope]}）` })),
  ];

  const leftPane = (
    <div className="space-y-4">
      {!canAsk ? (
        <InlineCallout tone="info">当前账号为只读专员权限，如需使用提问测试请联系老板或店长操作。</InlineCallout>
      ) : null}

      <FormField label="像客户一样向 AI 提问">
        {(control) => (
          <Textarea
            {...control}
            rows={4}
            value={query}
            disabled={!canAsk}
            placeholder="例如：周末带家人过来需要预约吗？停车怎么收费？"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) void runAsk();
            }}
          />
        )}
      </FormField>

      {canAsk ? (
        <div className="flex flex-wrap gap-1.5">
          {SAMPLE_QUESTIONS.map((sample) => (
            <Button key={sample} type="button" variant="secondary" size="sm" onClick={() => { setQuery(sample); void runAsk(sample); }}>
              {sample}
            </Button>
          ))}
        </div>
      ) : null}

      <div className="space-y-3">
        <FormField label="测试知识库范围">
          {(control) => (
            <SelectInput
              id={control.id}
              aria-label="测试知识库范围"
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
          <FormField label="模拟咨询门店">
            {(control) => (
              <SelectInput
                id={control.id}
                aria-label="模拟咨询门店"
                value={selectedStoreId}
                options={[{ value: 'NONE', label: '不指定门店' }, ...props.stores.map((s) => ({ value: s.id, label: s.name }))]}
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
      </div>

      <div>
        <Button type="button" variant="text" size="sm" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((v) => !v)}>
          高级设置
          {advancedOpen ? <ChevronUp className="size-3.5" aria-hidden="true" /> : <ChevronDown className="size-3.5" aria-hidden="true" />}
        </Button>
        {advancedOpen ? (
          <div className="mt-3 space-y-3">
            <FormField label="最多参考资料数">
              {(control) => (
                <SelectInput
                  id={control.id}
                  aria-label="最多参考资料数"
                  value={topK}
                  options={[{ value: '3', label: '最多 3 条' }, { value: '5', label: '最多 5 条' }, { value: '10', label: '最多 10 条' }]}
                  onValueChange={setTopK}
                />
              )}
            </FormField>
            <FormField label="最低匹配门槛">
              {(control) => <RangeSlider id={control.id} ariaLabel="最低匹配门槛" min={0} max={1} step={0.05} value={scoreThreshold} onValueChange={setScoreThreshold} />}
            </FormField>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <Switch checked={enableRerank} onCheckedChange={setEnableRerank} aria-label="开启精准重排" />
                <Text size="label" tone="muted">精准重排</Text>
              </div>
              {selectedKbId === 'ALL' ? (
                <div className="flex items-center gap-2">
                  <Switch checked={includePlatform} onCheckedChange={setIncludePlatform} aria-label="包含已挂载官方行业库" />
                  <Text size="label" tone="muted">包含已挂载官方行业库</Text>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {billingBlocked ? (
        <InlineCallout tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>当前算力积分不足或账户已冻结，暂无法执行提问测试。</span>
            <Button type="button" variant="primary" size="sm" onClick={() => void navigate('/settings/billing')}>前往订阅与账本</Button>
          </div>
        </InlineCallout>
      ) : null}

      <Button type="button" variant="primary" size="sm" disabled={!canAsk} loading={asking} onClick={() => void runAsk()}>
        <Sparkles className="size-3.5" aria-hidden="true" />
        开始试问
      </Button>
    </div>
  );

  const rightPane = asking ? (
    <Surface tone="subtle" radius="lg" border="hairline" padding="md" className="space-y-2">
      <div className="flex items-center gap-2">
        <Bot className="size-4" aria-hidden="true" />
        <Text size="body" weight="medium">AI 正在翻阅知识库并组织回复…</Text>
      </div>
    </Surface>
  ) : !result ? (
    <EmptyState
      icon={<Sparkles className="size-5" aria-hidden="true" />}
      title="看看 AI 会怎么回答你的客户"
      description="在左侧输入客户常问的问题，AI 会根据知识库真实作答；鼠标移到回复里的引用泡泡上即可核对原文出处，发现不对顺手就能改。"
    />
  ) : result.status === 'ZERO_HIT' ? (
    <EmptyState
      icon={<MessageSquarePlus className="size-5" aria-hidden="true" />}
      title="知识库里暂时没有相关资料"
      description="AI 没有找到能回答这个问题的依据，建议直接补充为一条标准问答，下次客户再问就能准确答复。"
      actionLabel={writableKbs.length > 0 ? '立即补充为标准问答' : undefined}
      onAction={
        writableKbs.length > 0
          ? () => {
              setQuickQaKbId(writableKbs[0]?.id ?? '');
              setQuickQaQuestion(lastAskedQuery);
              setQuickQaAnswer('');
              setQuickQaOpen(true);
            }
          : undefined
      }
    />
  ) : (
    <div className="space-y-4">
      <Surface tone="plain" radius="lg" border="hairline" padding="md" className="space-y-3">
        <div className="flex items-center gap-2">
          <Bot className="size-4" aria-hidden="true" />
          <Text size="label" weight="semibold">AI 模拟客服回复</Text>
          <Text size="label" tone="muted">· 悬停或点击文内引用泡泡可核对出处与微调</Text>
        </div>
        <AiMarkdown
          content={result.answer ?? ''}
          citationIndex={citationIndex}
          onInspectKbCitation={(citationKey) => {
            const target = result.citations.find((c) => c.citationKey === citationKey) ?? null;
            if (target) setInspectCitation(target);
          }}
        />
      </Surface>
    </div>
  );

  return (
    <div className="space-y-4">
      <SplitCompareLayout
        ratio="narrow-left"
        left={{ title: '模拟客户提问', subtitle: '输入真实客户问题，验证 AI 的回复口径与资料出处', content: leftPane }}
        right={{ title: 'AI 模拟回复', subtitle: '基于当前知识库实时生成，点击句内引用泡泡可查看与纠错', content: rightPane }}
      />

      <KbCitationInspectModal
        open={Boolean(inspectCitation)}
        onOpenChange={(open) => { if (!open) setInspectCitation(null); }}
        citation={inspectCitation}
        query={lastAskedQuery}
        kbMap={kbMap}
        writableKbs={writableKbs}
        roleCtx={props.roleCtx}
        urls={urls}
        onEnsureAssetUrl={ensureAssetUrl}
        onJumpToQaEdit={props.onJumpToQaEdit}
        onEditedAndRetest={() => void runAsk(lastAskedQuery)}
      />

      <Modal
        open={quickQaOpen}
        onOpenChange={setQuickQaOpen}
        title="立即补充为标准问答"
        description="补充标准答复后，AI 再次遇到同类问题就能直接准确回复。"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setQuickQaOpen(false)}>取消</Button>
            <Button type="button" variant="primary" loading={savingQa} onClick={() => void handleQuickAddQa()}>提交保存</Button>
          </div>
        }
      >
        <div className="space-y-3">
          <FormField label="保存到知识库">
            {(control) => <SelectInput id={control.id} value={quickQaKbId} options={writableKbs.map((k) => ({ value: k.id, label: k.name }))} onValueChange={setQuickQaKbId} />}
          </FormField>
          <FormField label="客户常问的问题">
            {(control) => <TextInput {...control} value={quickQaQuestion} onChange={(e) => setQuickQaQuestion(e.target.value)} />}
          </FormField>
          <FormField label="标准答复话术">
            {(control) => <Textarea {...control} value={quickQaAnswer} rows={5} placeholder="输入希望 AI 回复客户的标准答案…" onChange={(e) => setQuickQaAnswer(e.target.value)} />}
          </FormField>
        </div>
      </Modal>
    </div>
  );
}
