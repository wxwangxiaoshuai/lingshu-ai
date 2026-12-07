import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ChartDonut } from './chart.js';

describe('ChartDonut', () => {
  it('空态渲染 role=status 与提示文案', () => {
    render(<ChartDonut segments={[]} emptyText="暂无模型调用分布" />);
    expect(screen.getByRole('status').textContent).toContain('暂无模型调用分布');
  });

  it('渲染环形分段并支持键盘焦点切换中心指标', () => {
    render(
      <ChartDonut
        centerLabel="总调用"
        unit=" 次"
        segments={[
          { key: 'ds', label: 'DeepSeek Chat', value: 750, colorIndex: 1 },
          { key: 'qwen', label: 'Qwen Max', value: 250, colorIndex: 2 },
        ]}
      />,
    );
    expect(screen.getByText('1,000 次')).toBeTruthy();
    const firstSlice = screen.getByRole('button', { name: /DeepSeek Chat：750 次（75.0%）/ });
    fireEvent.focus(firstSlice);
    expect(screen.getByText('750 次')).toBeTruthy();
    fireEvent.blur(firstSlice);
    expect(screen.getByText('1,000 次')).toBeTruthy();
  });
});
