import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AlertDialog,
  Avatar,
  Breadcrumb,
  Button,
  ButtonGroup,
  Checkbox,
  CommandPalette,
  Combobox,
  DataTable,
  InlineCallout,
  Pagination,
  Progress,
  ProgressRing,
  SegmentedMeter,
  RadioGroup,
  SegmentedControl,
  StatCard,
  StatusBadge,
  Switch,
  Tabs,
  Tag,
  TextInput,
  buildPageWindow,
  type DataTableColumn,
} from './index.js';

afterEach(cleanup);

describe('Button / Input 状态', () => {
  it('禁用按钮不触发点击，loading 时 aria-busy 且禁用', () => {
    const onClick = vi.fn();
    render(
      <>
        <Button disabled onClick={onClick}>禁用</Button>
        <Button loading onClick={onClick}>提交</Button>
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: '禁用' }));
    const busy = screen.getByRole('button', { name: '提交' });
    fireEvent.click(busy);
    expect(onClick).not.toHaveBeenCalled();
    expect(busy.getAttribute('aria-busy')).toBe('true');
  });

  it('ai / danger / text 变体可渲染，ButtonGroup 具备 group 语义', () => {
    render(
      <ButtonGroup aria-label="分组">
        <Button variant="ai">AI</Button>
        <Button variant="danger">删除</Button>
        <Button variant="text">文字</Button>
      </ButtonGroup>,
    );
    expect(screen.getByRole('group', { name: '分组' }).children.length).toBe(3);
  });

  it('TextInput 错误态与禁用态', () => {
    render(
      <>
        <TextInput aria-label="a" aria-invalid />
        <TextInput aria-label="b" disabled />
      </>,
    );
    expect(screen.getByLabelText('a').getAttribute('aria-invalid')).toBe('true');
    expect((screen.getByLabelText('b') as HTMLInputElement).disabled).toBe(true);
  });
});

describe('Tag / StatCard', () => {
  it('Tag 与旧 StatusBadge 均渲染文字', () => {
    render(<><Tag tone="turquoise" dot>已通过</Tag><StatusBadge tone="orange">待审</StatusBadge></>);
    expect(screen.getByText('已通过')).toBeTruthy();
    expect(screen.getByText('待审')).toBeTruthy();
  });

  it('Tag 保持内容宽度，避免在纵向布局里被拉满', () => {
    render(<StatusBadge tone="orange">尚未取得有效结果</StatusBadge>);
    expect(screen.getByText('尚未取得有效结果').className).toContain('w-fit');
  });

  it('StatCard 无环比时显示「—」而不是编造数据', () => {
    render(<StatCard label="活跃租户" value="42" />);
    expect(screen.getByText('—').getAttribute('title')).toBe('数据接入中');
  });
});

