import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AssetIconPicker, KnowledgeIcon } from './asset-icon.js';

afterEach(cleanup);

it('知识库提供 16 个场景，按名称预览并可切换', () => {
  const onChange = vi.fn();
  render(<AssetIconPicker knowledgeName="门店政策" fallback="book" value="policy" onChange={onChange} onBusy={vi.fn()} />);
  expect(screen.getByText('门店政策')).toBeTruthy();
  expect(screen.getAllByRole('button', { pressed: false })).toHaveLength(15);
  expect(screen.getByRole('button', { pressed: true, name: '规章制度' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '售后服务' }));
  expect(onChange).toHaveBeenCalledWith('service');
});

it('未设置或异常像素图标时和默认书本一致', () => {
  const view = render(<KnowledgeIcon />);
  const original = view.container.innerHTML;
  view.rerender(<KnowledgeIcon value="book" />);
  expect(view.container.innerHTML).toBe(original);
  view.rerender(<KnowledgeIcon value="rgba48:invalid" />);
  expect(view.container.innerHTML).toBe(original);
});
