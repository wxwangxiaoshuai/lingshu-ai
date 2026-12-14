import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  KnowledgeHighlightText,
  KnowledgeMetricBar,
  KnowledgeRankTrack,
  KnowledgeShelfCard,
  KnowledgeViewToggle,
} from './knowledge-stage.js';
import { RangeSlider } from './range-slider.js';
import { KnowledgeIcon, resolveKnowledgeHue } from './asset-icon.js';

afterEach(cleanup);

describe('knowledge-stage & RangeSlider', () => {
  it('KnowledgeIcon 渲染 3D 书本封面并按图标色相联动书架卡片', () => {
    const { container } = render(
      <KnowledgeShelfCard iconValue="price">
        <KnowledgeIcon value="price" />
      </KnowledgeShelfCard>,
    );
    expect(resolveKnowledgeHue('price')).toBe('orange');
    expect(container.querySelector('.kb-shelf-card')?.getAttribute('data-hue')).toBe('orange');
    expect(container.querySelector('.kb-book')?.getAttribute('data-hue')).toBe('orange');
  });

  it('KnowledgeViewToggle 正确切换卡片与列表视图', () => {
    const onChange = vi.fn();
    render(<KnowledgeViewToggle value="grid" onChange={onChange} />);
    expect(screen.getByRole('button', { name: '卡片', pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '列表' }));
    expect(onChange).toHaveBeenCalledWith('list');
  });

  it('KnowledgeHighlightText 对查询关键词进行 mark 高亮', () => {
    const { container } = render(
      <KnowledgeHighlightText text="周末可以提前预约到店参观样板间。" query="预约 样板间" />,
    );
    const marks = Array.from(container.querySelectorAll('mark')).map((el) => el.textContent);
    expect(marks).toEqual(['预约', '样板间']);
  });

  it('KnowledgeMetricBar 与 KnowledgeRankTrack 渲染数值与进度条', () => {
    render(
      <>
        <KnowledgeMetricBar items={[{ key: 'total', label: '总检索次数', value: '1,280' }]} />
        <KnowledgeRankTrack ratio={0.76} label="命中占比" />
      </>,
    );
    expect(screen.getByText('1,280')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: '命中占比' }).getAttribute('aria-valuenow')).toBe('76');
  });

  it('RangeSlider 实时显示数值并响应键盘/变更事件', () => {
    const onChange = vi.fn();
    render(<RangeSlider id="score" value={0.6} min={0} max={1} step={0.05} ariaLabel="最低相关度" onValueChange={onChange} />);
    expect(screen.getByText('0.60')).toBeTruthy();
    const slider = screen.getByRole('slider', { name: '最低相关度' });
    fireEvent.change(slider, { target: { value: '0.8' } });
    expect(onChange).toHaveBeenCalledWith(0.8);
  });
});
