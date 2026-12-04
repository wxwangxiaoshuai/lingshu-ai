import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ChartDistributionBar, ChartTrend, ScrollArea } from './index.js';

describe('L2 积分可视化与滚动容器组件（991）', () => {
  it('ChartTrend 渲染多系列折线并支持键盘聚焦查看节点数值', () => {
    const data = [
      { date: '2026-12-01', consumed: 1200, granted: 5000 },
      { date: '2026-12-02', consumed: 1850, granted: 0 },
    ];
    render(
      <ChartTrend
        ariaLabel="算力趋势图"
        data={data}
        xKey="date"
        series={[
          { key: 'consumed', label: '每日消耗', colorIndex: 1 },
          { key: 'granted', label: '每日入账', colorIndex: 2, dashed: true },
        ]}
      />,
    );

    expect(screen.getByRole('img', { name: '算力趋势图' })).toBeTruthy();
    const firstNode = screen.getByRole('button', { name: /2026-12-01/ });
    fireEvent.focus(firstNode);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('1,200');
    expect(status.textContent).toContain('5,000');
  });

  it('ChartTrend 在全零或空数据时渲染空态占位', () => {
    render(
      <ChartTrend
        data={[{ date: '2026-12-01', consumed: 0 }]}
        xKey="date"
        series={[{ key: 'consumed', label: '消耗' }]}
        emptyText="近 7 天暂无积分变动"
      />,
    );
    expect(screen.getByText('近 7 天暂无积分变动')).toBeTruthy();
  });

  it('ChartDistributionBar 渲染分段占比与图例，空数据时降级展示', () => {
    const { rerender } = render(
      <ChartDistributionBar
        ariaLabel="积分桶构成"
        unit=" 点"
        segments={[
          { key: 'gift', label: '赠送积分', value: 200, colorIndex: 2 },
          { key: 'sub', label: '套餐月赠', value: 800, colorIndex: 1 },
        ]}
      />,
    );
    expect(screen.getByText('赠送积分')).toBeTruthy();
    expect(screen.getByText('200 点 (20.0%)')).toBeTruthy();
    expect(screen.getByText('800 点 (80.0%)')).toBeTruthy();

    rerender(<ChartDistributionBar segments={[]} emptyText="暂无活跃积分桶" />);
    expect(screen.getByText('暂无活跃积分桶')).toBeTruthy();
  });

  it('ScrollArea 支持键盘聚焦与区域标注', () => {
    render(
      <ScrollArea ariaLabel="流水滚动区" maxHeight={240}>
        <div>测试内容</div>
      </ScrollArea>,
    );
    const region = screen.getByRole('region', { name: '流水滚动区' });
    expect(region.getAttribute('tabindex')).toBe('0');
    expect(region.textContent).toContain('测试内容');
  });
});
