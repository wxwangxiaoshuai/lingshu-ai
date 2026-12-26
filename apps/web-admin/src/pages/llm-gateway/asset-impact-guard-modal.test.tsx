import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiHttpError } from '../../api-client';
import { AssetImpactGuardModal, extractAssetImpactError } from './AssetImpactGuardModal';

afterEach(cleanup);

it('删除备选模型时确认文案使用删除，而不是停用', async () => {
  const onConfirmPrune = vi.fn().mockResolvedValue(undefined);
  const guard = extractAssetImpactError(
    new ApiHttpError(409, '目标模型在以下启用策略中作为备选或灰度节点，勾选确认后可同步移出', 'MODEL_POLICY_BACKUP_CONFIRM_REQUIRED', false, false, {
      impacts: [
        {
          profileKey: 'chat.standard',
          profileDisplayName: '经营对话默认策略',
          reason: '该模型仅作为备选节点',
          affectedChains: ['fast'],
        },
      ],
    }),
    '无法删除该模型',
    onConfirmPrune,
    '删除',
  );

  render(<AssetImpactGuardModal state={guard} onClose={vi.fn()} />);

  expect(screen.getByRole('button', { name: '确认移出并删除' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '确认移出并停用' })).toBeNull();
  fireEvent.click(screen.getByLabelText('同时从以上 1 个策略的备选链中移出并删除该模型'));
  fireEvent.click(screen.getByRole('button', { name: '确认移出并删除' }));
  expect(onConfirmPrune).toHaveBeenCalledOnce();
});
