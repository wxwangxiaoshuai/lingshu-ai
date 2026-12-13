import { useState } from 'react';
import {
  Accordion, Breadcrumb, ChartDistributionBar, ChartTrend, CreditBucketRatioBar, DataTable, KeyValueList, MasterDetailLayout, Pagination, QaImportPreview, ScrollArea, SplitCompareLayout, StatCard, Tabs, Tag, Topbar, Text, VersionDiffTable,
  type DataTableColumn, type SortState,
} from '@lingshu/ui';
import { Users, Wallet } from 'lucide-react';
import { Section, Specimen } from '../Section';

interface Row { readonly id: string; readonly name: string; readonly plan: string; readonly credit: number }
const ROWS: readonly Row[] = [
  { id: '1', name: '晨曦咖啡', plan: '专业版', credit: 12800 },
  { id: '2', name: '森林烘焙', plan: '基础版', credit: 3200 },
  { id: '3', name: '云上花艺', plan: '旗舰版', credit: 56000 },
];
const COLUMNS: readonly DataTableColumn<Row>[] = [
  { key: 'name', header: '商家', sortable: true, cell: (r) => r.name },
  { key: 'plan', header: '套餐', cell: (r) => <Tag tone="blue">{r.plan}</Tag> },
  { key: 'credit', header: '积分', numeric: true, align: 'right', sortable: true, cell: (r) => r.credit.toLocaleString() },
];

