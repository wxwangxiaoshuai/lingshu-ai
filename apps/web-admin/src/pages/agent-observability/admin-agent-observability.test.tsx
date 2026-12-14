import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { adminAgentObservabilityApi } from '../../api/agent-observability-api';
import { AdminAgentObservabilityPage } from './AdminAgentObservabilityPage';

vi.mock('../../session/admin-session', () => ({
  useAdminSession: () => ({ permissions: ['admin.agent.read'] }),
}));

describe('AdminAgentObservabilityPage', () => {
  it('renders zero-run KPIs as dash instead of 100%', async () => {
    vi.spyOn(adminAgentObservabilityApi, 'getObservability').mockResolvedValueOnce({
      summary: {
        totalRuns: 0,
        completedRuns: 0,
        userAbortedRuns: 0,
        adminKilledRuns: 0,
        ttftP50Ms: 0,
        ttftP95Ms: 0,
        durationP50Ms: 0,
        durationP95Ms: 0,
        totalToolCalls: 0,
        totalToolSuccesses: 0,
        totalConsumedCredits: 0,
        totalWastedCredits: 0,
        totalApprovals: 0,
        approvedCount: 0,
        approvedWithEditsCount: 0,
        rejectedCount: 0,
      },
      series: [],
      topAnomalies: { agents: [], tools: [] },
    });
    vi.spyOn(adminAgentObservabilityApi, 'listCircuitBreakers').mockResolvedValueOnce([]);

    render(
      <MemoryRouter initialEntries={['/agent-observability?tab=monitoring']}>
        <AdminAgentObservabilityPage />
      </MemoryRouter>,
    );

    expect(screen.queryByRole('button', { name: '开启熔断' })).toBeNull();
    expect(screen.getByText('Agent 观测与回放')).toBeDefined();
    await waitFor(() => {
      expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3);
    });
    expect(screen.queryByText('100.0%')).toBeNull();
  });
});
