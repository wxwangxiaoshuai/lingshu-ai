import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isToolA2uiResultMarker } from '@lingshu/agent-runtime';
import * as dbModule from '@lingshu/db';
import {
  IdFactory,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
  type WecomMomentsTaskId,
  type WecomWakeupCampaignId,
} from '@lingshu/shared';
import { createSysWecomNurtureTools } from './sys-wecom-nurture.tools.js';

describe('sys-wecom-nurture.tools (P1-6B): IDEMPOTENT_REPLAY & 终态短路防重复下发', () => {
  const ctx: TenantContext = {
    tenantId: 'ten_p16b' as TenantId,
    userId: 'usr_p16b' as UserId,
    role: 'tenant_owner',
    storeId: 'st_p16b' as StoreId,
    traceId: 'trc_p16b' as TraceId,
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('所有外部写工具均声明 recoveryPolicy: IDEMPOTENT_REPLAY', () => {
    const tools = createSysWecomNurtureTools({
      db: {} as dbModule.LingShuDb,
      contactSyncService: { triggerSync: vi.fn() } as never,
      wakeupService: { decideCampaign: vi.fn(), nudgeUnconfirmedStaff: vi.fn() } as never,
      momentsService: { decideMomentsTask: vi.fn() } as never,
      feedbackService: { listInsights: vi.fn(), applyInsightFeedback: vi.fn() } as never,
    });

    const writeToolNames = [
      'sys_wecom_prepare_wakeup',
      'sys_wecom_prepare_moments',
      'sys_wecom_trigger_contact_sync',
      'sys_wecom_nudge_unconfirmed_staff',
    ];
    for (const name of writeToolNames) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, `missing tool ${name}`).toBeDefined();
      expect(tool?.recoveryPolicy).toBe('IDEMPOTENT_REPLAY');
    }
  });

  it('sys_wecom_prepare_wakeup 在草稿已进入 SENT 终态时直接短路返回，不二次调用 decideCampaign', async () => {
    const campaignId = IdFactory.wecomWakeupCampaign() as WecomWakeupCampaignId;
    vi.spyOn(dbModule, 'withTenantTransaction').mockImplementation(async (_db, _tid, fn) => fn({} as never));
    vi.spyOn(dbModule.wecomNurtureRepository, 'findCampaignById').mockResolvedValue({
      id: campaignId,
      title: '测试唤醒方案',
      status: 'SENT',
    } as never);

    const decideCampaign = vi.fn();
    const tools = createSysWecomNurtureTools({
      db: {} as dbModule.LingShuDb,
      wakeupService: { decideCampaign } as never,
    });

    const tool = tools.find((t) => t.name === 'sys_wecom_prepare_wakeup')!;
    const out = (await tool.execute(ctx, { campaignId }, new AbortController().signal)) as {
      ok: boolean;
      output: string;
    };
    expect(decideCampaign).not.toHaveBeenCalled();
    expect(out.ok).toBe(true);
    expect(out.output).toContain('SENT');
  });

  it('sys_wecom_prepare_moments 在草稿已进入 CANCELLED 终态时直接短路返回，不二次调用 decideMomentsTask', async () => {
    const taskId = IdFactory.wecomMomentsTask() as WecomMomentsTaskId;
    vi.spyOn(dbModule, 'withTenantTransaction').mockImplementation(async (_db, _tid, fn) => fn({} as never));
    vi.spyOn(dbModule.wecomNurtureRepository, 'findMomentsTaskById').mockResolvedValue({
      id: taskId,
      status: 'CANCELLED',
      scheduledDate: '2026-12-25',
    } as never);

    const decideMomentsTask = vi.fn();
    const tools = createSysWecomNurtureTools({
      db: {} as dbModule.LingShuDb,
      momentsService: { decideMomentsTask } as never,
    });

    const tool = tools.find((t) => t.name === 'sys_wecom_prepare_moments')!;
    const out = (await tool.execute(ctx, { taskId }, new AbortController().signal)) as {
      ok: boolean;
      output: string;
    };
    expect(decideMomentsTask).not.toHaveBeenCalled();
    expect(out.ok).toBe(true);
    expect(out.output).toContain('CANCELLED');
  });

  it('sys_wecom_feedback_summary 严格返回 ToolA2uiResultMarker（P0-02）', async () => {
    vi.spyOn(dbModule, 'withTenantTransaction').mockImplementation(async (_db, _tid, fn) => fn({} as never));
    vi.spyOn(dbModule.wecomNurtureSyncRepository, 'listFeedbackInsights').mockResolvedValue([
      {
        id: IdFactory.wecomFeedbackInsight(),
        kind: 'KF_BLIND_SPOT',
        title: '客户高频询问周末预约时段',
        hitCount: 6,
        suggestedTarget: 'KB_QA',
        status: 'PENDING',
      },
    ] as never);
    vi.spyOn(dbModule.subscriptionRepository, 'findByTenant').mockResolvedValue({ planCode: 'PRO' } as never);

    const tools = createSysWecomNurtureTools({ db: {} as dbModule.LingShuDb });
    const tool = tools.find((t) => t.name === 'sys_wecom_feedback_summary')!;
    const out = await tool.execute(ctx, { windowDays: 7 }, new AbortController().signal);
    expect(isToolA2uiResultMarker(out)).toBe(true);
    if (isToolA2uiResultMarker(out)) {
      expect(out.__a2uiSurfaces).toHaveLength(1);
      const first = out.__a2uiSurfaces[0];
      expect(first && 'updateComponents' in first).toBe(true);
      if (first && 'updateComponents' in first) {
        expect(first.updateComponents.components[0]?.component).toBe('wecom_feedback_digest');
      }
    }
  });

  it('sys_wecom_wakeup_radar 对非老板角色强制收敛至 ctx.storeId（P1-R2-01）', async () => {
    const storeA = IdFactory.store();
    const storeB = IdFactory.store();
    const managerCtx: TenantContext = {
      ...ctx,
      role: 'store_manager',
      storeId: storeA,
    };
    const scanSilentOpportunities = vi.fn().mockResolvedValue({ eligible: [], totalSkipped: 0 });
    const tools = createSysWecomNurtureTools({
      db: {} as dbModule.LingShuDb,
      wakeupService: { scanSilentOpportunities } as never,
    });
    const tool = tools.find((t) => t.name === 'sys_wecom_wakeup_radar')!;
    await tool.execute(managerCtx, { storeId: storeB }, new AbortController().signal);
    expect(scanSilentOpportunities).toHaveBeenCalledWith(managerCtx, { storeId: storeA });
  });
});
