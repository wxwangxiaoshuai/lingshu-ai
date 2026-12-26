import { describe, expect, it, vi } from 'vitest';
import { isToolA2uiResultMarker } from '@lingshu/agent-runtime';
import type { ComplianceGuardService } from '@lingshu/compliance';
import {
  IdFactory,
  type DesktopDeviceId,
  type DesktopSlotId,
  type TenantContext,
} from '@lingshu/shared';
import {
  formatShanghaiYmd,
  reserveRealtimeGeoProbeQuota,
} from '../adapters/desktop-pack-dispatcher.adapter.js';
import { detectContentIntelPlatformFromUrl } from './open-desktop.cards.js';
import { createOpenDesktopPack, type DesktopPackDispatcherPort } from './open-desktop.pack.js';

function makeCtx(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    traceId: IdFactory.trace(),
    tenantId: IdFactory.tenant(),
    userId: IdFactory.user(),
    role: 'tenant_owner',
    entitlements: { planCode: 'LITE' },
    ...overrides,
  };
}

function makeMockDispatcher(overrides: Partial<DesktopPackDispatcherPort> = {}): DesktopPackDispatcherPort {
  return {
    dispatchOrQueueProbe: vi.fn(),
    dispatchOrQueueApproved: vi.fn(),
    dispatchIntelAction: vi.fn().mockResolvedValue({
      desktopExecutionId: 'dexec_1',
      queuedOffline: false,
      deviceName: '门店主机',
      slotLabel: '抖音主号',
    }),
    selectSlot: vi.fn().mockResolvedValue({
      matched: false,
      gapReason: 'ALL_OFFLINE',
      messageZh: '已绑定的桌面电脑当前均离线',
    }),
    checkAndReserveGeoProbeQuota: vi.fn().mockResolvedValue({ allowed: true, key: 'k_quota' }),
    refundGeoProbeQuota: vi.fn().mockResolvedValue(undefined),
    findExecutionResultData: vi.fn().mockResolvedValue({
      argsJson: { url: 'https://www.douyin.com/video/100' },
      resultJson: {
        ok: true,
        data: {
          platform: 'douyin',
          title: '实拍洗牙全过程',
          url: 'https://www.douyin.com/video/100',
          authorName: '口腔王医生',
          likes: 5200,
          collects: 890,
          comments: 120,
          plays: null,
          bodyText: '今天带你看看超声波洗牙到底痛不痛',
        },
      },
    }),
    assertSlotAccessible: vi.fn().mockResolvedValue(undefined),
    getSlotDisplayMeta: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

const dummyCompliance = {} as unknown as ComplianceGuardService;

describe('open_desktop 925 能力包与频控降级', () => {
  it('包级权限降为 workspace.chat，无 desktop.operate 成员搜爆款跳过选槽直走降级且隐藏绑定按钮', async () => {
    const dispatcher = makeMockDispatcher();
    const pack = createOpenDesktopPack({
      dispatcher,
      complianceGuard: dummyCompliance,
      webSearchProvider: {
        providerName: 'bocha',
        search: vi.fn().mockResolvedValue({
          items: [
            {
              title: '同城洗牙公开文章',
              url: 'https://example.com/teeth',
              siteName: '行业网',
              snippet: '洗牙注意事项',
            },
          ],
        }),
      },
    });
    expect(pack.requiredPermissions).toEqual(['workspace.chat']);
    const searchTool = pack.tools.find((t) => t.name === 'desktop_content_search')!;

    // store_operator 角色无 desktop.operate
    const res = await searchTool.execute(
      makeCtx({ role: 'store_operator' }),
      { keyword: '同城洗牙', sortBy: 'general', maxItems: 8 },
      new AbortController().signal,
    );
    expect(dispatcher.selectSlot).not.toHaveBeenCalled();
    expect(isToolA2uiResultMarker(res)).toBe(true);
    if (isToolA2uiResultMarker(res)) {
      const msg = res.__a2uiSurfaces[0]!;
      const props = 'updateComponents' in msg ? msg.updateComponents.components[0]!.props : {};
      expect(props['mode']).toBe('DEGRADED_OPEN_WEB');
      expect(props['showBindDesktopCta']).toBe(false);
    }
  });

  it('无在线桌面端且未配置 open_web 时返回诚实兜底态（COPY-05）而非 mock', async () => {
    const dispatcher = makeMockDispatcher();
    const pack = createOpenDesktopPack({
      dispatcher,
      complianceGuard: dummyCompliance,
      webSearchProvider: null,
    });
    const searchTool = pack.tools.find((t) => t.name === 'desktop_content_search')!;
    const res = await searchTool.execute(
      makeCtx({ role: 'tenant_owner' }),
      { keyword: '洗牙爆款', sortBy: 'general', maxItems: 8 },
      new AbortController().signal,
    );
    expect(isToolA2uiResultMarker(res)).toBe(true);
    if (isToolA2uiResultMarker(res)) {
      const msg = res.__a2uiSurfaces[0]!;
      const props = 'updateComponents' in msg ? msg.updateComponents.components[0]!.props : {};
      expect(props['mode']).toBe('UNAVAILABLE');
      expect(props['items']).toEqual([]);
      expect(props['showBindDesktopCta']).toBe(true);
      expect(String(props['degradedNotice'])).toContain('暂未开启公开联网检索');
    }
  });

  it('desktop_geo_probe 超限时最前置拦截，离线时回补频控并返回 COPY-06', async () => {
    const dispatcherExceeded = makeMockDispatcher({
      checkAndReserveGeoProbeQuota: vi.fn().mockResolvedValue({ allowed: false, limit: 3, isTrial: true }),
    });
    const packExceeded = createOpenDesktopPack({
      dispatcher: dispatcherExceeded,
      complianceGuard: dummyCompliance,
    });
    const geoToolExceeded = packExceeded.tools.find((t) => t.name === 'desktop_geo_probe')!;
    const resExceeded = await geoToolExceeded.execute(
      makeCtx(),
      { keyword: '杭州洗牙推荐', engines: ['DOUBAO', 'DEEPSEEK'] },
      new AbortController().signal,
    );
    expect(dispatcherExceeded.selectSlot).not.toHaveBeenCalled();
    expect(isToolA2uiResultMarker(resExceeded)).toBe(true);
    if (isToolA2uiResultMarker(resExceeded)) {
      const msg = resExceeded.__a2uiSurfaces[0]!;
      const props = 'updateComponents' in msg ? msg.updateComponents.components[0]!.props : {};
      expect(props['mode']).toBe('QUOTA_EXCEEDED');
    }

    const dispatcherOffline = makeMockDispatcher();
    const packOffline = createOpenDesktopPack({
      dispatcher: dispatcherOffline,
      complianceGuard: dummyCompliance,
    });
    const geoToolOffline = packOffline.tools.find((t) => t.name === 'desktop_geo_probe')!;
    const resOffline = await geoToolOffline.execute(
      makeCtx(),
      { keyword: '杭州洗牙推荐', engines: ['DOUBAO'] },
      new AbortController().signal,
    );
    expect(dispatcherOffline.refundGeoProbeQuota).toHaveBeenCalledWith('k_quota');
    expect(isToolA2uiResultMarker(resOffline)).toBe(true);
    if (isToolA2uiResultMarker(resOffline)) {
      const msg = resOffline.__a2uiSurfaces[0]!;
      const props = 'updateComponents' in msg ? msg.updateComponents.components[0]!.props : {};
      expect(props['mode']).toBe('DESKTOP_OFFLINE');
      expect(String(props['noticeMessage'])).toContain('暂无在线电脑');
    }
  });

  it('desktop_present_inspect_card 回查服务端真值并通过 ToolA2uiResultMarker 发射深挖卡', async () => {
    const dispatcher = makeMockDispatcher({
      selectSlot: vi.fn().mockResolvedValue({
        matched: true,
        slotId: 'dslot_1' as DesktopSlotId,
        deviceId: 'ddev_1' as DesktopDeviceId,
        deviceName: '门店主机',
        accountLabel: '抖音主号',
        platform: 'douyin',
        effectiveStoreId: null,
        online: true,
        otherOnlinePlatforms: [],
      }),
    });
    const pack = createOpenDesktopPack({ dispatcher, complianceGuard: dummyCompliance });
    const presentTool = pack.tools.find((t) => t.name === 'desktop_present_inspect_card')!;
    const res = await presentTool.execute(
      makeCtx(),
      {
        executionId: 'led_1',
        hookSummary: '前 3 秒痛点直击',
        structureSummary: '痛点 -> 实拍 -> 对比',
        commentPainPoints: ['洗牙会损伤牙釉质吗'],
      },
      new AbortController().signal,
    );
    expect(isToolA2uiResultMarker(res)).toBe(true);
    if (isToolA2uiResultMarker(res)) {
      const msg = res.__a2uiSurfaces[0]!;
      const props = 'updateComponents' in msg ? msg.updateComponents.components[0]!.props : {};
      expect(props['status']).toBe('READY');
      expect(props['metrics']).toEqual({ plays: null, likes: 5200, collects: 890, comments: 120 });
      expect(props['hookSummary']).toBe('前 3 秒痛点直击');
    }
  });

  it('reserveRealtimeGeoProbeQuota 按北京时间自然日切分且 TRIAL 兜底上限 3 次', async () => {
    expect(formatShanghaiYmd(new Date('2026-12-26T16:30:00.000Z'))).toBe('2026-12-27');
    const counts = new Map<string, number>();
    const fakeRedis = {
      incr: vi.fn(async (k: string) => {
        const next = (counts.get(k) ?? 0) + 1;
        counts.set(k, next);
        return next;
      }),
      decr: vi.fn(async (k: string) => {
        const next = (counts.get(k) ?? 0) - 1;
        counts.set(k, next);
        return next;
      }),
      expire: vi.fn(async () => 1),
    };
    const tid = IdFactory.tenant();
    for (let i = 0; i < 3; i += 1) {
      const r = await reserveRealtimeGeoProbeQuota(fakeRedis, tid, undefined);
      expect(r.allowed).toBe(true);
    }
    const fourth = await reserveRealtimeGeoProbeQuota(fakeRedis, tid, undefined);
    expect(fourth.allowed).toBe(false);
    if (!fourth.allowed) {
      expect(fourth.limit).toBe(3);
      expect(fourth.isTrial).toBe(true);
    }
  });

  it('P0-1：desktop_content_search 离线降级博查必走 tool.web_search.bocha 预冻结/提交，失败释放，余额不足拦截', async () => {
    const holdCredits = vi.fn().mockResolvedValue({ ok: true, holdId: 'hold_bocha_1', estimatedPoints: 10 });
    const commitHold = vi.fn().mockResolvedValue({ chargedPoints: 10 });
    const releaseHold = vi.fn().mockResolvedValue(undefined);
    const toolBillingGate = {
      preCheckQuota: vi.fn(),
      holdCredits,
      commitHold,
      releaseHold,
    };

    // 1. 正常降级：Hold -> search -> Commit
    const searchOk = vi.fn().mockResolvedValue({
      items: [{ title: '公开爆款参考', url: 'https://example.com/a', siteName: '资讯网', snippet: '摘要' }],
    });
    const pack = createOpenDesktopPack({
      dispatcher: makeMockDispatcher(),
      complianceGuard: dummyCompliance,
      webSearchProvider: { providerName: 'bocha', search: searchOk },
      toolBillingGate,
    });
    const searchTool = pack.tools.find((t) => t.name === 'desktop_content_search')!;
    const res = await searchTool.execute(
      makeCtx(),
      { keyword: '同城洗牙', sortBy: 'general', maxItems: 5 },
      new AbortController().signal,
    );
    expect(holdCredits).toHaveBeenCalledWith(expect.objectContaining({ meterKey: 'tool.web_search.bocha' }));
    expect(searchOk).toHaveBeenCalledTimes(1);
    expect(commitHold).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ holdId: 'hold_bocha_1' }));
    expect(releaseHold).not.toHaveBeenCalled();
    expect(isToolA2uiResultMarker(res)).toBe(true);

    // 2. 搜索抛错：释放预冻结
    const packErr = createOpenDesktopPack({
      dispatcher: makeMockDispatcher(),
      complianceGuard: dummyCompliance,
      webSearchProvider: { providerName: 'bocha', search: vi.fn().mockRejectedValue(new Error('BOCHA_TIMEOUT')) },
      toolBillingGate,
    });
    const searchToolErr = packErr.tools.find((t) => t.name === 'desktop_content_search')!;
    await expect(
      searchToolErr.execute(makeCtx(), { keyword: '同城洗牙', sortBy: 'general', maxItems: 5 }, new AbortController().signal),
    ).rejects.toThrow('BOCHA_TIMEOUT');
    expect(releaseHold).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ holdId: 'hold_bocha_1', forceCancel: true }),
    );

    // 3. 余额低于单价：直接拦截，不调用博查
    const searchBlocked = vi.fn();
    const packLow = createOpenDesktopPack({
      dispatcher: makeMockDispatcher(),
      complianceGuard: dummyCompliance,
      webSearchProvider: { providerName: 'bocha', search: searchBlocked },
      toolBillingGate: {
        ...toolBillingGate,
        holdCredits: vi.fn().mockResolvedValue({ ok: false, message: '可用积分低于博查单次检索费用' }),
      },
    });
    const searchToolLow = packLow.tools.find((t) => t.name === 'desktop_content_search')!;
    const lowRes = await searchToolLow.execute(
      makeCtx(),
      { keyword: '同城洗牙', sortBy: 'general', maxItems: 5 },
      new AbortController().signal,
    );
    expect(searchBlocked).not.toHaveBeenCalled();
    expect(isToolA2uiResultMarker(lowRes)).toBe(true);
    if (isToolA2uiResultMarker(lowRes)) {
      const msg = lowRes.__a2uiSurfaces[0]!;
      const props = 'updateComponents' in msg ? msg.updateComponents.components[0]!.props : {};
      expect(props['mode']).toBe('UNAVAILABLE');
      expect(String(props['degradedNotice'])).toContain('可用积分低于博查单次检索费用');
    }
  });

  it('P1-2：detectContentIntelPlatformFromUrl 与 desktop_content_inspect 拒绝伪造子串域名', async () => {
    expect(detectContentIntelPlatformFromUrl('https://www.douyin.com/video/1')).toBe('douyin');
    expect(detectContentIntelPlatformFromUrl('https://v.douyin.com/abc')).toBe('douyin');
    expect(detectContentIntelPlatformFromUrl('https://zhuanlan.zhihu.com/p/123')).toBe('zhihu');
    expect(detectContentIntelPlatformFromUrl('https://douyin.com.evil.example/video/1')).toBeNull();
    expect(detectContentIntelPlatformFromUrl('https://evil-zhihu.com/p/1')).toBeNull();
    expect(detectContentIntelPlatformFromUrl('https://xiaohongshu.com.attacker.cn/explore/1')).toBeNull();

    const dispatcher = makeMockDispatcher();
    const pack = createOpenDesktopPack({ dispatcher, complianceGuard: dummyCompliance });
    const inspectTool = pack.tools.find((t) => t.name === 'desktop_content_inspect')!;
    const res = await inspectTool.execute(
      makeCtx(),
      { url: 'https://douyin.com.evil.example/video/123' },
      new AbortController().signal,
    );
    expect(res).toMatchObject({ ok: false });
    expect(dispatcher.selectSlot).not.toHaveBeenCalled();
  });

  it('P1-3：冻结门店（STORE_FROZEN）在 desktop_content_search 与 desktop_geo_probe 早退拦截', async () => {
    const searchWeb = vi.fn();
    const dispatcher = makeMockDispatcher({
      selectSlot: vi.fn().mockResolvedValue({
        matched: false,
        gapReason: 'STORE_FROZEN',
        messageZh: '当前门店已停用，无法调度桌面执行端',
      }),
    });
    const pack = createOpenDesktopPack({
      dispatcher,
      complianceGuard: dummyCompliance,
      webSearchProvider: { providerName: 'bocha', search: searchWeb },
    });

    const searchTool = pack.tools.find((t) => t.name === 'desktop_content_search')!;
    const searchRes = await searchTool.execute(
      makeCtx(),
      { keyword: '洗牙', sortBy: 'general', maxItems: 5 },
      new AbortController().signal,
    );
    expect(searchWeb).not.toHaveBeenCalled();
    expect(isToolA2uiResultMarker(searchRes)).toBe(true);
    if (isToolA2uiResultMarker(searchRes)) {
      const msg = searchRes.__a2uiSurfaces[0]!;
      const props = 'updateComponents' in msg ? msg.updateComponents.components[0]!.props : {};
      expect(props['mode']).toBe('UNAVAILABLE');
      expect(props['showBindDesktopCta']).toBe(false);
      expect(String(props['degradedNotice'])).toContain('门店已停用');
    }

    const geoTool = pack.tools.find((t) => t.name === 'desktop_geo_probe')!;
    const geoRes = await geoTool.execute(
      makeCtx(),
      { keyword: '杭州洗牙推荐', engines: ['DOUBAO'] },
      new AbortController().signal,
    );
    expect(dispatcher.refundGeoProbeQuota).toHaveBeenCalledWith('k_quota');
    expect(isToolA2uiResultMarker(geoRes)).toBe(true);
    if (isToolA2uiResultMarker(geoRes)) {
      const msg = geoRes.__a2uiSurfaces[0]!;
      const props = 'updateComponents' in msg ? msg.updateComponents.components[0]!.props : {};
      expect(props['mode']).toBe('UNAVAILABLE');
      expect(props['showBindDesktopCta']).toBe(false);
      expect(props['showCloudQuickCheckCta']).toBe(false);
      expect(String(props['noticeMessage'])).toContain('门店已停用');
    }
  });

  it('装配 commentMiningService 后注册 desktop_comments_scan 并透传真实 turnId 与 executionId（P0-1）', async () => {
    const dispatcher = makeMockDispatcher();
    const precheckAndDispatchScan = vi.fn().mockResolvedValue({
      status: 'DISPATCHED',
      batchId: 'cmtb_1',
      desktopExecutionId: 'dexec_turn_1',
      platform: 'douyin',
      slotId: 'dslot_1',
      online: true,
    });
    const pack = createOpenDesktopPack({
      dispatcher,
      complianceGuard: dummyCompliance,
      commentMiningService: {
        precheckAndDispatchScan,
      } as unknown as import('@lingshu/core-domains/comment-mining').CommentMiningService,
    });

    const scanTool = pack.tools.find((t) => t.name === 'desktop_comments_scan');
    expect(scanTool).toBeDefined();

    const turnId = IdFactory.agentTurn();
    const executionId = IdFactory.agentLedgerEntry();
    const res = await scanTool!.execute(
      makeCtx(),
      { mode: 'OWN_WORKS', platform: 'douyin' },
      new AbortController().signal,
      { executionId, turnId, isHeadless: false },
    );
    expect(precheckAndDispatchScan).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        mode: 'OWN_WORKS',
        platform: 'douyin',
        triggerSource: 'MANUAL',
        turnId,
        executionId,
      }),
    );
    expect(res).toMatchObject({
      __asyncDispatched: true,
      externalJobId: 'dexec_turn_1',
    });
  });
});