/** 数据与导航类组件：表格四态、分页、面包屑、标签页、顶栏 */
export function DataSection() {
  const [sort, setSort] = useState<SortState>({ key: 'credit', direction: 'desc' });
  const [page, setPage] = useState(2);
  const [tab, setTab] = useState<'a' | 'b'>('a');
  return (
    <Section id="data" title="数据与导航" hint="DataTable 覆盖正常 / 加载 / 空 / 错误四态。">
      <Specimen label="StatCard" className="grid gap-3 sm:grid-cols-3">
        <StatCard label="租户总数" value="128" icon={<Users className="size-4" />} delta="+6" />
        <StatCard label="本月积分消耗" value="48.2 万" icon={<Wallet className="size-4" />} hue="orange" />
        <StatCard label="待处理" value="—" />
      </Specimen>
      <Specimen label="DataTable：正常 / 加载 / 空 / 错误" className="grid gap-4">
        <DataTable label="租户" columns={COLUMNS} rows={ROWS} getRowKey={(r) => r.id} sort={sort} onSortChange={setSort} />
        <DataTable label="租户加载中" columns={COLUMNS} rows={[]} getRowKey={(r) => r.id} loading />
        <DataTable label="租户为空" columns={COLUMNS} rows={[]} getRowKey={(r) => r.id} emptyText="暂无租户" />
        <DataTable label="租户错误" columns={COLUMNS} rows={[]} getRowKey={(r) => r.id} error="加载失败" onRetry={() => undefined} />
      </Specimen>
      <Specimen label="Pagination / Breadcrumb / Tabs">
        <Pagination aria-label="示例分页" page={page} pageSize={10} total={86} onPageChange={setPage} />
        <Breadcrumb aria-label="示例面包屑" items={[{ label: '设置' }, { label: '团队成员' }]} />
        <Tabs ariaLabel="示例标签页" value={tab} onChange={setTab} items={[{ value: 'a', label: '概览' }, { value: 'b', label: '明细' }]} />
      </Specimen>
      <Specimen label="Accordion 折叠面板" className="grid gap-3">
        <Accordion
          type="multiple"
          defaultValue={['items']}
          items={[
            { value: 'items', title: '商品明细快照', meta: '2 项', content: <Text tone="muted">专业版季付套餐 × 1</Text> },
            { value: 'tx', title: '支付尝试流水', meta: '1 条', content: <Text tone="muted">微信扫码支付 · 已成交</Text> },
          ]}
        />
      </Specimen>
      <Specimen label="Topbar" className="grid gap-3">
        <Topbar leading={<Text weight="semibold">页面标题</Text>} searchPlaceholder="搜索页面或操作" />
      </Specimen>
      <Specimen label="ChartTrend / ChartDistributionBar / ScrollArea（L2）" className="grid gap-4">
        <ChartTrend
          ariaLabel="近 7 天算力趋势样张"
          data={[
            { date: '2026-11-28', consumed: 1120, granted: 0 },
            { date: '2026-12-01', consumed: 1640, granted: 5000 },
            { date: '2026-12-04', consumed: 1450, granted: 200 },
          ]}
          xKey="date"
          series={[
            { key: 'consumed', label: '每日消耗', colorIndex: 1 },
            { key: 'granted', label: '每日入账', colorIndex: 2, dashed: true },
          ]}
        />
        <ChartDistributionBar
          ariaLabel="积分桶构成样张"
          unit=" 点"
          segments={[
            { key: 'gift', label: '赠送积分', value: 1200, colorIndex: 2 },
            { key: 'sub', label: '套餐月赠', value: 8250, colorIndex: 1 },
            { key: 'topup', label: '加油包', value: 9600, colorIndex: 4 },
          ]}
        />
        <ScrollArea ariaLabel="滚动容器样张" maxHeight={96}>
          <div className="space-y-1 p-2">
            <Text as="div" tone="muted">第 1 行滚动内容示例</Text>
            <Text as="div" tone="muted">第 2 行滚动内容示例</Text>
            <Text as="div" tone="muted">第 3 行滚动内容示例</Text>
            <Text as="div" tone="muted">第 4 行滚动内容示例</Text>
          </div>
        </ScrollArea>
      </Specimen>
      <Specimen label="问答导入预览（QaImportPreview）">
        <QaImportPreview
          items={[
            {
              question: '门店几点营业？',
              similarQuestions: ['你们几点开门'],
              answer: '每日 09:30 至 21:30 营业。',
              effectiveFrom: '2026-06-01T00:00:00+08:00',
              expiresAt: null,
            },
          ]}
        />
      </Specimen>
      <Specimen label="结构化版本对照（VersionDiffTable）" className="grid gap-4">
        <VersionDiffTable
          fromVersionLabel="v12（线上生效）"
          toVersionLabel="v13（待发布）"
          rows={[
            { key: 'price', label: '专业版月付价', before: '¥499.00', after: '¥549.00', changed: true, mono: true },
            { key: 'quota', label: '月度算力配额', before: '50,000 积分', after: '55,000 积分', changed: true, mono: true },
            { key: 'overage', label: '超额倍率', before: '1.0x', after: '1.0x', changed: false, mono: true },
          ]}
        />
      </Specimen>
      <Specimen label="算力积分多桶占比条（CreditBucketRatioBar：正常 / 零积分）" className="grid gap-4 lg:grid-cols-2">
        <CreditBucketRatioBar
          totalPoints={19050}
          segments={[
            { key: 'sub', label: '套餐月赠', points: 8250, hue: 'blue' },
            { key: 'topup', label: '加油包', points: 9600, hue: 'wathet' },
            { key: 'gift', label: '赠送积分', points: 1200, hue: 'turquoise' },
          ]}
        />
        <CreditBucketRatioBar
          totalPoints={0}
          segments={[
            { key: 'sub', label: '套餐月赠', points: 0, hue: 'blue' },
            { key: 'topup', label: '加油包', points: 0, hue: 'wathet' },
          ]}
        />
      </Specimen>
      <Specimen label="SplitCompareLayout & KeyValueList（对照工作区与结构化摘要）" className="space-y-4">
        <SplitCompareLayout
          left={{
            title: '原件 / 输入',
            subtitle: '左侧承载输入、原文或证照原件',
            content: <Text size="body" tone="muted">示例内容：全网最低价，到店即赠手冲体验券。</Text>,
          }}
          right={{
            title: '改写建议 / 核对结果',
            subtitle: '右侧展示结构化结果与处理意见',
            badge: <Tag tone="green">建议通过</Tag>,
            content: (
              <KeyValueList
                items={[
                  { key: 'status', label: '审核建议', value: '替换为「店内特惠价」' },
                  { key: 'score', label: '风险分值', value: '12 / 100', mono: true },
                ]}
              />
            ),
          }}
        />
        <MasterDetailLayout
          masterWidth="sm"
          master={<Text size="label" tone="muted">左侧主列表导航区（词库目录 / 书架）</Text>}
          detail={<Text size="body">右侧详情区，宽屏并排展示，窄屏自动上下堆叠。</Text>}
        />
      </Specimen>
    </Section>
  );
}
