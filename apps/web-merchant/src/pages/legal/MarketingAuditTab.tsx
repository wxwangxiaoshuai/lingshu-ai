import { useCallback, useEffect, useState } from 'react';
import { LEGAL_COPY, type LegalMarketingPlatform } from '@lingshu/shared';
import {
  Button,
  DataTable,
  Heading,
  InlineCallout,
  Modal,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  Textarea,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { CheckCircle2, Plus, ShieldCheck, Sparkles } from 'lucide-react';
import { merchantLegalApi, type LegalMarketingAuditDto } from '../../api/legal-api';

const PLATFORM_OPTIONS: readonly { value: LegalMarketingPlatform; label: string }[] = [
  { value: 'DOUYIN', label: '抖音' },
  { value: 'XHS', label: '小红书' },
  { value: 'MEITUAN', label: '美团/大众点评' },
  { value: 'WECHAT', label: '微信朋友圈/视频号' },
  { value: 'OFFLINE', label: '线下门店海报/菜单' },
];

const VERDICT_META = {
  PASS: { label: '安全通过', tone: 'green' as const },
  WARN: { label: '建议微调', tone: 'orange' as const },
  BLOCK: { label: '高危拦截', tone: 'red' as const },
};

const CHANNEL_LABELS = {
  LEGAL_PAGE: '法务合规页',
  VIRAL: '追爆中心',
  GEO: 'AI 搜索获客',
  WORKBENCH: '总管家对话',
};

/** 905 Tab 2：营销合规深审、双版改写、0 积分 DFA 复检与原子高危词反哺 980 */
export function MarketingAuditTab({ canPushWords }: { readonly canPushWords: boolean }) {
  const [text, setText] = useState('');
  const [platform, setPlatform] = useState<LegalMarketingPlatform>('DOUYIN');
  const [running, setRunning] = useState(false);
  const [current, setCurrent] = useState<LegalMarketingAuditDto | null>(null);
  const [rewriteTab, setRewriteTab] = useState<'engaging' | 'safe'>('engaging');
  const [editedText, setEditedText] = useState('');
  const [rechecking, setRechecking] = useState(false);
  const [recheckPassed, setRecheckPassed] = useState<boolean | null>(null);

  const [pushModalOpen, setPushModalOpen] = useState(false);
  const [pushing, setPushing] = useState(false);

  const [history, setHistory] = useState<readonly LegalMarketingAuditDto[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    setHistoryError(null);
    try {
      const res = await merchantLegalApi.listMarketingAudits(1, 20);
      setHistory(res.items);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : '加载营销留痕历史失败，请稍后重试');
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  async function handleRunAudit() {
    if (!text.trim()) {
      toast.warning('请先输入待体检的推广文案或活动规则');
      return;
    }
    setRunning(true);
    setRecheckPassed(null);
    try {
      const res = await merchantLegalApi.runMarketingAudit({
        text: text.trim(),
        platform,
        sourceChannel: 'LEGAL_PAGE',
        idempotencyKey: `mkt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      });
      setCurrent(res);
      setEditedText(res.rewrites.engaging || res.rewrites.safe || res.inputText);
      toast.success('营销合规深审已完成并自动留痕');
      void loadHistory();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '合规深审失败，请稍后重试');
    } finally {
      setRunning(false);
    }
  }

  async function handleRecheck() {
    if (!current || !editedText.trim()) return;
    setRechecking(true);
    try {
      const res = await merchantLegalApi.dfaRecheck(current.id, {
        editedText,
        platform: current.platform,
      });
      setRecheckPassed(res.passed);
      if (res.passed) {
        toast.success('0 积分词库复检通过，未命中违禁词');
      } else {
        toast.warning(`仍命中 ${res.hits.length} 处高危词，请继续微调`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '复检失败');
    } finally {
      setRechecking(false);
    }
  }

  async function handlePushWords() {
    if (!current || current.extractedAtomicWords.length === 0) return;
    setPushing(true);
    try {
      const res = await merchantLegalApi.pushWordsToCompliance(
        current.id,
        current.extractedAtomicWords,
      );
      toast.success(
        `已写入 ${res.addedCount} 个企业禁用词${res.skippedWords.length > 0 ? `（跳过 ${res.skippedWords.length} 个已有词）` : ''}`,
      );
      setPushModalOpen(false);
      void loadHistory();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '写入企业词库失败');
    } finally {
      setPushing(false);
    }
  }

  const columns: DataTableColumn<LegalMarketingAuditDto>[] = [
    {
      key: 'inputText',
      header: '送审文案摘要',
      cell: (row) => (
        <div className="max-w-md truncate">
          <Text size="label">{row.inputText}</Text>
        </div>
      ),
    },
    {
      key: 'sourceChannel',
      header: '来源渠道',
      cell: (row) => <Text size="label" tone="muted">{CHANNEL_LABELS[row.sourceChannel]}</Text>,
    },
    {
      key: 'verdict',
      header: '体检结论',
      cell: (row) => {
        const m = VERDICT_META[row.verdict];
        return <StatusBadge tone={m.tone}>{m.label}</StatusBadge>;
      },
    },
    {
      key: 'createdAt',
      header: '送审时间',
      cell: (row) => <Text size="label" tone="muted">{new Date(row.createdAt).toLocaleString('zh-CN')}</Text>,
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (row) => (
        <Button
          variant="text"
          size="sm"
          onClick={() => {
            setCurrent(row);
            setEditedText(row.rewrites.engaging || row.rewrites.safe || row.inputText);
            setRecheckPassed(null);
          }}
        >
          查看详情
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Surface className="space-y-3 p-4">
          <Heading level={3}>营销图文与活动规则深度体检</Heading>
          <SelectInput
            aria-label="选择拟发布渠道"
            value={platform}
            onValueChange={(v) => setPlatform(v as LegalMarketingPlatform)}
            options={[...PLATFORM_OPTIONS]}
          />
          <Textarea
            aria-label="输入待体检的推广文案或活动规则"
            placeholder="粘贴抖音/小红书推广文案、美团团购页卖点或门店促销规则，AI 将结合广告法与真实市监罚单深度排查…"
            rows={7}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="flex items-center justify-between gap-2">
            <Text size="label" tone="muted">
              每次深审含法条罚单与双版改写（5 积分，体验版含 3 次免费）
            </Text>
            <Button variant="primary" disabled={running} onClick={() => void handleRunAudit()}>
              <Sparkles size={14} aria-hidden="true" />
              {running ? '深审中…' : '开始合规深审'}
            </Button>
          </div>
        </Surface>

        <Surface className="space-y-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <Heading level={3}>体检结论与安全改写</Heading>
            {current && (
              <StatusBadge tone={VERDICT_META[current.verdict].tone}>
                {VERDICT_META[current.verdict].label}
              </StatusBadge>
            )}
          </div>

          {!current ? (
            <div className="py-10 text-center">
              <Text tone="muted">在左侧输入文案发起深审后，这里将展示风险依据、双版改写与原子词反哺入口。</Text>
            </div>
          ) : (
            <div className="space-y-3">
              {current.authorityDegraded && (
                <InlineCallout tone="warn">
                  法规检索已降级：{LEGAL_COPY.AUTHORITY_DEGRADED}
                </InlineCallout>
              )}

              {current.semanticFindings.length > 0 && (
                <div className="space-y-2">
                  {current.semanticFindings.map((f) => (
                    <div key={f.findingId} className="space-y-1">
                      <div className="flex items-center gap-2">
                        <StatusBadge tone={f.severity === 'BLOCK' ? 'red' : 'orange'}>
                          {f.severity === 'BLOCK' ? '高危' : '提醒'}
                        </StatusBadge>
                        <Text size="label" weight="medium">命中：“{f.quote}”</Text>
                      </div>
                      <Text size="label" tone="muted">{f.reason}</Text>
                    </div>
                  ))}
                </div>
              )}

              <SegmentedControl
                aria-label="切换安全改写版本"
                value={rewriteTab}
                onValueChange={(v) => {
                  const next = v as 'engaging' | 'safe';
                  setRewriteTab(next);
                  setEditedText(next === 'engaging' ? current.rewrites.engaging : current.rewrites.safe);
                  setRecheckPassed(null);
                }}
                options={[
                  { value: 'engaging', label: '种草版改写' },
                  { value: 'safe', label: '稳妥版改写' },
                ]}
              />

              <Textarea
                aria-label="微调后的合规文案"
                rows={4}
                value={editedText}
                onChange={(e) => {
                  setEditedText(e.target.value);
                  setRecheckPassed(null);
                }}
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Button variant="secondary" size="sm" disabled={rechecking} onClick={() => void handleRecheck()}>
                    <ShieldCheck size={14} aria-hidden="true" />
                    {rechecking ? '复检中…' : '0 积分词库复检'}
                  </Button>
                  {recheckPassed === true && (
                    <StatusBadge tone="green">
                      <CheckCircle2 size={12} aria-hidden="true" /> 复检已通过
                    </StatusBadge>
                  )}
                </div>

                {canPushWords && current.extractedAtomicWords.length > 0 && (
                  <Button variant="text" size="sm" onClick={() => setPushModalOpen(true)}>
                    <Plus size={14} aria-hidden="true" />
                    一键加入企业禁用词库（{current.extractedAtomicWords.length} 词）
                  </Button>
                )}
              </div>

              {current.promoRules && (
                <Text size="label" tone="muted">{current.promoRules}</Text>
              )}
            </div>
          )}
        </Surface>
      </div>

      <Surface className="space-y-3 p-4">
        <Heading level={3}>全来源营销合规留痕档案</Heading>
        {historyError && (
          <InlineCallout tone="error">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="label">{historyError}</Text>
              <Button variant="secondary" size="sm" onClick={() => void loadHistory()}>
                重新加载
              </Button>
            </div>
          </InlineCallout>
        )}
        <DataTable
          label="全来源营销合规留痕档案"
          columns={columns}
          rows={[...history]}
          getRowKey={(r) => r.id}
          loading={loadingHistory}
          emptyText="暂无营销合规深审留痕记录"
        />
      </Surface>

      <Modal
        open={pushModalOpen}
        onOpenChange={setPushModalOpen}
        title="反哺企业禁用词库确认"
        size="md"
      >
        <div className="space-y-4">
          <Text size="label" tone="muted">
            以下由 AI 提炼的原子高危短词将批量写入企业黑名单词库（已有词条自动跳过），后续全店发稿自动拦截：
          </Text>
          <div className="flex flex-wrap gap-2">
            {(current?.extractedAtomicWords ?? []).map((w) => (
              <StatusBadge key={w} tone="red">{w}</StatusBadge>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setPushModalOpen(false)}>取消</Button>
            <Button variant="primary" disabled={pushing} onClick={() => void handlePushWords()}>
              {pushing ? '写入中…' : '确认写入企业词库'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
