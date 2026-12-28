import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { KbId } from '@lingshu/shared';
import {
  Button,
  EmptyState,
  FormField,
  Heading,
  InlineCallout,
  KnowledgeLightList,
  KnowledgeLightRow,
  KnowledgeMetricBar,
  KnowledgeRankTrack,
  Modal,
  PageSkeleton,
  SegmentedControl,
  SelectInput,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { merchantKbApi, type MerchantKbAnalyticsDto, type MerchantKbDto } from '../../../api/kb-api';
import { canWriteKb, formatDateTime, type KbRoleContext } from '../kb-permissions';

interface KbAnalyticsTabProps {
  readonly roleCtx: KbRoleContext;
  readonly allKbs: readonly MerchantKbDto[];
  readonly onVerifyInSandbox: (query: string, kbId: string) => void;
  readonly onOpenKb: (kbId: KbId) => void;
}

/** 商家端 Tab 4：使用效果（业务化 4 联指标 + 未答上来问题一键补问答 + 高频引用资料可点击跳转） */
export function KbAnalyticsTab(props: KbAnalyticsTabProps) {
  const [days, setDays] = useState<'7' | '30'>('7');
  const [data, setData] = useState<MerchantKbAnalyticsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [convertQuery, setConvertQuery] = useState<string | null>(null);
  const [targetKbId, setTargetKbId] = useState<string>('');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const request = useRef(0);

  const loadAnalytics = useCallback(async (targetDays: 7 | 30) => {
    const seq = ++request.current;
    setLoading(true);
    try {
      const res = await merchantKbApi.getAnalyticsOverview(targetDays);
      if (seq !== request.current) return;
      setLoadError('');
      setData(res);
    } catch (err) {
      if (seq === request.current) setLoadError(err instanceof Error ? err.message : '加载使用效果失败');
    } finally {
      if (seq === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAnalytics(days === '30' ? 30 : 7);
  }, [days, loadAnalytics]);

  const kbNameMap = useMemo(() => Object.fromEntries(props.allKbs.map((kb) => [kb.id, kb.name])), [props.allKbs]);
  const writableKbs = useMemo(
    () => props.allKbs.filter((kb) => kb.status === 'ACTIVE' && canWriteKb(props.roleCtx, kb)),
    [props.allKbs, props.roleCtx],
  );
  const totalDocs = useMemo(() => props.allKbs.reduce((sum, kb) => sum + kb.docCount, 0), [props.allKbs]);

  const openConvert = (querySummary: string) => {
    setConvertQuery(querySummary);
    setQuestion(querySummary);
    setAnswer('');
    setTargetKbId(writableKbs[0]?.id ?? '');
  };

  const handleConvertSubmit = async () => {
    if (!targetKbId || !question.trim() || !answer.trim()) {
      toast.error('请选择目标知识库并填写问题与标准答复');
      return;
    }
    setSubmitting(true);
    try {
      const qText = question.trim();
      await merchantKbApi.submitQaBatch(targetKbId as KbId, {
        sourceChannel: 'zero_hit_convert',
        items: [{ question: qText, similarQuestions: [], answer: answer.trim(), attachmentFileIds: [] }],
      });
      setConvertQuery(null);
      toast.success('标准问答已提交学习，完成后可前往提问测试验证', {
        action: { label: '去提问测试', onClick: () => props.onVerifyInSandbox(qText, targetKbId) },
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '提交失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  if (loadError && !loading) {
    return (
      <InlineCallout tone="error">
        {loadError}
        <Button variant="text" onClick={() => void loadAnalytics(days === '30' ? 30 : 7)}>重新加载</Button>
      </InlineCallout>
    );
  }
  if (loading) return <PageSkeleton variant="dashboard" />;

  const hasSearches = Boolean(data && data.totalSearches > 0);
  const hitRate = hasSearches && data ? `${((10_000 - data.zeroHitRateBps) / 100).toFixed(1)}%` : '—';
  const maxHitCount = Math.max(1, ...(data?.topHitDocuments.map((d) => d.hitCount) ?? [1]));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level={2} size="section">知识库服务表现</Heading>
        <SegmentedControl
          aria-label="统计时间范围"
          value={days}
          onValueChange={(v) => setDays(v as '7' | '30')}
          options={[
            { value: '7', label: '近 7 天' },
            { value: '30', label: '近 30 天' },
          ]}
        />
      </div>

      <KnowledgeMetricBar
        items={[
          { key: 'total', label: '累计回答引用', value: (data?.totalSearches ?? 0).toLocaleString() },
          { key: 'rate', label: '知识命中率', value: hitRate },
          { key: 'zero', label: '未答上来（盲区）', value: (data?.zeroHitCount ?? 0).toLocaleString() },
          { key: 'docs', label: '已收录资料', value: totalDocs.toLocaleString() },
        ]}
      />

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        <section aria-label="高频未答上来的问题" className="space-y-3">
          <Heading level={3} size="section">高频未答上来的问题</Heading>
          {!data || data.topZeroHitQueries.length === 0 ? (
            <EmptyState
              title="暂无知识盲区"
              description={hasSearches ? '本周期内客户的提问都已从知识库找到参考依据。' : '数字员工开始使用知识库接待后，没答上来的问题会自动汇总在这里。'}
            />
          ) : (
            <KnowledgeLightList>
              {data.topZeroHitQueries.map((item, idx) => (
                <KnowledgeLightRow key={`${item.querySummary}-${idx}`}>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <Text as="p" size="body" className="break-words">{item.querySummary}</Text>
                    <Text as="p" size="label" tone="muted" mono>被问到 {item.count} 次</Text>
                  </div>
                  {writableKbs.length > 0 ? (
                    <Button type="button" variant="text" size="sm" onClick={() => openConvert(item.querySummary)}>
                      补充为标准问答
                    </Button>
                  ) : null}
                </KnowledgeLightRow>
              ))}
            </KnowledgeLightList>
          )}
        </section>

        <section aria-label="最常被引用的资料" className="space-y-3">
          <Heading level={3} size="section">最常被引用的资料</Heading>
          {!data || data.topHitDocuments.length === 0 ? (
            <EmptyState title="暂无引用记录" description="数字员工开始查阅知识库后，最常帮上忙的资料会显示在这里。" />
          ) : (
            <KnowledgeLightList>
              {data.topHitDocuments.map((doc) => (
                <KnowledgeLightRow key={doc.documentId}>
                  <div className="min-w-0 flex-1 space-y-1">
                    <Button
                      type="button"
                      variant="text"
                      size="sm"
                      className="max-w-full justify-start px-0 text-left"
                      onClick={() => props.onOpenKb(doc.kbId)}
                    >
                      <span className="truncate">{doc.title}</span>
                      <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
                    </Button>
                    <Text as="p" size="label" tone="muted" truncate>
                      {kbNameMap[doc.kbId] ?? '自有知识库'} · 最近引用 {formatDateTime(doc.lastHitAt)}
                    </Text>
                    <KnowledgeRankTrack ratio={doc.hitCount / maxHitCount} label={`${doc.title} 引用占比`} />
                  </div>
                  <Text size="label" weight="semibold" mono>{doc.hitCount} 次</Text>
                </KnowledgeLightRow>
              ))}
            </KnowledgeLightList>
          )}
        </section>
      </div>

      <Modal
        open={Boolean(convertQuery)}
        onOpenChange={(open) => { if (!open) setConvertQuery(null); }}
        title="补充为标准问答"
        description="补充标准答复后，数字员工再次遇到同类问题就能直接准确回复。"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConvertQuery(null)}>取消</Button>
            <Button type="button" variant="primary" disabled={writableKbs.length === 0} loading={submitting} onClick={() => void handleConvertSubmit()}>
              提交保存
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {writableKbs.length === 0 ? (
            <InlineCallout tone="warn">当前没有可写的活跃自有知识库，请先在「我的知识库」新建知识库后再录入标准问答。</InlineCallout>
          ) : (
            <>
              <FormField label="保存到知识库">
                {(control) => <SelectInput id={control.id} value={targetKbId} options={writableKbs.map((k) => ({ value: k.id, label: k.name }))} onValueChange={setTargetKbId} />}
              </FormField>
              <FormField label="客户常问的问题">
                {(control) => <TextInput {...control} value={question} onChange={(e) => setQuestion(e.target.value)} />}
              </FormField>
              <FormField label="标准答复话术">
                {(control) => <Textarea {...control} value={answer} rows={5} placeholder="请输入针对该问题的标准答复话术…" onChange={(e) => setAnswer(e.target.value)} />}
              </FormField>
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
