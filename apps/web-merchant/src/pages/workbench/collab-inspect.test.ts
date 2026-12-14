import {
  SurfaceIdSchema,
  type A2UIV1Message,
  type AgentSessionDetailDto,
  type AgentThreadId,
  type AgentTurnId,
  type AsyncInboxItem,
  type SessionId,
  type SessionSnapshotPayload,
  type UserId,
} from '@lingshu/shared';
import { expect, it } from 'vitest';
import { findTaskSummary } from './CollabInspectModals';
import { applyAsyncInboxUpdatedEvent, applySnapshotReset } from './workbench-sse-reducer';

function frame(resultSummary: string): A2UIV1Message {
  return {
    version: '1.0',
    updateComponents: {
      surfaceId: SurfaceIdSchema.parse('sfc_tasks'),
      components: [{
        id: 'tasks',
        component: 'delegation_task_graph',
        props: { steps: [{
          delegationId: 'a', agentName: '经营分析官', goal: '分析客流', mode: 'SYNC_WAIT',
          status: 'COMPLETED', canRetry: false, canCancel: false, resultSummary,
        }] },
      }],
    },
  };
}

it('只展示所选协同任务最新的结果', () => {
  const frames = [frame('初稿'), frame('复核稿')];
  expect(findTaskSummary(frames, 'a')).toBe('复核稿');
  expect(findTaskSummary(frames, 'b')).toBeNull();
});

it('AC-02：等待中收到两项异步回报、重连 snapshot.reset 仍为两项、空闲汇总后清零且忽略子线程通知', () => {
  const primaryThreadId = 'athr_main' as AgentThreadId;
  const sessionId = 'sess_async_inbox' as SessionId;
  const baseSession: AgentSessionDetailDto = {
    id: sessionId,
    storeId: null,
    agentCode: 'orchestrator',
    title: '协同会话',
    titleSource: 'TRUNCATED',
    spawnSource: 'USER_CHAT',
    eventCount: 10,
    visibilityScope: 'PRIVATE',
    status: 'ACTIVE',
    createdBy: 'usr_owner' as UserId,
    lastRunId: null,
    lastActiveAt: '2026-12-14T00:00:00.000Z',
    archivedAt: null,
    createdAt: '2026-12-14T00:00:00.000Z',
    primaryThreadId,
    snapshotSeq: 10,
    oldestSeq: 1,
    hasEarlier: false,
    messages: [],
    activeTurn: {
      turnId: 'atrn_parent' as AgentTurnId,
      threadId: primaryThreadId,
      status: 'WAITING',
      waitKind: 'HITL_APPROVAL',
      deadlineAt: null,
      pendingSteersCount: 0,
      errorCode: null,
    },
    queuedTurns: [],
    asyncInboxItems: [],
    asyncInboxCount: 0,
  };

  const twoItems: AsyncInboxItem[] = [
    {
      delegationId: 'dlg_1',
      childThreadId: 'athr_c1' as AgentThreadId,
      childTurnId: 'atrn_c1' as AgentTurnId,
      agentCode: 'ops_analyst',
      agentName: '经营分析官',
      status: 'COMPLETED',
      summary: '客流日报已完成',
      evidenceCount: 1,
      completedAt: '2026-12-14T00:01:00.000Z',
    },
    {
      delegationId: 'dlg_2',
      childThreadId: 'athr_c2' as AgentThreadId,
      childTurnId: 'atrn_c2' as AgentTurnId,
      agentCode: 'content_creator',
      agentName: '内容创作官',
      status: 'COMPLETED',
      summary: '活动文案已完成',
      evidenceCount: 2,
      completedAt: '2026-12-14T00:02:00.000Z',
    },
  ];

  // 1. 主线程等待中收到两项异步结果
  const afterReceive = applyAsyncInboxUpdatedEvent(baseSession, {
    threadId: primaryThreadId,
    count: 2,
    items: twoItems,
  });
  expect(afterReceive.asyncInboxCount).toBe(2);
  expect(afterReceive.asyncInboxItems).toHaveLength(2);

  // 2. 子线程的 async_inbox.updated 不得覆盖主线程
  const afterChildNoise = applyAsyncInboxUpdatedEvent(afterReceive, {
    threadId: 'athr_c1' as AgentThreadId,
    count: 0,
    items: [],
  });
  expect(afterChildNoise.asyncInboxCount).toBe(2);
  expect(afterChildNoise.asyncInboxItems).toHaveLength(2);

  // 3. 断线重连触发 snapshot.reset，仍保留两项待汇总
  const resetSnap: SessionSnapshotPayload = {
    sessionId,
    primaryThreadId,
    snapshotSeq: 15,
    oldestSeq: 1,
    hasEarlier: false,
    messages: [],
    activeTurn: baseSession.activeTurn,
    queuedTurns: [],
    hasPendingApproval: true,
    asyncInboxCount: 2,
    asyncInboxItems: twoItems,
  };
  const afterReset = applySnapshotReset(
    { ...baseSession, asyncInboxItems: [], asyncInboxCount: 0 },
    resetSnap,
  );
  expect(afterReset.asyncInboxCount).toBe(2);
  expect(afterReset.asyncInboxItems?.map((i) => i.delegationId)).toEqual(['dlg_1', 'dlg_2']);

  // 4. 空闲汇总后收到清零事件
  const afterDrain = applyAsyncInboxUpdatedEvent(afterReset, {
    threadId: primaryThreadId,
    count: 0,
    items: [],
  });
  expect(afterDrain.asyncInboxCount).toBe(0);
  expect(afterDrain.asyncInboxItems).toEqual([]);
});
