import { describe, expect, it, vi } from 'vitest';
import { hasPermission, type HandoffId, type LeadId, type StoreId, type TenantContext, type TenantId, type TraceId, type UserId } from '@lingshu/shared';
import { createSysLeadCardBuilders, createSysLeadPack } from './sys-lead.pack.js';

function makeCtx(role: TenantContext['role']): TenantContext {
  return {
    traceId: 'trc_test001' as TraceId,
    tenantId: 'tn_test001' as TenantId,
    storeId: 'st_test001' as StoreId,
    userId: 'usr_test001' as UserId,
    role,
  };
}

describe('sys_lead system capability pack (T4)', () => {
  it('prunes tools by role permissions (store_operator has lead.view/follow but NOT lead.handoff)', () => {
    const pack = createSysLeadPack({});
    const operatorTools = pack.tools.filter(
      (t) => !t.requiredPermission || hasPermission('store_operator', t.requiredPermission),
    );
    const managerTools = pack.tools.filter(
      (t) => !t.requiredPermission || hasPermission('store_manager', t.requiredPermission),
    );

    expect(operatorTools.map((t) => t.name)).toEqual([
      'sys_lead_list',
      'sys_lead_roi_summary',
      'sys_lead_create',
      'sys_lead_progress',
    ]);
    expect(managerTools.map((t) => t.name)).toContain('sys_lead_handoff');
  });

  it('builds L2 confirm cards for sys_lead_create and sys_lead_progress', async () => {
    const builders = createSysLeadCardBuilders();
    const createBuilder = builders.get('sys_lead_create')!;
    const card = (await createBuilder(makeCtx('store_manager'), {
      approvalId: 'hitl_001',
      toolName: 'sys_lead_create',
      level: 'L2_INLINE_CONFIRM',
      args: { customerName: '王女士', phone: '13800138000', sourceChannel: 'GEO_PAGE', intentTag: '种植牙' },
    })) as { title: string; a2uiCard: unknown };
    expect(card.title).toContain('王女士');
    expect(JSON.stringify(card.a2uiCard)).not.toContain('13800138000');
    expect(JSON.stringify(card.a2uiCard)).toContain('138****8000');
  });

  it('emits degraded lead_handoff A2UI card when credit pre-check fails', async () => {
    const pack = createSysLeadPack({
      leadManagementService: {
        getLeadDetail: vi.fn().mockResolvedValue({
          id: 'ld_001' as LeadId,
          customerName: '李先生',
          firstTouchChannelLabel: 'AI 品牌名片页',
          firstTouchIntentTag: '隐形矫正',
          lastTouchIntentTag: '隐形矫正',
        }),
      } as never,
      leadHandoffBus: {
        dispatchLeadHandoff: vi.fn().mockResolvedValue({
          handoffState: 'DEGRADED',
          handoffId: null as HandoffId | null,
          toAgentCode: 'private_sales',
          toAgentName: '私域销售助手',
          degradedCode: 'INSUFFICIENT_CREDITS',
          degradedReasonZh: '线索已安全入池，因当前积分不足暂未唤醒私域销售助手。',
        }),
        onHandoffSettledInTx: vi.fn(),
      },
    });
    const handoffTool = pack.tools.find((t) => t.name === 'sys_lead_handoff')!;
    const res = (await handoffTool.execute(
      makeCtx('tenant_owner'),
      { leadId: 'ld_001' as LeadId, targetAgentCode: 'private_sales' } as never,
      new AbortController().signal,
    )) as { __a2uiSurfaces: unknown[]; data: Record<string, unknown> };

    expect(res.__a2uiSurfaces).toHaveLength(1);
    const surfaceJson = JSON.stringify(res.__a2uiSurfaces[0]);
    expect(surfaceJson).toContain('"component":"lead_handoff"');
    expect(surfaceJson).toContain('"status":"DEGRADED"');
    expect(surfaceJson).toContain('"canRetry":true');
    expect(res.data.degradedCode).toBe('INSUFFICIENT_CREDITS');
  });
});
