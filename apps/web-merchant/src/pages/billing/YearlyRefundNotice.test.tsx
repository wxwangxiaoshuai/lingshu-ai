import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { YEARLY_REFUND_NOTICE, YearlyRefundNotice } from './YearlyRefundNotice';

afterEach(cleanup);

it('P0-8 / C14：年付购买前展示完整退款与赠分折价说明，并可展开退款规则', () => {
  render(<YearlyRefundNotice />);
  expect(screen.getByText(YEARLY_REFUND_NOTICE)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '查看退款规则' }));
  expect(screen.getByText(/已满一个服务月后退订/)).toBeTruthy();
});
