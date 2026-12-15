import { fileApi } from '../../api/file-api';
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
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
    const hint = await screen.findByText(/还可免费核验/);
    expect(hint.textContent).toContain('2');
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
    expect(screen.getAllByText(/30 天内仅支持自助解除认证 1 次/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: '重新发起认证' }));
    expect(screen.getByRole('button', { name: '下一步，法人刷脸' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '解除认证' })).toBeNull();
  });

  it('切换认证流水会重新拉取，并按核验方式展示行', async () => {
    const getStatus = vi.spyOn(kybApi, 'getStatus').mockResolvedValue(status({
      kybStatus: 'APPROVED',
      capabilities: { canWithdrawReview: false, canSelfRevoke: true, nextSelfRevokeAllowedAt: null },
      verification: {
        materials: [{ fileId: 'file_current', name: '当前执照.png', kind: 'license', mimeType: 'image/png',
          sizeBytes: 2048, confirmedAt: '2026-12-14T06:48:00.000Z' }],
        kybId: 'kyb_1',
        entityType: 'ENTERPRISE',
        companyName: '飞扬美发有限责任公司',
        creditCode: '91110105Q7KM3W849M',
        legalPersonName: '张三',
        legalPersonIdMasked: '1101**********1234',
        status: 'APPROVED',
        remainingFreeAttempts: 1,
        rejectReason: null,
        verifiedAt: '2026-12-14T06:48:00.000Z',
        revokedAt: null,
        revokedReason: null,
      },
      history: [],
      attempts: [],
    }));
    renderWizard();
    expect(await screen.findByText('企业认证已生效')).toBeTruthy();

    getStatus.mockResolvedValue(status({
      kybStatus: 'APPROVED',
      capabilities: { canWithdrawReview: false, canSelfRevoke: true, nextSelfRevokeAllowedAt: null },
      verification: {
        kybId: 'kyb_1',
        entityType: 'ENTERPRISE',
        companyName: '飞扬美发有限责任公司',
        creditCode: '91110105Q7KM3W849M',
        legalPersonName: '张三',
        legalPersonIdMasked: '1101**********1234',
        status: 'APPROVED',
        remainingFreeAttempts: 1,
        rejectReason: null,
        verifiedAt: '2026-12-14T06:48:00.000Z',
        revokedAt: null,
        revokedReason: null,
      },
      history: [{
        kybId: 'kyb_1',
        entityType: 'ENTERPRISE',
        companyName: '飞扬美发有限责任公司',
        creditCode: '91110105Q7KM3W849M',
        legalPersonName: '张三',
        legalPersonIdMasked: '1101**********1234',
        status: 'APPROVED',
        rejectReason: null,
        revokedReason: null,
        createdAt: '2026-12-14T06:48:00.000Z',
        verifiedAt: '2026-12-14T06:48:00.000Z',
        revokedAt: null,
      }],
      attempts: [{
        id: 'att_1',
        materials: [
          { fileId: 'file_previous', name: '旧执照.png', kind: 'license', mimeType: 'image/png',
            sizeBytes: 2048, confirmedAt: '2026-12-14T06:48:00.000Z' },
          { fileId: 'file_other', name: '补充说明.pdf', kind: 'supplement', mimeType: 'application/pdf',
            sizeBytes: 123, confirmedAt: '2026-12-14T06:48:00.000Z' },
        ],
        kybId: 'kyb_1',
        attemptType: 'AUTO_VERIFY',
        checkStatus: 'PASSED',
        companyName: '飞扬美发有限责任公司',
        creditCode: '91110105Q7KM3W849M',
        legalPersonName: '张三',
        reason: null,
        createdAt: '2026-12-14T06:48:00.000Z',
      }],
    }));

    const sign = vi.spyOn(fileApi, 'downloadUrl').mockImplementation(async fileId => ({
      fileId, downloadUrl: '/preview/' + fileId, expiresAt: '2026-12-14T06:53:00.000Z',
    }));
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    fireEvent.click(screen.getByRole('button', { name: /预览营业执照 当前执照/ }));
    expect((await screen.findByRole('img', { name: '当前执照.png' })).getAttribute('src')).toBe('/preview/file_current');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    fireEvent.click(screen.getByRole('radio', { name: '认证流水' }));
    expect(await screen.findByText('自动核验')).toBeTruthy();
    expect(screen.getByText('通过')).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看详情' })).toBeTruthy();
    expect(getStatus.mock.calls.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    fireEvent.click(screen.getByRole('button', { name: /预览营业执照 旧执照/ }));
    const modal = await screen.findByRole('dialog', { name: '附件预览' });
    const img = await within(modal).findByRole('img', { name: '旧执照.png' });
    expect(img.getAttribute('src')).toBe('/preview/file_previous');
    fireEvent.click(within(modal).getByRole('button', { name: '放大' }));
    expect(img.style.width).toBe('150%');
    fireEvent.error(img);
    fireEvent.click(within(modal).getByRole('button', { name: '重新加载' }));
    await within(modal).findByRole('img');
    expect(sign).toHaveBeenCalledTimes(3);
    fireEvent.click(within(modal).getByRole('button', { name: '下一份' }));
    await waitFor(() => expect(modal.querySelector('object')?.getAttribute('data')).toBe('/preview/file_other'));
    fireEvent.click(within(modal).getByRole('button', { name: '关闭' }));
    expect(screen.getByRole('dialog', { name: '流水详情' })).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  });
});
