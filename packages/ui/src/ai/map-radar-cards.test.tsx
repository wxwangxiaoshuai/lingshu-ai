import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LiquidActionProvider } from './liquid-action-button.js';
import { MapLeadRadarCard } from './map-lead-radar-card.js';
import { MapPoiCompetitorRadarCard } from './map-poi-competitor-radar-card.js';
import type { MapPoiRadarSnapshotId, MapSearchBatchId, StoreId } from '@lingshu/shared';

describe('Feature 923 A2UI Map Radar Cards', () => {
  it('MapLeadRadarCard 渲染清洗统计、无电话提示、已入池收敛态与 TRIAL 升级引导', () => {
    const onInspectModal = vi.fn();
    const onAgentContinue = vi.fn();
    const adapter = {
      onInspectModal,
      onSafeNavigate: vi.fn(),
      onAgentContinue,
    };
    const { rerender } = render(
      <LiquidActionProvider adapter={adapter} surfaceId="sfc_map_1" catalogId="lingshu.business">
        <MapLeadRadarCard
          batchId={'msb_test123456' as MapSearchBatchId}
          city="北京"
          districtLabel="三里屯"
          industryKeyword="口腔"
          radiusMeters={3000}
          batchTag="12/26 三里屯3km口腔扫街"
          totalCount={2}
          stats={{ totalRaw: 5, chainFiltered: 2, existingFiltered: 1, noPhoneCount: 1 }}
          items={[
            {
              poiFingerprint: 'fp_1',
              name: '悦美口腔',
              address: '三里屯路18号',
              distanceMeters: 420,
              publicPhone: '010-85231001',
              noPublicPhone: false,
              isSuspectedChain: false,
              rating: 4.8,
              callScriptPreview: '电联破冰话术测试',
              visitScriptPreview: '到店破冰话术测试',
              locked: false,
            },
            {
              poiFingerprint: 'fp_2',
              name: '明德口腔',
              address: '幸福二村9号',
              distanceMeters: 850,
              publicPhone: null,
              noPublicPhone: true,
              isSuspectedChain: false,
              rating: 4.5,
              callScriptPreview: '无电话电联',
              visitScriptPreview: '顺路到店话术',
              locked: false,
            },
          ]}
          isTrialPlan={false}
          lockedCount={0}
          importedPoiKeys={[]}
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText(/暂无公开电话 · 适合顺路登门/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /一键入线索池（2 家）/ })).toBeTruthy();

    // P1-4：本地筛选（仅看顺路登门）
    fireEvent.click(screen.getByRole('button', { name: /顺路登门（1）/ }));
    expect(screen.queryByText('悦美口腔')).toBeNull();
    expect(screen.getByText('明德口腔')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /全部（2）/ }));

    // P1-4：取消勾选一家商户后，入池按钮数量同步减少
    fireEvent.click(screen.getByLabelText('选择悦美口腔入池'));
    expect(screen.getByRole('button', { name: /一键入线索池（1 家）/ })).toBeTruthy();

    // P1-4：单店「摸底网上口碑」触发 AGENT_CONTINUE（气泡仅传干净人话，ID 走 formValues）
    fireEvent.click(screen.getAllByRole('button', { name: '摸底网上口碑' })[0]!);
    expect(onAgentContinue).toHaveBeenCalledWith(
      expect.objectContaining({
        actionName: 'map.inspect_store',
        formValues: expect.objectContaining({ poiFingerprint: 'fp_1' }),
      }),
      expect.not.stringContaining('fp_1'),
    );

    // 点击「查看扫街路线」派发 INSPECT_NAV map_route_planner
    fireEvent.click(screen.getByRole('button', { name: /查看扫街路线/ }));
    expect(onInspectModal).toHaveBeenCalledWith({ modalKind: 'map_route_planner', refId: 'msb_test123456' });

    // 模拟 card/state_updated 回放后全部已入池 → 收敛为「已入池 1 家」且入池按钮消失
    rerender(
      <LiquidActionProvider adapter={adapter} surfaceId="sfc_map_1" catalogId="lingshu.business">
        <MapLeadRadarCard
          batchId={'msb_test123456' as MapSearchBatchId}
          city="北京"
          districtLabel="三里屯"
          industryKeyword="口腔"
          radiusMeters={3000}
          batchTag="12/26 三里屯3km口腔扫街"
          totalCount={2}
          stats={{ totalRaw: 5, chainFiltered: 2, existingFiltered: 1, noPhoneCount: 1 }}
          items={[
            {
              poiFingerprint: 'fp_1',
              name: '悦美口腔',
              address: '三里屯路18号',
              distanceMeters: 420,
              publicPhone: '010-85231001',
              noPublicPhone: false,
              isSuspectedChain: false,
              rating: 4.8,
              callScriptPreview: '电联破冰话术测试',
              visitScriptPreview: '到店破冰话术测试',
              locked: false,
            },
          ]}
          isTrialPlan={false}
          lockedCount={0}
          importedPoiKeys={['fp_1']}
        />
      </LiquidActionProvider>,
    );
    expect(screen.getByText(/已入池 1 家/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /一键入线索池/ })).toBeNull();
  });

  it('MapPoiCompetitorRadarCard 渲染健康分、扩圈提示、桌面端增强状态与修复指引展开', () => {
    const adapter = {
      onInspectModal: vi.fn(),
      onSafeNavigate: vi.fn(),
    };
    render(
      <LiquidActionProvider adapter={adapter} surfaceId="sfc_poi_1" catalogId="lingshu.business">
        <MapPoiCompetitorRadarCard
          snapshotId={'mpr_test123456' as MapPoiRadarSnapshotId}
          storeId={'st_test123456' as StoreId}
          storeName="灵枢口腔三里屯店"
          storeAddress="朝阳区三里屯路19号"
          healthScore={75}
          actualRadiusMeters={5000}
          expandedTo5km={true}
          desktopEnhanced={false}
          enhancementStatus="DEGRADED"
          canEnablePatrol={true}
          ownPoiItems={[
            {
              platform: 'AMAP',
              platformLabel: '高德地图',
              auditStatus: 'CONSISTENT',
            },
            {
              platform: 'DIANPING',
              platformLabel: '大众点评',
              auditStatus: 'NOT_FOUND',
              diffSummary: '未检索到本店官方收录',
              fixCopyPack: '门店名称：灵枢口腔三里屯店',
              claimSteps: ['打开美团开店宝认领门店'],
            },
          ]}
          competitors={[
            {
              name: '周边竞品A',
              distanceMeters: 620,
              rating: 4.2,
              painPoints: [{ weakness: '周末排队久', counterAngle: '预约免排队' }],
              locked: false,
            },
          ]}
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText(/3km 同类较少，已自动扩圈至 5km/)).toBeTruthy();
    expect(screen.getByText(/连接畅营家电脑助手可解锁大众点评/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /修复指引/ }));
    expect(screen.getByText(/打开美团开店宝认领门店/)).toBeTruthy();
  });
});
