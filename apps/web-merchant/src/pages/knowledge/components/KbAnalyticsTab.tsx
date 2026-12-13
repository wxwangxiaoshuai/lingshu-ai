import { useCallback, useEffect, useMemo, useState } from 'react';
import type { KbId } from '@lingshu/shared';
import {
  Button,
  Card,
  EmptyState,
  FormField,
  InlineCallout,
  Modal,
  PageSkeleton,
  SegmentedControl,
  SelectInput,
  StatCard,
  Tag,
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
  readonly onVerifyInSandbox: (query: string) => void;
}

/** 商家端 Tab 4：知识库效果洞察（7/30 天统计 + 高频零命中一键转标准 Q&A 闭环） */
export function KbAnalyticsTab(props: KbAnalyticsTabProps) {
  const [days, setDays] = useState<'7' | '30'>('7');
  const [data, setData] = useState<MerchantKbAnalyticsDto | null>(null);
  const [loading, setLoading] = useState(true);

  const [convertQuery, setConvertQuery] = useState<string | null>(null);
  const [targetKbId, setTargetKbId] = useState<string>('');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadAnalytics = useCallback(async (targetDays: 7 | 30) => {
    setLoading(true);
    try {
      const res = await merchantKbApi.getAnalyticsOverview(targetDays);
      setData(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载效果洞察失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAnalytics(days === '30' ? 30 : 7);
  }, [days, loadAnalytics]);

  const kbNameMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const kb of props.allKbs) map[kb.id] = kb.name;
    return map;
  }, [props.allKbs]);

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
        items: [
          {
            question: qText,
            similarQuestions: [],
            answer: answer.trim(),
            attachmentFileIds: [],
          },
        ],
      });
      setConvertQuery(null);
      toast.success('已转为标准 Q&A，可在召回测试中验证命中效果', {
        action: {
          label: '去召回测试',
          onClick: () => props.onVerifyInSandbox(qText),
        },
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '提交失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !data) return <PageSkeleton variant="dashboard" />;

  const hasSearches = Boolean(data && data.totalSearches > 0);
  const zeroHitRate = hasSearches && data ? `${(data.zeroHitRateBps / 100).toFixed(1)}%` : '—';
  const p95Latency = hasSearches && data ? `${data.p95LatencyMs} ms` : '—';

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <Text size="body" tone="muted">
          统计数字员工与在线客服调用知识库的真实命中表现，及时补齐高频未答问题。
        </Text>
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

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="总检索次数" value={String(data?.totalSearches ?? 0)} />
        <StatCard label="零命中次数" value={String(data?.zeroHitCount ?? 0)} />
        <StatCard label="零命中率" value={zeroHitRate} />
        <StatCard label="P95 检索耗时" value={p95Latency} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="space-y-3">
          <Text as="h3" size="section" weight="semibold">
            Top 10 高频零命中问题
          </Text>
          {!data || data.topZeroHitQueries.length === 0 ? (
            <EmptyState title="暂无零命中问题" description="当前统计周期内客户提问均能找到对应参考资料。" />
          ) : (
            <div className="space-y-2">
              {data.topZeroHitQueries.map((item, idx) => (
                <div
                  key={`${item.querySummary}-${idx}`}
                  className="flex items-center justify-between gap-3 py-1.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Tag tone="gray">{idx + 1}</Tag>
                    <Text size="body" truncate>
                      {item.querySummary}
                    </Text>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Text size="label" tone="muted" mono>
                      {item.count} 次
                    </Text>
                    <Button
                      type="button"
                      variant="text"
                      size="sm"
                      onClick={() => openConvert(item.querySummary)}
                    >
                      转为标准 Q&A
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="space-y-3">
          <Text as="h3" size="section" weight="semibold">
            Top 10 高频命中文档
          </Text>
          {!data || data.topHitDocuments.length === 0 ? (
            <EmptyState title="暂无命中文档记录" description="数字员工开始检索知识库后将在此展示最常被引用的资料。" />
          ) : (
            <div className="space-y-2">
              {data.topHitDocuments.map((doc, idx) => (
                <div
                  key={doc.documentId}
                  className="flex items-center justify-between gap-3 py-1.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <Tag tone="blue">{idx + 1}</Tag>
                      <Text size="body" weight="medium" truncate>
                        {doc.title}
                      </Text>
                    </div>
                    <Text size="label" tone="muted" truncate>
                      {kbNameMap[doc.kbId] ?? '自有知识库'} · 最近命中 {formatDateTime(doc.lastHitAt)}
                    </Text>
                  </div>
                  <Text size="label" weight="semibold" mono>
                    {doc.hitCount} 次
                  </Text>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Modal
        open={Boolean(convertQuery)}
        onOpenChange={(open) => {
          if (!open) setConvertQuery(null);
        }}
        title="零命中问题转为标准 Q&A"
        description="补充标准答复后，数字员工再次遇到同类问题将直接精准回答。"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConvertQuery(null)}>
              取消
            </Button>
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
              当前没有可写的活跃自有知识库，请先前往「知识库」标签页新建知识库后再录入标准 Q&A。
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
                {(control) => (
                  <TextInput
                    {...control}
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                  />
                )}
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
