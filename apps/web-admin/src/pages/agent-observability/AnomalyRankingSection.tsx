import { Button, Card, DataTable, EmptyState, Heading, StatusBadge, Text, type DataTableColumn } from '@lingshu/ui';
import type { AdminObservabilityResponse } from '../../api/agent-observability-api';
import { resolveAgentDisplay } from './observability-helpers';

type AgentRankRow = AdminObservabilityResponse['topAnomalies']['agents'][number];
type ToolRankRow = AdminObservabilityResponse['topAnomalies']['tools'][number];

export interface AnomalyRankingSectionProps {
  readonly agents: readonly AgentRankRow[];
  readonly tools: readonly ToolRankRow[];
  readonly onDrillDown: (filter: {
    readonly agentCode?: string;
    readonly toolName?: string;
    readonly hasError?: boolean;
  }) => void;
}

/** 运行大盘异常双榜：块级主副行排版防粘连，支持数字员工与工具双向下钻 */
export function AnomalyRankingSection({ agents, tools, onDrillDown }: AnomalyRankingSectionProps) {
  const agentColumns: DataTableColumn<AgentRankRow>[] = [
    {
      key: 'agentName',
      header: '数字员工',
      cell: (r) => {
        const meta = resolveAgentDisplay(r.agentCode, r.agentName);
        return (
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5">
              <Text size="body" weight="medium">
                {meta.displayName}
              </Text>
              {meta.unregistered ? <StatusBadge tone="gray">未登记</StatusBadge> : null}
            </div>
            <div>
              <Text size="label" tone="muted" mono>
                {meta.code}
              </Text>
            </div>
          </div>
        );
      },
    },
    {
      key: 'failedOrAbortedRuns',
      header: '异常 / 总轮次',
      cell: (r) => (
        <div className="space-y-0.5">
          <div>
            <Text size="body" className="tabular-nums">
              {r.failedOrAbortedRuns} / {r.totalRuns}
            </Text>
          </div>
          <div>
            <Text size="label" tone="muted" className="tabular-nums">
              损耗 {r.wastedCredits} 积分
            </Text>
          </div>
        </div>
      ),
    },
    {
      key: 'errorRateBps',
      header: '异常率',
      cell: (r) => (
        <StatusBadge tone={r.errorRateBps >= 2000 ? 'red' : 'orange'}>
          {(r.errorRateBps / 100).toFixed(1)}%
        </StatusBadge>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onDrillDown({ agentCode: r.agentCode, hasError: true })}
        >
          异常会话
        </Button>
      ),
    },
  ];

  const toolColumns: DataTableColumn<ToolRankRow>[] = [
    {
      key: 'toolName',
      header: '工具名称',
      cell: (r) => (
        <Text size="body" mono>
          {r.toolName}
        </Text>
      ),
    },
    {
      key: 'failedCalls',
      header: '失败 / 总调用',
      cell: (r) => (
        <Text size="body" className="tabular-nums">
          {r.failedCalls} / {r.totalCalls}
        </Text>
      ),
    },
    {
      key: 'failureRateBps',
      header: '失败率',
      cell: (r) => (
        <StatusBadge tone={r.failureRateBps >= 2000 ? 'red' : 'orange'}>
          {(r.failureRateBps / 100).toFixed(1)}%
        </StatusBadge>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onDrillDown({ toolName: r.toolName, hasError: true })}
        >
          异常会话
        </Button>
      ),
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <Card>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <Heading level={4}>异常数字员工排行</Heading>
            <Text size="label" tone="muted">
              按异常轮次降序
            </Text>
          </div>
          {agents.length > 0 ? (
            <DataTable
              label="异常数字员工排行"
              columns={agentColumns}
              rows={[...agents]}
              getRowKey={(r) => r.agentCode}
            />
          ) : (
            <EmptyState title="暂无异常数字员工" description="所选时间窗内数字员工运行稳定。" />
          )}
        </div>
      </Card>

      <Card>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <Heading level={4}>异常工具调用排行</Heading>
            <Text size="label" tone="muted">
              点击下钻异常会话
            </Text>
          </div>
          {tools.length > 0 ? (
            <DataTable
              label="异常工具调用排行"
              columns={toolColumns}
              rows={[...tools]}
              getRowKey={(r) => r.toolName}
            />
          ) : (
            <EmptyState title="暂无异常工具调用" description="所选时间窗内工具执行未发生失败或核实异常。" />
          )}
        </div>
      </Card>
    </div>
  );
}
