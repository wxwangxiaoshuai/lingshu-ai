import { Button, Heading, StatusBadge, Surface, Text, toast } from '@lingshu/ui';
import { ArrowLeft, Copy, Download, ExternalLink, Square } from 'lucide-react';
import { Link } from 'react-router';
import { adminAgentObservabilityApi } from '../../api/agent-observability-api';
import { formatDurationMs } from './observability-helpers';

export interface SessionReplayHeaderBarProps {
  readonly sessionId: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly storeName: string | null;
  readonly agentDisplayName: string;
  readonly title: string;
  readonly runCount: number;
  readonly failedCount: number;
  readonly totalMs: number;
  readonly totalCredits: number;
  readonly wastedCredits: number;
  readonly primaryTraceId: string;
  readonly canManage: boolean;
  readonly hasActiveRun: boolean;
  readonly onBack: () => void;
  readonly onRequestKill: () => void;
}

/** 会话排障台顶部紧凑摘要与操作栏 */
export function SessionReplayHeaderBar({
  sessionId,
  tenantId,
  tenantName,
  storeName,
  agentDisplayName,
  title,
  runCount,
  failedCount,
  totalMs,
  totalCredits,
  wastedCredits,
  primaryTraceId,
  canManage,
  hasActiveRun,
  onBack,
  onRequestKill,
}: SessionReplayHeaderBarProps) {
  const handleCopyTrace = async () => {
    try {
      await navigator.clipboard.writeText(primaryTraceId);
      toast.success('已复制 Trace ID');
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  };

  return (
    <Surface tone="plain" border="hairline" padding="sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            返回列表
          </Button>
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <Heading level={3}>
                {tenantName}
                {storeName ? ` · ${storeName}` : ''} · {agentDisplayName}
              </Heading>
              {failedCount > 0 ? (
                <StatusBadge tone="red">异常 {failedCount} 轮</StatusBadge>
              ) : (
                <StatusBadge tone="green">正常</StatusBadge>
              )}
            </div>
            <div>
              <Text size="label" tone="muted" className="tabular-nums">
                {title} · 共 {runCount} 轮 · 耗时 {formatDurationMs(totalMs)} · 积分 {totalCredits}
                （损耗 {wastedCredits}）
              </Text>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {primaryTraceId ? (
            <>
              <Button variant="secondary" size="sm" onClick={() => void handleCopyTrace()}>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                复制 Trace
              </Button>
              <Button variant="secondary" size="sm" asChild>
                <Link to={`/llm-gateway?tab=invocations&traceId=${encodeURIComponent(primaryTraceId)}`}>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  模型日志对账
                </Link>
              </Button>
            </>
          ) : null}

          {canManage ? (
            <Button variant="secondary" size="sm" asChild>
              <a href={adminAgentObservabilityApi.getExportUrl(sessionId, tenantId)} download>
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                导出脱敏 JSONL
              </a>
            </Button>
          ) : null}

          {canManage && hasActiveRun ? (
            <Button variant="danger" size="sm" onClick={onRequestKill}>
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              强杀运行
            </Button>
          ) : null}
        </div>
      </div>
    </Surface>
  );
}
