import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { adminKybApi, type AdminKybDetail, type AdminKybRecord } from '../../api/kyb-api';
import { AdminSessionProvider, type AdminSessionOverride } from '../../session/admin-session';

const pending: AdminKybRecord = {
  id: 'kyb_pending',
  tenantId: 'tn_a',
  companyName: '待复审企业',
  creditCode: '91310000PENDING',
  legalPersonName: '王法',
  legalPersonIdMasked: '1101**********1234',
  status: 'MANUAL_REVIEW_PENDING',
  remainingFreeAttempts: 0,
  appealNote: '执照地址变更后需要人工核对',
  rejectReason: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  verifiedAt: null,
  revokedReason: null,
};

const older: AdminKybRecord = {
  ...pending,
  id: 'kyb_old',
  companyName: '历史驳回企业',
  status: 'REJECTED',
  createdAt: '2026-11-01T00:00:00.000Z',
};

function detail(): AdminKybDetail {
  return {
    verification: pending,
    tenantVerifications: [pending, older],
    attempts: [
      {
        id: 'kyba_1',
        kybId: 'kyb_pending',
        attemptType: 'MANUAL_REVIEW',
        checkStatus: 'FAILED',
        companyName: '待复审企业',
        creditCode: '91310000PENDING',
        legalPersonName: '王法',
        reason: '证照不清晰',
        actorUserId: 'usr_reviewer',
        createdAt: '2026-12-02T00:00:00.000Z',
      },
    ],
    licensePreviewUrl: null,
    supplementPreviewUrls: [],
  };
}

function renderAdmin(path: string, override: AdminSessionOverride = {}) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AdminSessionProvider initialOverride={override}>
        <App />
      </AdminSessionProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('管理端企业认证工作台与独立详情页', () => {
  it('待复审提示条展示数量，详情双 Tab 对照档案与流水，驳回不足 2 字不可提交', async () => {
    vi.spyOn(adminKybApi, 'list').mockResolvedValue({
      items: [pending],
      pagination: { page: 1, pageSize: 20, total: 3, totalPages: 1, hasMore: false },
    });
    vi.spyOn(adminKybApi, 'detail').mockResolvedValue(detail());
    const review = vi.spyOn(adminKybApi, 'review').mockResolvedValue({ ...pending, status: 'REJECTED' });

    renderAdmin('/kyb');
    expect(await screen.findByText(/待复审 3 家/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '只看待复审' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '待复审企业' }));

    expect(await screen.findByText(/暂时无法预览营业执照原件/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: '企业申报资料' })).toBeTruthy();

    const historyTab = screen.getByRole('tab', { name: /认证流水/ });
    fireEvent.mouseDown(historyTab);
    fireEvent.click(historyTab);
    expect(await screen.findByText('历史驳回企业')).toBeTruthy();
    expect(screen.getByText(/usr_reviewer/)).toBeTruthy();
    const viewButtons = screen.getAllByRole('button', { name: '查看详情' });
    fireEvent.click(viewButtons[0]!);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByText(/该单据生命周期流水/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: '关闭' })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const infoTab = screen.getByRole('tab', { name: '认证档案信息' });
    fireEvent.mouseDown(infoTab);
    fireEvent.click(infoTab);
    fireEvent.click(await screen.findByRole('button', { name: '驳回' }));
    const confirm = screen.getByRole('button', { name: '确认驳回' });
    expect(confirm.hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: '驳回原因' }), { target: { value: '字' } });
    expect(confirm.hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: '驳回原因' }), { target: { value: '资料不符' } });
    expect(confirm.hasAttribute('disabled')).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(review).toHaveBeenCalledWith(
        'kyb_pending',
        expect.objectContaining({ decision: 'REJECT', reviewNote: '资料不符' }),
      ),
    );
  });

  it('只读角色进入独立详情页没有审批和撤销按钮', async () => {
    vi.spyOn(adminKybApi, 'list').mockResolvedValue({
      items: [{ ...pending, status: 'APPROVED', companyName: '已认证企业' }],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
    });
    vi.spyOn(adminKybApi, 'detail').mockResolvedValue({
      ...detail(),
      verification: { ...pending, status: 'APPROVED', companyName: '已认证企业' },
    });
    renderAdmin('/kyb', { permissions: ['admin.overview.read'] });
    fireEvent.click(await screen.findByRole('button', { name: '已认证企业' }));
    expect(await screen.findByText(/仅有只读查看权限/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '审核通过' })).toBeNull();
    expect(screen.queryByRole('button', { name: '驳回' })).toBeNull();
    expect(screen.queryByRole('button', { name: '撤销认证' })).toBeNull();
  });
});
