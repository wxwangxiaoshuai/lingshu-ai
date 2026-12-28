import type { BusinessProfileViewDto, StoreId } from '@lingshu/shared';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { merchantAgentApi } from '../../api/agent-api';
import { AiPreferenceModal } from './AiPreferenceModal';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const emptyFields = {
  industry: null,
  mainProducts: null,
  priceBand: null,
  targetAudience: null,
  brandTone: null,
  businessKpi: null,
} as const;

const storeFilled = {
  industry: '美发行业——烫染/造型专门店，主打设计感与色彩',
  mainProducts: '烫染后护理、头皮隔离、造型剪裁；差异化卖点为「健康烫染、不伤发」',
  priceBand: '客单价 300～600 元（中端价位）',
  targetAudience: '不限年龄，面向所有有烫染、护理与剪裁需求的顾客，共通关注点为发质健康',
  brandTone: '专业安心：强调技术与发质健康，让顾客放心，不夸大、不硬推销',
  businessKpi: '核心 KPI 为到店客流量（新客到店数优先）',
} as const;

function makeStoreOnlyProfile(): BusinessProfileViewDto {
  return {
    storeId: 'st_single',
    storeName: '飞扬美发（总店）',
    brandProfile: emptyFields,
    storeProfile: storeFilled,
    effectiveProfile: storeFilled,
    fieldSources: {
      industry: 'STORE',
      mainProducts: 'STORE',
      priceBand: 'STORE',
      targetAudience: 'STORE',
      brandTone: 'STORE',
      businessKpi: 'STORE',
    },
    lastUpdated: {
      byUserId: 'usr_owner',
      byName: '汪小帅',
      sourceType: 'CHAT_EXTRACTED',
      updatedAt: '2026-12-24T09:00:14.000Z',
    },
    canEditBrand: true,
    canEditStore: true,
  };
}

it('单店租户打开管家设置时回显对话写入的门店经营画像', async () => {
  vi.spyOn(merchantAgentApi, 'listMemories').mockResolvedValue({
    items: [],
    tokenBreakdown: { profile: 81, team: 0, personal: 0, total: 81, budget: 1500 },
  });
  vi.spyOn(merchantAgentApi, 'getBusinessProfile').mockResolvedValue(makeStoreOnlyProfile());

  render(
    <AiPreferenceModal
      open
      onOpenChange={vi.fn()}
      role="tenant_owner"
      isSingleStore
      stores={[{ id: 'st_single' as StoreId, name: '飞扬美发（总店）' }]}
      currentStoreId={'st_single' as StoreId}
    />,
  );

  await waitFor(() => {
    expect(screen.getByLabelText('行业与品类')).toHaveProperty(
      'value',
      '美发行业——烫染/造型专门店，主打设计感与色彩',
    );
  });
  expect(screen.getByLabelText('主打产品与核心卖点')).toHaveProperty(
    'value',
    '烫染后护理、头皮隔离、造型剪裁；差异化卖点为「健康烫染、不伤发」',
  );
  expect(screen.getByLabelText('客单价区间')).toHaveProperty('value', '客单价 300～600 元（中端价位）');
  const profileLabels = screen.getAllByText(/行业与品类|客单价区间|主打产品与核心卖点/).map((node) => node.textContent);
  expect(profileLabels.slice(0, 3)).toEqual(['行业与品类', '客单价区间', '主打产品与核心卖点']);
  expect(screen.queryByText('尚未填写经营画像。填写后，总管家与所有专项数字员工都将自动按此口径工作。')).toBeNull();
  expect(screen.getByRole('meter', { name: '管家记忆容量' })).toBeTruthy();
  expect(screen.getByText('管家记忆容量：已用 5%')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: '关闭' }).length).toBeGreaterThanOrEqual(1);
  expect(screen.getByRole('button', { name: '保存设置' })).toBeTruthy();
});
