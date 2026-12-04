import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { kybApi } from '../../api/kyb-api';
import { KybAutoFlow, type AutoDraft } from './KybAutoFlow';

vi.mock('./KybFaceStep', () => ({
  KybFaceStep: (props: { onPassed: (id: string) => void }) => (
    <button type="button" onClick={() => props.onPassed('face_1')}>模拟通过刷脸</button>
  ),
}));

const draft: AutoDraft = {
  entityType: 'ENTERPRISE',
  companyName: '星辰企业',
  creditCode: '91310000TESTCODE',
  legalPersonName: '林晚',
  legalPersonIdNo: '110101199001011234',
  license: { fileId: 'file_1', name: '执照.pdf', sizeBytes: 12 },
  idempotencyKey: 'key-old',
  keyConsumed: false,
};

function renderFlow(patch: Partial<AutoDraft> = {}, onDraft: (next: AutoDraft) => void = () => undefined) {
  return render(
    <KybAutoFlow
      remaining={2}
      doneLabel="完成"
      initialDraft={{ ...draft, ...patch }}
      onDraft={onDraft}
      onDone={() => undefined}
      onPaymentRequired={() => undefined}
      onManual={() => undefined}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('KybAutoFlow 失败恢复', () => {
  it('已消耗的幂等键在恢复草稿时换新', async () => {
    const seen: AutoDraft[] = [];
    renderFlow({ keyConsumed: true }, (next) => seen.push(next));
    await waitFor(() => expect(seen.length).toBeGreaterThan(0));
    expect(seen.at(-1)?.idempotencyKey).not.toBe('key-old');
    expect(seen.at(-1)?.keyConsumed).toBe(false);
  });

  it('未分类错误给出返回修改，不再显示正在核验', async () => {
    vi.spyOn(kybApi, 'submit').mockRejectedValue(new Error('网络异常'));
    renderFlow();
    fireEvent.click(screen.getByRole('button', { name: '下一步，法人刷脸' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟通过刷脸' }));
    expect(await screen.findByRole('button', { name: '返回修改' })).toBeTruthy();
    expect(screen.getByText('网络异常')).toBeTruthy();
    expect(screen.queryByText('正在核验企业信息')).toBeNull();
  });

  it('业务失败把当前幂等键标成已消耗', async () => {
    vi.spyOn(kybApi, 'submit').mockResolvedValue({
      kybId: 'kyb_1',
      entityType: 'ENTERPRISE',
      companyName: '星辰企业',
      creditCode: '91310000TESTCODE',
      legalPersonName: '林晚',
      legalPersonIdMasked: '1101**********1234',
      status: 'REJECTED',
      remainingFreeAttempts: 1,
      rejectReason: '企业信息与法人信息不一致',
      verifiedAt: null,
      revokedAt: null,
      revokedReason: null,
    });
    const seen: AutoDraft[] = [];
    renderFlow({}, (next) => seen.push(next));
    fireEvent.click(screen.getByRole('button', { name: '下一步，法人刷脸' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟通过刷脸' }));
    await waitFor(() => expect(seen.some((item) => item.keyConsumed === true && item.idempotencyKey === 'key-old')).toBe(true));
    expect(screen.getByRole('button', { name: '修改信息并重试' })).toBeTruthy();
  });
});
