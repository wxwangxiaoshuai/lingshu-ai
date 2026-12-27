import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminAgentObservabilityApi, type AdminObservabilityResponse } from '../../api/agent-observability-api';
import { AdminAgentObservabilityPage } from './AdminAgentObservabilityPage';
import {
  findStepInTaskGraphs,
  formatStepStatus,
  projectConversationItems,
  resolveAgentDisplay,
} from './observability-helpers';
import { extractA2uiApprovalSummary, extractStructuredKvRows } from './payload-formatter';

let mockPermissions: string[] = ['admin.agent.read'];

vi.mock('../../session/admin-session', () => ({
  useAdminSession: () => ({ permissions: mockPermissions }),
}));

function buildEmptyObs(): AdminObservabilityResponse {
  return {
    summary: {
      totalRuns: 0,
      completedRuns: 0,
      userAbortedRuns: 0,
      adminKilledRuns: 0,
      abortBeforeFirstToken: 0,
      abortDuringStreaming: 0,
      abortDuringTool: 0,
      clientDisconnectedRuns: 0,
      ttftP50Ms: 0,
      ttftP95Ms: 0,
      durationP50Ms: 0,
      durationP95Ms: 0,
      totalSteps: 0,
      avgStepsX100: 0,
      totalToolCalls: 0,
      totalToolSuccesses: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheHitTokens: 0,
      totalConsumedCredits: 0,
      totalWastedCredits: 0,
      totalApprovals: 0,
      approvedCount: 0,
      approvedWithEditsCount: 0,
      rejectedCount: 0,
      expiredCount: 0,
      avgEditDistanceBps: 0,
    },
    series: [],
    topAnomalies: { agents: [], tools: [] },
  };
}

describe('observability-helpers', () => {
  it('resolves unregistered agentCode gracefully without exposing raw code as title', () => {
    const meta = resolveAgentDisplay('test_unknown_xyz', 'test_unknown_xyz');
    expect(meta.unregistered).toBe(true);
    expect(meta.displayName).toBe('未登记数字员工');
    expect(meta.code).toBe('test_unknown_xyz');
  });

  it('projects real LingshuSessionEvent payloads accurately including spilled truncation', () => {
    const items = projectConversationItems([
      { type: 'turn/start', seq: 1, time: 1700000000000, turnId: 'turn_1', data: {} },
      { type: 'user/message', seq: 2, time: 1700000001000, turnId: 'turn_1', data: { text: '帮我查一下门店评分', fileIds: ['f1'] } },
      { type: 'assistant/message', seq: 3, time: 1700000002000, turnId: 'turn_1', data: { text: '', toolCalls: [{ id: 'tc_1' }] } },
      { type: 'tool/call', seq: 4, time: 1700000003000, turnId: 'turn_1', data: { toolName: 'geo_run_poi_audit', toolCallId: 'tc_1', args: { store: 'A' } } },
      { type: 'tool/result', seq: 5, time: 1700000004000, turnId: 'turn_1', data: { toolName: 'geo_run_poi_audit', toolCallId: 'tc_1', spilledTruncated: true } },
      { type: 'plugin:lingshu/hitl-resumed', seq: 6, time: 1700000005000, turnId: 'turn_1', data: { summaryText: '店长已微调并批准发布' } },
      { type: 'assistant/message', seq: 7, time: 1700000006000, turnId: 'turn_1', data: { text: '已完成门店评分体检。' } },
    ]);

    expect(items.map((i) => i.kind)).toEqual(['user', 'tool', 'notice', 'assistant']);
    expect(items[0]?.attachmentCount).toBe(1);
    expect(items[1]?.body).toContain('载荷过大已省略');
    expect(items[2]?.body).toContain('店长已微调并批准发布');

    // 验证 A2UI 审批协议壳自动提取人类可读标题，不把裸 JSON 糊脸
    const a2uiSummary = extractA2uiApprovalSummary({
      a2uiCard: {
        version: '1.0',
        updateComponents: {
          components: [{ props: { title: '创建门店邀请链接', summary: '邀请门店运营加入总店' } }],
        },
      },
    });
    expect(a2uiSummary).toBe('创建门店邀请链接：邀请门店运营加入总店');

    // 验证结构化键值提取（中文标签 + 自动翻译）
    const kvRows = extractStructuredKvRows('{"ok":true,"storeName":"总店","roleLabel":"门店运营"}');
    expect(kvRows.map((r) => `${r.label}:${r.value}`)).toEqual([
      '执行结果:成功',
      '所属门店:总店',
      '角色:门店运营',
    ]);
  });

  it('matches repeated tool calls in same turn precisely via toolCallId', () => {
    const matched = findStepInTaskGraphs(
      [
        {
          threadId: 'th_1' as never,
          parentThreadId: null,
          depth: 0,
          agentCode: 'orchestrator',
          agentName: 'AI 经营总管家',
          turnId: 'turn_1' as never,
          runIds: [],
          traceId: 'tr_1' as never,
          status: 'COMPLETED',
          totalDurationMs: 1200,
          consumedCredits: 10,
          children: [],
          steps: [
            {
              entryId: 'e_1' as never,
              stepSeq: 1,
              entryKind: 'TOOL_CALL',
              toolName: 'kb_search',
              toolCallId: 'tc_1',
              status: 'COMPLETED',
              errorCode: null,
              evidenceCount: 1,
              pinnedEvidences: [],
              durationMs: 200,
            },
            {
              entryId: 'e_2' as never,
              stepSeq: 2,
              entryKind: 'TOOL_CALL',
              toolName: 'kb_search',
              toolCallId: 'tc_2',
              status: 'FAILED',
              errorCode: 'KB_TIMEOUT',
              evidenceCount: 0,
              pinnedEvidences: [],
              durationMs: 800,
            },
          ],
        },
      ],
      { toolCallId: 'tc_2', turnId: 'turn_1', toolName: 'kb_search' },
    );

    expect(matched?.step.entryId).toBe('e_2');
    expect(matched?.step.errorCode).toBe('KB_TIMEOUT');
  });
});

