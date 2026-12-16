import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IdFactory } from '@lingshu/shared';
import { RecoveryTab } from './RecoveryTab';

const request = vi.hoisted(() => vi.fn());
vi.mock('../../api-client', () => ({ adminFetch: request, handleAdminApiError: vi.fn() }));
afterEach(() => { cleanup(); request.mockReset(); });

const row = {
  id: crypto.randomUUID(), tenantId: IdFactory.tenant(), ownerId: IdFactory.user(),
  kind: 'TOOL', objectId: 'call', status: 'OPEN', revision: 3, round: 2,
  deadline: null, firstSeenAt: new Date().toISOString(), lastCheckedAt: new Date().toISOString(),
};

it('只读人员能查看待办，不能改派', async () => {
  request.mockResolvedValue([row]);
  render(<RecoveryTab manage={false} tick={0} />);
  await screen.findByText(/待处理/);
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('复核重试沿用原动作键，进入复核后收起操作', async () => {
  request.mockResolvedValueOnce([row]).mockRejectedValueOnce(new Error('超时'))
    .mockResolvedValueOnce([row]).mockResolvedValueOnce({})
    .mockResolvedValueOnce([{ ...row, status: 'REVIEW', revision: 4 }]);
  render(<RecoveryTab manage tick={0} />);
  fireEvent.click(await screen.findByText('切换到复核'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ref-1' } });
  fireEvent.click(screen.getByText('提交复核'));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  fireEvent.click(screen.getByText('提交复核'));
  await screen.findByText(/复核中/);
  expect(request.mock.calls[1]?.[1].body).toEqual(request.mock.calls[3]?.[1].body);
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('P0-7：异常类型显示中文名称，不暴露裸枚举，内部编号降级为辅助行', async () => {
  request.mockResolvedValue([{ ...row, kind: 'TOOL_FAILED_NET_CHARGE' }]);
  render(<RecoveryTab manage={false} tick={0} />);
  await screen.findByText(/工具失败仍被扣分/);
  expect(screen.queryByText(/TOOL_FAILED_NET_CHARGE/)).toBeNull();
  expect(screen.getByText(/租户编号/)).toBeTruthy();
});
