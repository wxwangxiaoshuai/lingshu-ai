import { useEffect, useState } from 'react';
import type { LeadAttributionSummaryDto, StoreId } from '@lingshu/shared';
import {
  DataTable,
  Heading,
  Modal,
  PageSkeleton,
  SegmentedControl,
  Surface,
  Text,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { merchantLeadApi } from './lead-api';

interface LeadAttributionReviewModalProps {
  readonly open: boolean;
  readonly storeId?: StoreId;
  readonly onClose: () => void;
}

export function LeadAttributionReviewModal({ open, storeId, onClose }: LeadAttributionReviewModalProps) {
  const [range, setRange] = useState<'7d' | '30d' | 'all'>('30d');
  const [model, setModel] = useState<'FIRST_TOUCH' | 'LAST_TOUCH'>('FIRST_TOUCH');
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<LeadAttributionSummaryDto | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    merchantLeadApi
      .getSummary({ storeId, range, attributionModel: model, groupBy: 'sourceChannel' })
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
  }, [open, storeId, range, model]);

  const groupColumns: DataTableColumn<LeadAttributionSummaryDto['groups'][number]>[] = [
    { key: 'groupLabel', header: '来源渠道', cell: (r) => <Text weight="medium">{r.groupLabel}</Text> },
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

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="渠道转化复盘与流失归因"
      size="lg"
      viewport="stable"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            aria-label="归因口径"
            value={model}
            onValueChange={(v) => setModel(v as 'FIRST_TOUCH' | 'LAST_TOUCH')}
            options={[
              { value: 'FIRST_TOUCH', label: '首触归功（默认）' },
              { value: 'LAST_TOUCH', label: '末触归功' },
            ]}
          />
          <SegmentedControl
            aria-label="复盘时间范围"
            value={range}
            onValueChange={(v) => setRange(v as '7d' | '30d' | 'all')}
            options={[
              { value: '7d', label: '近 7 天' },
              { value: '30d', label: '近 30 天' },
              { value: 'all', label: '全部时间' },
            ]}
          />
        </div>

        {loading || !summary ? (
          <PageSkeleton variant="table" />
        ) : (
          <div className="space-y-5">
            <div className="space-y-2">
              <Heading level={4} size="section">来源渠道转化漏斗排行</Heading>
              <DataTable
                label="来源渠道转化漏斗排行"
                columns={groupColumns}
                rows={summary.groups}
                getRowKey={(r) => r.groupKey}
                emptyText="当前时间范围内暂无渠道数据"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-2">
                <Heading level={4} size="section">真实流失抗拒点 Top（反哺知识库/话术）</Heading>
                {summary.lostReasons.length === 0 ? (
                  <Text size="label" tone="muted">暂无流失原因记录</Text>
                ) : (
                  summary.lostReasons.map((item) => (
                    <div key={item.reason} className="flex items-center justify-between">
                      <Text size="body">{item.label}</Text>
                      <Text size="body" mono weight="medium">{item.count} 单</Text>
                    </div>
                  ))
                )}
              </Surface>

              <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-2">
                <Heading level={4} size="section">无效流量原因 Top（反哺前端词库/渠道）</Heading>
                {summary.invalidReasons.length === 0 ? (
                  <Text size="label" tone="muted">暂无无效流量记录</Text>
                ) : (
                  summary.invalidReasons.map((item) => (
                    <div key={item.reason} className="flex items-center justify-between">
                      <Text size="body">{item.label}</Text>
                      <Text size="body" mono weight="medium">{item.count} 条</Text>
                    </div>
                  ))
                )}
              </Surface>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