describe('AdminAgentObservabilityPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockPermissions = ['admin.agent.read'];
  });

  it('renders zero-run KPIs as dash and shows active circuit breaker alert banner', async () => {
    vi.spyOn(adminAgentObservabilityApi, 'getObservability').mockResolvedValueOnce(buildEmptyObs());
    vi.spyOn(adminAgentObservabilityApi, 'listCircuitBreakers').mockResolvedValueOnce([
      {
        targetType: 'AGENT_PRESET',
        targetId: 'orchestrator',
        targetName: 'AI 经营总管家',
        enabled: true,
        reason: '模型上游抖动止血',
        updatedAt: '2026-12-27T08:00:00.000Z',
      },
    ]);

    render(
      <MemoryRouter initialEntries={['/agent-observability?tab=monitoring']}>
        <AdminAgentObservabilityPage />
      </MemoryRouter>,
    );

    expect(screen.getByText('Agent 观测与回放')).toBeDefined();
    await waitFor(() => {
      expect(screen.getByText(/当前有 1 项熔断保护生效中/)).toBeDefined();
      expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3);
    });
    expect(screen.queryByText('100.0%')).toBeNull();
  });

  it('drills down from anomaly tool ranking into session list with toolName filter', async () => {
    const obs = buildEmptyObs();
    vi.spyOn(adminAgentObservabilityApi, 'getObservability').mockResolvedValueOnce({
      ...obs,
      summary: { ...obs.summary, totalRuns: 10, completedRuns: 8, totalToolCalls: 4, totalToolSuccesses: 2 },
      topAnomalies: {
        agents: [],
        tools: [{ toolName: 'geo_run_poi_audit', totalCalls: 2, failedCalls: 2, failureRateBps: 10000 }],
      },
    });
    vi.spyOn(adminAgentObservabilityApi, 'listCircuitBreakers').mockResolvedValueOnce([]);
    const listSpy = vi.spyOn(adminAgentObservabilityApi, 'listSessions').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });

    render(
      <MemoryRouter initialEntries={['/agent-observability?tab=monitoring']}>
        <AdminAgentObservabilityPage />
      </MemoryRouter>,
    );

    const drillBtn = await screen.findByRole('button', { name: '异常会话' });
    fireEvent.click(drillBtn);

    await waitFor(() => {
      expect(screen.getByText('已按工具筛选：geo_run_poi_audit')).toBeDefined();
      expect(listSpy).toHaveBeenCalledWith(
        expect.objectContaining({ toolName: 'geo_run_poi_audit', hasError: true }),
      );
    });
  });

  it('restores session replay directly from URL with conversation view as default and links step inspector', async () => {
    mockPermissions = ['admin.agent.read', 'admin.agent.manage'];
    vi.spyOn(adminAgentObservabilityApi, 'listCircuitBreakers').mockResolvedValueOnce([]);
    vi.spyOn(adminAgentObservabilityApi, 'getSessionReplay').mockResolvedValueOnce({
      session: {
        id: 'sess_01',
        tenantId: 'tn_01',
        storeId: null,
        agentCode: 'orchestrator',
        presetVersion: 2,
        title: '门店口碑诊断',
        status: 'ACTIVE',
        lastEventSeq: 4,
        eventCount: 4,
        coldArchived: false,
        createdAt: '2026-12-27T07:00:00.000Z',
      },
      sessionMeta: { tenantName: '星火茶饮', storeName: '静安店', agentName: 'AI 经营总管家' },
      runs: [
        {
          id: 'run_01',
          agentCode: 'orchestrator',
          presetVersion: 2,
          resumedFromApprovalId: null,
          status: 'FAILED',
          turnEndReason: 'FAILED',
          stepCount: 2,
          ttftMs: 420,
          totalDurationMs: 1850,
          consumedCredits: 12,
          wastedCredits: 5,
          errorCode: 'TOOL_TIMEOUT',
          traceId: 'tr_abc',
          createdAt: '2026-12-27T07:00:00.000Z',
        },
      ],
      approvals: [
        {
          id: 'ap_01',
          runId: 'run_01',
          turnId: 'turn_01',
          actionType: 'PUBLISH',
          toolName: 'geo_run_poi_audit',
          level: 'L2',
          status: 'APPROVED_WITH_EDITS',
          requestedBy: 'usr_hidden',
          decidedBy: 'usr_boss',
          decidedByRole: 'tenant_owner',
          editDiff: null,
          editDistanceBps: 1500,
          createdAt: '2026-12-27T07:00:01.000Z',
          decidedAt: '2026-12-27T07:00:05.000Z',
        },
      ],
      events: [
        { type: 'user/message', seq: 1, time: 1700000001000, turnId: 'turn_01', data: { text: '请帮我分析静安店口碑' } },
        { type: 'tool/call', seq: 2, time: 1700000002000, turnId: 'turn_01', data: { toolName: 'geo_run_poi_audit', toolCallId: 'tc_audit_1', args: { city: '上海' } } },
        { type: 'assistant/message', seq: 3, time: 1700000003000, turnId: 'turn_01', data: { text: '诊断已触发超时，请稍后重试。' } },
      ],
      taskGraphsByTurn: [
        {
          threadId: 'th_01' as never,
          parentThreadId: null,
          depth: 0,
          agentCode: 'orchestrator',
          agentName: 'AI 经营总管家',
          turnId: 'turn_01' as never,
          runIds: ['run_01' as never],
          traceId: 'tr_abc' as never,
          status: 'FAILED',
          totalDurationMs: 1850,
          consumedCredits: 12,
          children: [],
          steps: [
            {
              entryId: 'ent_01' as never,
              stepSeq: 1,
              entryKind: 'TOOL_CALL',
              toolName: 'geo_run_poi_audit',
              toolCallId: 'tc_audit_1',
              status: 'FAILED',
              errorCode: 'TOOL_TIMEOUT',
              evidenceCount: 0,
              pinnedEvidences: [],
              durationMs: 1200,
              inputSummary: '{"city":"上海"}',
              resultSummary: '{"error":"upstream timeout"}',
            },
          ],
        },
      ],
      handoffs: [],
      traceIds: ['tr_abc'],
    });

    render(
      <MemoryRouter initialEntries={['/agent-observability?tab=replay&sessionId=sess_01&tenantId=tn_01']}>
        <AdminAgentObservabilityPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('对话流还原')).toBeDefined();
    expect(screen.getByText('请帮我分析静安店口碑')).toBeDefined();
    expect(screen.getByText('诊断已触发超时，请稍后重试。')).toBeDefined();
    expect(screen.getByText(/步骤执行异常（错误码：TOOL_TIMEOUT）/)).toBeDefined();
    expect(screen.getByText(/审批角色：企业主理人/)).toBeDefined();
    expect(screen.queryByText('usr_boss')).toBeNull();
  });

  it('maps non-terminal step statuses to Chinese labels without leaking raw enums', () => {
    expect(formatStepStatus('WAITING')).toEqual({ label: '进行中', tone: 'blue' });
    expect(formatStepStatus('CANCELLED')).toEqual({ label: '已取消', tone: 'gray' });
    expect(formatStepStatus('NEEDS_RECONCILE')).toEqual({ label: '待核实', tone: 'red' });
  });

  it('enforces read-only guard on CircuitBreakerTab when lacking admin.agent.manage', async () => {
    mockPermissions = ['admin.agent.read'];
    vi.spyOn(adminAgentObservabilityApi, 'listCircuitBreakers').mockResolvedValueOnce([
      {
        targetType: 'TENANT',
        targetId: 'tn_demo',
        targetName: '星火茶饮',
        enabled: true,
        reason: '异常循环止血',
        updatedAt: '2026-12-27T08:00:00.000Z',
      },
    ]);

    render(
      <MemoryRouter initialEntries={['/agent-observability?tab=breakers']}>
        <AdminAgentObservabilityPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/当前账号仅具只读权限/)).toBeDefined();
    expect(screen.queryByRole('button', { name: '开启熔断' })).toBeNull();
    expect(screen.queryByRole('button', { name: /解除.*熔断/ })).toBeNull();
  });
});
