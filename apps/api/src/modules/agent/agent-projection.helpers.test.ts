import { describe, expect, it } from 'vitest';
import type { HitlApprovalRow } from '@lingshu/db';
import type { StoreId, TenantId, UserId } from '@lingshu/shared';
import { evaluateCanDecideApproval, toHitlApprovalViewDto } from './agent-projection.helpers.js';

function makeApprovalRow(overrides: Partial<HitlApprovalRow> = {}): HitlApprovalRow {
  const now = new Date('2026-12-10T10:00:00.000Z');
  return {
    id: 'hitl_01',
    tenantId: 'tn_01' as TenantId,
    storeId: 'st_01' as StoreId,
    sessionId: 'sess_01',
    runId: 'run_01',
    agentCode: 'orchestrator',
    actionType: 'content.publish',
    toolName: 'content_publish',
    toolCallId: 'tc_01',
    level: 'L2_INLINE_CONFIRM',
    requiredPermission: 'content.publish',
    title: '发布小红书笔记',
    summary: '确认发布至门店官方账号',
    status: 'PENDING',
    originalArgs: { title: '原标题' },
    editedArgs: null,
    editDiff: null,
    editDistanceBps: null,
    checkpointRef: { authScope: 'TENANT', estimatedCreditPoints: 120, editableFields: [] },
    requestedBy: 'usr_op_1' as UserId,
    decidedBy: null,
    decidedByRole: null,
    decisionReason: null,
    decisionIdempotencyKey: null,
    resumeRunId: null,
    expiresAt: new Date('2026-12-11T10:00:00.000Z'),
    decidedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('agent-projection.helpers', () => {
  const nowMs = new Date('2026-12-10T12:00:00.000Z').getTime();

  it('老板与本店店长可裁决 TENANT 作用域待审单，跨店店长与执行专员不可裁决', () => {
    const row = makeApprovalRow();
    expect(
      evaluateCanDecideApproval({ userId: 'usr_owner' as UserId, role: 'tenant_owner', storeId: 'st_02' as StoreId }, row, nowMs).canDecide,
    ).toBe(true);
    expect(
      evaluateCanDecideApproval({ userId: 'usr_mgr1' as UserId, role: 'store_manager', storeId: 'st_01' as StoreId }, row, nowMs).canDecide,
    ).toBe(true);
    expect(
      evaluateCanDecideApproval({ userId: 'usr_mgr2' as UserId, role: 'store_manager', storeId: 'st_02' as StoreId }, row, nowMs).canDecide,
    ).toBe(false);
    expect(
      evaluateCanDecideApproval({ userId: 'usr_op_1' as UserId, role: 'store_operator', storeId: 'st_01' as StoreId }, row, nowMs).canDecide,
    ).toBe(false);
  });

  it('USER_PERSONAL 个人授权单严禁他人代批（即使老板也不允许）', () => {
    const row = makeApprovalRow({
      requestedBy: 'usr_mgr1' as UserId,
      checkpointRef: { authScope: 'USER_PERSONAL' },
    });
    const ownerCheck = evaluateCanDecideApproval(
      { userId: 'usr_owner' as UserId, role: 'tenant_owner', storeId: 'st_01' as StoreId },
      row,
      nowMs,
    );
    expect(ownerCheck.canDecide).toBe(false);
    expect(ownerCheck.authScope).toBe('USER_PERSONAL');
    expect(ownerCheck.reason).toContain('不支持他人代批');

    const selfCheck = evaluateCanDecideApproval(
      { userId: 'usr_mgr1' as UserId, role: 'store_manager', storeId: 'st_01' as StoreId },
      row,
      nowMs,
    );
    expect(selfCheck.canDecide).toBe(true);
  });

  it('toHitlApprovalViewDto 投影可读名称、动作标签与预计积分', () => {
    const row = makeApprovalRow();
    const dto = toHitlApprovalViewDto(
      { userId: 'usr_owner' as UserId, role: 'tenant_owner', storeId: 'st_01' as StoreId },
      row,
      {
        users: new Map([['usr_op_1', '张三']]),
        stores: new Map([['st_01', '静安旗舰店']]),
        agents: new Map([['orchestrator', 'AI 经营总管家']]),
      },
      nowMs,
    );
    expect(dto.requestedByName).toBe('张三');
    expect(dto.storeName).toBe('静安旗舰店');
    expect(dto.agentName).toBe('AI 经营总管家');
    expect(dto.actionLabel).toBe('对外发布内容');
    expect(dto.estimatedCreditPoints).toBe(120);
    expect(dto.canDecide).toBe(true);
  });
});
