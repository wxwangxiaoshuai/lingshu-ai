import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
}

/** 商家端 Tab 4：知识库效果洞察（无边框 4 联指标带 + 高频零命中转问答 + 高频命中占比条） */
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
      if (seq === request.current) setLoadError(err instanceof Error ? err.message : '加载效果洞察失败');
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

  const openConvert = (querySummary: string) => {
    setConvertQuery(querySummary);
    setQuestion(querySummary);
    setAnswer('');
    setTargetKbId(writableKbs[0]?.id ?? '');
  };

  const handleConvertSubmit = async () => {
    if (!targetKbId || !question.trim() || !answer.trim()) {
      toast.error('请选择目标知识库并填写标准问与标准答复');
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
      toast.success('标准问答已提交，解析完成后可验证召回效果', {
        action: { label: '去召回测试', onClick: () => props.onVerifyInSandbox(qText, targetKbId) },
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
  const zeroHitRate = hasSearches && data ? `${(data.zeroHitRateBps / 100).toFixed(1)}%` : '—';
  const p95Latency = hasSearches && data ? `${data.p95LatencyMs} ms` : '—';
  const maxHitCount = Math.max(1, ...(data?.topHitDocuments.map((d) => d.hitCount) ?? [1]));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level={2} size="section">检索表现</Heading>
        <SegmentedControl
          aria-label="统计时间窗口"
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
          { key: 'total', label: '总检索次数', value: (data?.totalSearches ?? 0).toLocaleString() },
          { key: 'zero', label: '零命中次数', value: (data?.zeroHitCount ?? 0).toLocaleString() },
          { key: 'rate', label: '零命中率', value: zeroHitRate },
          { key: 'p95', label: 'P95 检索耗时', value: p95Latency },
        ]}
      />

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        <section aria-label="高频零命中问题" className="space-y-3">
          <Heading level={3} size="section">高频零命中问题</Heading>
          {!data || data.topZeroHitQueries.length === 0 ? (
            <EmptyState
              title="暂无零命中问题"
              description={hasSearches ? '本周期内的提问均有检索结果。' : '本周期暂无检索记录。'}
            />
          ) : (
            <KnowledgeLightList>
              {data.topZeroHitQueries.map((item, idx) => (
                <KnowledgeLightRow key={`${item.querySummary}-${idx}`}>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <Text as="p" size="body" className="break-words">{item.querySummary}</Text>
                    <Text as="p" size="label" tone="muted" mono>{item.count} 次</Text>
                  </div>
                  {writableKbs.length > 0 ? (
                    <Button type="button" variant="text" size="sm" onClick={() => openConvert(item.querySummary)}>
                      转为标准问答
                    </Button>
                  ) : null}
                </KnowledgeLightRow>
              ))}
            </KnowledgeLightList>
          )}
        </section>

        <section aria-label="高频命中文档" className="space-y-3">
          <Heading level={3} size="section">高频命中文档</Heading>
          {!data || data.topHitDocuments.length === 0 ? (
            <EmptyState title="暂无命中文档记录" description="数字员工开始检索知识库后将在此展示最常被引用的资料。" />
          ) : (
            <KnowledgeLightList>
              {data.topHitDocuments.map((doc) => (
                <KnowledgeLightRow key={doc.documentId}>
                  <div className="min-w-0 flex-1 space-y-1">
                    <Text as="p" size="body" weight="medium" truncate>{doc.title}</Text>
                    <Text as="p" size="label" tone="muted" truncate>
                      {kbNameMap[doc.kbId] ?? '自有知识库'} · 最近命中 {formatDateTime(doc.lastHitAt)}
                    </Text>
                    <KnowledgeRankTrack ratio={doc.hitCount / maxHitCount} label={`${doc.title} 命中占比`} />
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
        title="零命中问题转为标准问答"
        description="补充标准答复后，数字员工再次遇到同类问题将直接精准回答。"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConvertQuery(null)}>取消</Button>
            <Button
              type="button"
              variant="primary"
              disabled={writableKbs.length === 0}
              loading={submitting}
              onClick={() => void handleConvertSubmit()}
            >
              提交入库
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {writableKbs.length === 0 ? (
            <InlineCallout tone="warn">
              当前没有可写的活跃自有知识库，请先前往「知识库」标签页新建知识库后再录入标准问答。
            </InlineCallout>
          ) : (
            <>
              <FormField label="目标知识库">
                {(control) => (
                  <SelectInput
                    id={control.id}
                    value={targetKbId}
                    options={writableKbs.map((k) => ({ value: k.id, label: k.name }))}
                    onValueChange={setTargetKbId}
                  />
                )}
              </FormField>
              <FormField label="标准问">
                {(control) => <TextInput {...control} value={question} onChange={(e) => setQuestion(e.target.value)} />}
              </FormField>
              <FormField label="标准答复">
                {(control) => (
                  <Textarea
                    {...control}
                    value={answer}
                    rows={5}
                    placeholder="请输入针对该问题的标准答复话术…"
                    onChange={(e) => setAnswer(e.target.value)}
                  />
                )}
              </FormField>
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
