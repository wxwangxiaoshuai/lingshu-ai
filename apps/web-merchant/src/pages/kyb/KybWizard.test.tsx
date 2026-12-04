import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserId } from '@lingshu/shared';
import { kybApi, type MerchantKybStatus } from '../../api/kyb-api';
import { MerchantSessionProvider } from '../../session/merchant-session';
import { KYB_COPY } from './kyb-copy';
import { KybWizard } from './KybWizard';

function status(patch: Partial<MerchantKybStatus> = {}): MerchantKybStatus {
  return {
    kybStatus: 'UNSUBMITTED',
    eligibility: { eligible: true },
    capabilities: { canWithdrawReview: false, canSelfRevoke: false, nextSelfRevokeAllowedAt: null },
    verification: null,
    ...patch,
  };
}

function renderWizard(role: 'tenant_owner' | 'store_manager' = 'tenant_owner') {
  return render(
    <MemoryRouter>
      <MerchantSessionProvider initialOverride={{
        user: { id: 'usr_1' as UserId, name: '测试', role },
      }}>
        <KybWizard surface="page" />
      </MerchantSessionProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('KybWizard 落点', () => {
  it('未开通套餐只显示引导，不出现向导', async () => {
    vi.spyOn(kybApi, 'getStatus').mockResolvedValue(status({
      eligibility: { eligible: false, reasonCode: 'PLAN_ACTIVATION_REQUIRED' },
    }));
    renderWizard();
    expect(await screen.findByText(KYB_COPY.plan)).toBeTruthy();
    expect(screen.getByRole('button', { name: '前往开通套餐' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '下一步，法人刷脸' })).toBeNull();
  });

  it('主理人未提交看到剩余 2 次，店长只读且没有原件入口', async () => {
    vi.spyOn(kybApi, 'getStatus').mockResolvedValue(status());
    renderWizard();
    expect(await screen.findByText(/还可免费核验/)).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    cleanup();

    vi.spyOn(kybApi, 'getStatus').mockResolvedValue(status({
      kybStatus: 'APPROVED',
      verification: {
        kybId: 'kyb_1',
        entityType: 'ENTERPRISE',
        companyName: '星辰企业',
        creditCode: '91310000TEST',
        legalPersonName: '林晚',
        legalPersonIdMasked: '1101**********1234',
        status: 'APPROVED',
        remainingFreeAttempts: 2,
        rejectReason: null,
        verifiedAt: '2026-12-01T00:00:00.000Z',
        revokedAt: null,
        revokedReason: null,
        licensePreviewUrl: 'https://files.example/license',
      },
    }));
    renderWizard('store_manager');
    expect(await screen.findByText(KYB_COPY.notOwner)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '查看原件' })).toBeNull();
    expect(screen.queryByRole('button', { name: '解除认证' })).toBeNull();
  });

  it('已撤回进入人工复审，不提供自动核验', async () => {
    vi.spyOn(kybApi, 'getStatus').mockResolvedValue(status({
      kybStatus: 'WITHDRAWN',
      verification: {
        kybId: 'kyb_1',
        entityType: 'ENTERPRISE',
        companyName: '撤回企业',
        creditCode: '91310000BACK',
        legalPersonName: '周法',
        legalPersonIdMasked: '1101**********1234',
        status: 'WITHDRAWN',
        remainingFreeAttempts: 2,
        rejectReason: null,
        verifiedAt: null,
        revokedAt: null,
        revokedReason: null,
        licenseFileId: 'file_license_1',
      },
    }));
    renderWizard();
    expect(await screen.findByRole('textbox', { name: '申诉说明' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '下一步，法人刷脸' })).toBeNull();
    expect(screen.getByDisplayValue('撤回企业')).toBeTruthy();
    expect(screen.getByText('已上传的营业执照')).toBeTruthy();
  });

  it('已解除仍回到自动核验，并展示状态与频控说明', async () => {
    vi.spyOn(kybApi, 'getStatus').mockResolvedValue(status({
      kybStatus: 'REVOKED',
      capabilities: {
        canWithdrawReview: false,
        canSelfRevoke: false,
        nextSelfRevokeAllowedAt: '2026-12-31T00:00:00.000Z',
      },
      verification: {
        kybId: 'kyb_1',
        entityType: 'ENTERPRISE',
        companyName: '解除企业',
        creditCode: '91310000REVOKED',
        legalPersonName: '周法',
        legalPersonIdMasked: '1101**********1234',
        status: 'REVOKED',
        remainingFreeAttempts: 2,
        rejectReason: null,
        verifiedAt: null,
        revokedAt: '2026-12-01T00:00:00.000Z',
        revokedReason: '信息有误',
      },
    }));
    renderWizard();
    expect(await screen.findByText('已解除')).toBeTruthy();
    expect(screen.getByText(/30 天内仅支持自助解除认证 1 次/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重新发起认证' }));
    expect(screen.getByRole('button', { name: '下一步，法人刷脸' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '解除认证' })).toBeNull();
  });
});