describe('表单原语', () => {
  it('Checkbox 点击标签切换，支持半选', () => {
    const onChange = vi.fn();
    render(<Checkbox label="同意" onCheckedChange={onChange} />);
    fireEvent.click(screen.getByLabelText('同意'));
    expect(onChange).toHaveBeenCalledWith(true);
    cleanup();
    render(<Checkbox aria-label="全选" checked="indeterminate" />);
    expect(screen.getByRole('checkbox').getAttribute('aria-checked')).toBe('mixed');
  });

  it('RadioGroup 选择并跳过禁用项', () => {
    const onChange = vi.fn();
    render(
      <RadioGroup
        aria-label="频道"
        onValueChange={onChange}
        options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B', disabled: true }]}
      />,
    );
    fireEvent.click(screen.getByLabelText('A'));
    expect(onChange).toHaveBeenCalledWith('a');
    expect((screen.getByLabelText('B') as HTMLButtonElement).disabled).toBe(true);
  });

  it('Switch 切换', () => {
    const onChange = vi.fn();
    render(<Switch label="通知" onCheckedChange={onChange} />);
    fireEvent.click(screen.getByRole('switch', { name: '通知' }));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('SegmentedControl 不允许取消选中', () => {
    const onChange = vi.fn();
    render(
      <SegmentedControl aria-label="范围" value="day" onValueChange={onChange} options={[{ value: 'day', label: '日' }, { value: 'week', label: '周' }]} />,
    );
    fireEvent.click(screen.getByRole('radio', { name: '日' }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: '周' }));
    expect(onChange).toHaveBeenCalledWith('week');
  });

  it('Avatar 无图片时取首字，Progress 暴露数值', () => {
    render(<><Avatar name="灵枢科技" /><Progress aria-label="进度" value={40} /></>);
    expect(screen.getByRole('img', { name: '灵枢科技' }).textContent).toBe('灵');
    expect(screen.getByRole('progressbar', { name: '进度' }).getAttribute('aria-valuenow')).toBe('40');
  });

  it('Combobox 搜索过滤并选择', async () => {
    const onChange = vi.fn();
    render(<Combobox aria-label="门店" options={[{ value: '1', label: '朝阳店' }, { value: '2', label: '海淀店' }]} onValueChange={onChange} />);
    fireEvent.click(screen.getByRole('combobox', { name: '门店' }));
    fireEvent.change(await screen.findByPlaceholderText('搜索…'), { target: { value: '海淀' } });
    expect(screen.queryByText('朝阳店')).toBeNull();
    fireEvent.click(screen.getByText('海淀店'));
    expect(onChange).toHaveBeenCalledWith('2');
  });
});

describe('导航与反馈', () => {
  it('Tabs 切换并渲染对应面板', () => {
    const onChange = vi.fn();
    render(<Tabs ariaLabel="分区" value="a" onChange={onChange} items={[{ value: 'a', label: '甲', content: '甲内容' }, { value: 'b', label: '乙', content: '乙内容' }]} />);
    expect(screen.getByText('甲内容')).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: '乙' }));
    expect(onChange).toHaveBeenCalledWith('b');
  });

  it('Breadcrumb 末项为当前页', () => {
    render(<Breadcrumb items={[{ label: '首页', path: '/' }, { label: '设置' }]} />);
    expect(screen.getByText('设置').getAttribute('aria-current')).toBe('page');
  });

  it('Pagination 页码窗口折叠与翻页', () => {
    expect(buildPageWindow(5, 10)).toEqual([1, '…', 4, 5, 6, '…', 10]);
    const onChange = vi.fn();
    render(<Pagination page={1} pageSize={10} total={35} onPageChange={onChange} />);
    expect((screen.getByRole('button', { name: '上一页' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(onChange).toHaveBeenCalledWith(2);
  });

  it('SegmentedMeter 展示分项图例与合计', () => {
    render(
      <SegmentedMeter
        aria-label="记忆容量占用"
        budget={1500}
        totalLabel="620 / 1,500 Tokens"
        segments={[
          { key: 'profile', label: '经营画像', value: 360, tone: 'brand' },
          { key: 'team', label: '团队规范', value: 180, tone: 'accent' },
          { key: 'personal', label: '个人偏好', value: 80, tone: 'muted' },
        ]}
      />,
    );
    expect(screen.getByRole('meter', { name: '记忆容量占用' })).toBeTruthy();
    expect(screen.getByText('经营画像')).toBeTruthy();
    expect(screen.getByText('620 / 1,500 Tokens')).toBeTruthy();
  });

  it('ProgressRing 暴露可读名称，无数据时仍画出空轨道', () => {
    const { rerender } = render(<ProgressRing aria-label="提及率 67%" value={67} />);
    expect(screen.getByRole('img', { name: '提及率 67%' })).toBeTruthy();
    rerender(<ProgressRing aria-label="尚无提及率" />);
    expect(screen.getByRole('img', { name: '尚无提及率' })).toBeTruthy();
  });

  it('InlineCallout error 使用 alert 角色', () => {
    render(<InlineCallout tone="error">出错了</InlineCallout>);
    expect(screen.getByRole('alert').textContent).toContain('出错了');
  });

  it('AlertDialog 确认与取消', () => {
    const onConfirm = vi.fn();
    render(<AlertDialog open title="删除门店" description="不可恢复" tone="danger" confirmLabel="删除" onConfirm={onConfirm} />);
    expect(screen.getByRole('alertdialog', { name: '删除门店' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(onConfirm).toHaveBeenCalled();
  });

  it('CommandPalette 搜索并选中', () => {
    const onSelect = vi.fn();
    render(
      <CommandPalette
        open
        onOpenChange={() => {}}
        onSelect={onSelect}
        groups={[{ heading: '页面', items: [{ id: 'orders', label: '订单' }, { id: 'stores', label: '门店' }] }]}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText('搜索页面或操作…'), { target: { value: '门店' } });
    expect(screen.queryByText('订单')).toBeNull();
    fireEvent.click(screen.getByText('门店'));
    expect(onSelect).toHaveBeenCalledWith('stores');
  });
});

describe('DataTable', () => {
  type Row = { id: string; name: string; n: number };
  const columns: DataTableColumn<Row>[] = [
    { key: 'name', header: '名称', cell: (r) => r.name, sortable: true },
    { key: 'n', header: '数量', cell: (r) => r.n, numeric: true },
  ];
  const base = { label: '示例', columns, getRowKey: (r: Row) => r.id };

  it('排序态与点击回调', () => {
    const onSort = vi.fn();
    render(<DataTable {...base} rows={[{ id: '1', name: '甲', n: 1 }]} sort={{ key: 'name', direction: 'asc' }} onSortChange={onSort} />);
    expect(screen.getByRole('columnheader', { name: /名称/ }).getAttribute('aria-sort')).toBe('ascending');
    fireEvent.click(screen.getByRole('button', { name: /名称/ }));
    expect(onSort).toHaveBeenCalledWith({ key: 'name', direction: 'desc' });
  });

  it('空 / 加载 / 错误三态互相区分，错误可重试', () => {
    const onRetry = vi.fn();
    const { rerender } = render(<DataTable {...base} rows={[]} emptyText="暂无租户" />);
    expect(screen.getByText('暂无租户')).toBeTruthy();
    rerender(<DataTable {...base} rows={[]} loading />);
    expect(screen.queryByText('暂无租户')).toBeNull();
    rerender(<DataTable {...base} rows={[]} error="加载失败" onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalled();
  });
});
