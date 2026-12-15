import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TextLineDiff } from './text-line-diff.js';

describe('TextLineDiff', () => {
  it('正确计算并展示增删行与行号统计', () => {
    render(
      <TextLineDiff
        beforeText={'第一行\n旧规则\n第三行'}
        afterText={'第一行\n新规则\n第三行\n补充说明'}
        beforeLabel="v1"
        afterLabel="v2"
      />,
    );
    expect(screen.getByText('v1 → v2')).toBeTruthy();
    expect(screen.getByText('+2 行')).toBeTruthy();
    expect(screen.getByText('-1 行')).toBeTruthy();
    expect(screen.getByText('旧规则')).toBeTruthy();
    expect(screen.getByText('新规则')).toBeTruthy();
    expect(screen.getByText('补充说明')).toBeTruthy();
  });

  it('仅看差异模式下内容一致时展示空态提示', () => {
    render(
      <TextLineDiff
        beforeText="相同提示词"
        afterText="相同提示词"
        onlyChanges
        emptyText="无提示词变更"
      />,
    );
    expect(screen.getByText('无提示词变更')).toBeTruthy();
  });
});
