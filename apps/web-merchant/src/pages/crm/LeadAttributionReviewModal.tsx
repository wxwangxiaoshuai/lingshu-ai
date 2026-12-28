import { useEffect, useState } from 'react';
import type { LeadAttributionSummaryDto, LeadStatus, StoreId } from '@lingshu/shared';
import {
  Button,
  DataTable,
  Heading,
  Modal,
  PageSkeleton,
  Progress,
  SegmentedControl,
  Surface,
  Text,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { merchantLeadApi } from './lead-api';

type ReviewGroupBy = 'sourceChannel' | 'intentTag' | 'sourceObject' | 'storeId';

const GROUP_HEADER: Readonly<Record<ReviewGroupBy, string>> = {
  sourceChannel: '来源渠道',
  intentTag: '意向词',
  sourceObject: '来源内容 / 页面',
  storeId: '归属门店',
};

interface LeadAttributionReviewModalProps {
  readonly open: boolean;
  readonly storeId?: StoreId;
  readonly initialRange?: '7d' | '30d' | 'all';
  readonly onClose: () => void;
  readonly onDrillDownStatus?: (status: LeadStatus) => void;
}

export function LeadAttributionReviewModal({
  open,
  storeId,
  initialRange = '30d',
  onClose,
  onDrillDownStatus,
}: LeadAttributionReviewModalProps) {
  const [range, setRange] = useState<'7d' | '30d' | 'all'>(initialRange);
  const [model, setModel] = useState<'FIRST_TOUCH' | 'LAST_TOUCH'>('FIRST_TOUCH');
  const [groupBy, setGroupBy] = useState<ReviewGroupBy>('sourceChannel');
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<LeadAttributionSummaryDto | null>(null);

  useEffect(() => {
    if (open) setRange(initialRange);
  }, [open, initialRange]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    merchantLeadApi
      .getSummary({ storeId, range, attributionModel: model, groupBy })
      .then((res) => {
        if (!cancelled) setSummary(res);
      })
      .catch((err) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : '加载渠道复盘数据失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, storeId, range, model, groupBy]);

  const groupColumns: DataTableColumn<LeadAttributionSummaryDto['groups'][number]>[] = [
    { key: 'groupLabel', header: GROUP_HEADER[groupBy], cell: (r) => <Text weight="medium">{r.groupLabel}</Text> },
    { key: 'totalCount', header: '总线索', align: 'right', numeric: true, cell: (r) => <Text mono>{r.totalCount}</Text> },
    { key: 'validCount', header: '有效线索', align: 'right', numeric: true, cell: (r) => <Text mono>{r.validCount}</Text> },
    { key: 'qualifiedCount', header: '高意向', align: 'right', numeric: true, cell: (r) => <Text mono>{r.qualifiedCount}</Text> },
    { key: 'wonCount', header: '成交单数', align: 'right', numeric: true, cell: (r) => <Text mono>{r.wonCount}</Text> },
    {
      key: 'totalDealAmountCents',
      header: '已核算金额',
      align: 'right',
      numeric: true,
      cell: (r) => <Text mono>¥{(r.totalDealAmountCents / 100).toLocaleString('zh-CN')}</Text>,
    },
    {
      key: 'validConversionRate',
      header: '有效转化率',
      align: 'right',
      numeric: true,
      cell: (r) => <Text mono>{(r.validConversionRate * 100).toFixed(1)}%</Text>,
    },
  ];

  const totalLost = (summary?.lostReasons ?? []).reduce((acc, i) => acc + i.count, 0);
  const totalInvalid = (summary?.invalidReasons ?? []).reduce((acc, i) => acc + i.count, 0);

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="渠道转化复盘与流失分析"
      size="lg"
      viewport="stable"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            aria-label="复盘维度"
            value={groupBy}
            onValueChange={(v) => setGroupBy(v as ReviewGroupBy)}
            options={[
              { value: 'sourceChannel', label: '按来源渠道' },
              { value: 'intentTag', label: '按意向词' },
              { value: 'sourceObject', label: '按来源内容' },
              { value: 'storeId', label: '按归属门店' },
            ]}
          />
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              aria-label="归因口径"
              value={model}
              onValueChange={(v) => setModel(v as 'FIRST_TOUCH' | 'LAST_TOUCH')}
              options={[
                { value: 'FIRST_TOUCH', label: '按首次来源' },
                { value: 'LAST_TOUCH', label: '按最近互动' },
              ]}
            />
            <SegmentedControl
              aria-label="复盘时间范围"
              value={range}
              onValueChange={(v) => setRange(v as '7d' | '30d' | 'all')}
              options={[
                { value: '7d', label: '近 7 天' },
                { value: '30d', label: '近 30 天' },
                { value: 'all', label: '全部' },
              ]}
            />
          </div>
        </div>

        {loading || !summary ? (
          <PageSkeleton variant="table" />
        ) : (
          <div className="space-y-5">
            <div className="space-y-2">
              <Heading level={4} size="section">{GROUP_HEADER[groupBy]}转化漏斗排行</Heading>
              <DataTable
                label="转化漏斗排行"
                columns={groupColumns}
                rows={summary.groups}
                getRowKey={(r) => r.groupKey}
                emptyText="当前时间范围内暂无复盘数据"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <Heading level={4} size="section">客户流失原因分布</Heading>
                  {onDrillDownStatus && totalLost > 0 ? (
                    <Button size="sm" variant="text" onClick={() => onDrillDownStatus('LOST')}>
                      查看已流失线索
                    </Button>
                  ) : null}
                </div>
                {summary.lostReasons.length === 0 ? (
                  <Text size="label" tone="muted">暂无流失原因记录</Text>
                ) : (
                  <div className="space-y-2.5">
                    {summary.lostReasons.map((item) => {
                      const pct = totalLost > 0 ? Math.round((item.count / totalLost) * 100) : 0;
                      return (
                        <div key={item.reason} className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <Text size="label">{item.label}</Text>
                            <Text size="label" mono tone="muted">{item.count} 单（{pct}%）</Text>
                          </div>
                          <Progress value={pct} aria-label={`${item.label}占比 ${pct}%`} />
                        </div>
                      );
                    })}
                  </div>
                )}
              </Surface>

              <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <Heading level={4} size="section">无效线索原因分布</Heading>
                  {onDrillDownStatus && totalInvalid > 0 ? (
                    <Button size="sm" variant="text" onClick={() => onDrillDownStatus('INVALID')}>
                      查看无效线索
                    </Button>
                  ) : null}
                </div>
                {summary.invalidReasons.length === 0 ? (
                  <Text size="label" tone="muted">暂无无效线索记录</Text>
                ) : (
                  <div className="space-y-2.5">
                    {summary.invalidReasons.map((item) => {
                      const pct = totalInvalid > 0 ? Math.round((item.count / totalInvalid) * 100) : 0;
                      return (
                        <div key={item.reason} className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <Text size="label">{item.label}</Text>
                            <Text size="label" mono tone="muted">{item.count} 条（{pct}%）</Text>
                          </div>
                          <Progress value={pct} aria-label={`${item.label}占比 ${pct}%`} />
                        </div>
                      );
                    })}
                  </div>
                )}
              </Surface>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
