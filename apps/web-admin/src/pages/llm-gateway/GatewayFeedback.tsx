import { Button, InlineCallout, Text } from '@lingshu/ui';
import type { AdminModelAssetDto, AdminModelProviderDto } from '../../api/model-gateway-api';
import { formatDateTime } from '../tenant-labels';

type ProbeFields = Pick<AdminModelProviderDto, 'status' | 'lastProbeAt' | 'lastProbeStatus' | 'lastProbeLatencyMs'>;

export function ProviderProbeFeedback({ provider, reason, onEdit }: {
  provider: ProbeFields;
  reason?: string;
  onEdit?: () => void;
}) {
  if (provider.status !== 'ACTIVE') return null;
  const time = provider.lastProbeAt ? formatDateTime(provider.lastProbeAt) : '';
  if (reason || provider.lastProbeStatus === 'FAILED') {
    return (
      <InlineCallout tone="warn">
        <div className="flex flex-wrap items-center gap-x-2">
          <span className="min-w-0 break-words">
            {reason || (time ? `${time} 连接失败，请重新探活查看原因` : '请重新探活查看原因')}
          </span>
          {onEdit && <Button variant="text" size="sm" onClick={onEdit}>检查配置</Button>}
        </div>
      </InlineCallout>
    );
  }
  if (!time) return null;
  return (
    <Text size="label" tone="muted" className="tabular-nums">
      最近探活 {time}{provider.lastProbeLatencyMs !== null && ` · ${provider.lastProbeLatencyMs} ms`}
    </Text>
  );
}

type PriceRow = Pick<AdminModelAssetDto, 'id' | 'displayName' | 'meterStatus' | 'modelType'>;

export function PricingFeedback<T extends PriceRow>({ saved, rows, onOpen, onDismiss }: {
  saved: T;
  rows: readonly T[];
  onOpen: (model: T) => void;
  onDismiss: () => void;
}) {
  // 只在刷新后的当前筛选范围内继续，避免将用户带到其他厂商。
  const pending = rows.filter((m) => m.id !== saved.id && m.meterStatus !== 'ACTIVE' && m.modelType !== 'realtime_voice');
  const next = pending[0];
  if (saved.meterStatus !== 'ACTIVE') return null;
  return (
    <InlineCallout tone="success">
      <div className="flex flex-wrap items-center gap-x-3">
        <Text weight="medium">{saved.displayName} 的计价已生效</Text>
        {next && (
          <Button variant="secondary" size="sm" onClick={() => onOpen(next)}>
            下一项（剩 {pending.length}）
          </Button>
        )}
        <Button variant="text" size="sm" onClick={() => onOpen(saved)}>查看配置</Button>
        <Button variant="text" size="sm" onClick={onDismiss}>收起</Button>
      </div>
    </InlineCallout>
  );
}
