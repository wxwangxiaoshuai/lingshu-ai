import { useState } from 'react';
import {
  Accordion, Breadcrumb, DataTable, Pagination, StatCard, Tabs, Tag, Topbar, Text,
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
    </Section>
  );
}
