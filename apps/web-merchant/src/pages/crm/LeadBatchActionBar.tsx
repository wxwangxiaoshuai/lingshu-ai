import { useState } from 'react';
import { LEAD_STATUS_LABELS, LEAD_STATUSES, type LeadStatus, type UserId } from '@lingshu/shared';
import { Button, SelectInput, Surface, Text } from '@lingshu/ui';
import { RefreshCw } from 'lucide-react';

export interface LeadBatchActionBarProps {
  readonly selectedCount: number;
  readonly canFollow: boolean;
  readonly canHandoff: boolean;
  readonly busy: boolean;
  readonly assigneeOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onBatchAssign: (assigneeUserId: UserId | null) => Promise<void>;
  readonly onBatchStatus: (targetStatus: LeadStatus) => Promise<void>;
  readonly onBatchHandoff: () => Promise<void>;
  readonly onClearSelection: () => void;
}

export function LeadBatchActionBar({
  selectedCount,
  canFollow,
  canHandoff,
  busy,
  assigneeOptions,
  onBatchAssign,
  onBatchStatus,
  onBatchHandoff,
  onClearSelection,
}: LeadBatchActionBarProps) {
  const [assigneeChoice, setAssigneeChoice] = useState<string>('');
  const [statusChoice, setStatusChoice] = useState<string>('');

  if (selectedCount <= 0) return null;

  return (
    <Surface tone="subtle" border="hairline" radius="md" padding="sm">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <Text size="body" weight="medium">
          已选 <Text as="span" mono weight="semibold">{selectedCount}</Text> 条线索
        </Text>
        <div className="flex flex-wrap items-center gap-2">
          {canFollow && assigneeOptions.length > 0 ? (
            <div className="flex items-center gap-1.5">
              <div className="w-36">
                <SelectInput
                  aria-label="批量指派跟进人"
                  value={assigneeChoice}
                  onValueChange={setAssigneeChoice}
                  placeholder="指派给…"
                  options={[
                    { value: '__UNASSIGN__', label: '取消指派' },
                    ...assigneeOptions,
                  ]}
                />
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={!assigneeChoice || busy}
                onClick={() => {
                  const target = assigneeChoice === '__UNASSIGN__' ? null : (assigneeChoice as UserId);
                  void onBatchAssign(target).then(() => setAssigneeChoice(''));
                }}
              >
                应用指派
              </Button>
            </div>
          ) : null}

          {canFollow ? (
            <div className="flex items-center gap-1.5">
              <div className="w-32">
                <SelectInput
                  aria-label="批量变更状态"
                  value={statusChoice}
                  onValueChange={setStatusChoice}
                  placeholder="变更状态…"
                  options={LEAD_STATUSES.map((s) => ({ value: s, label: LEAD_STATUS_LABELS[s] }))}
                />
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={!statusChoice || busy}
                onClick={() => {
                  void onBatchStatus(statusChoice as LeadStatus).then(() => setStatusChoice(''));
                }}
              >
                应用状态
              </Button>
            </div>
          ) : null}

          {canHandoff ? (
            <Button size="sm" variant="primary" loading={busy} onClick={() => void onBatchHandoff()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              批量派发数字员工
            </Button>
          ) : null}

          <Button size="sm" variant="text" disabled={busy} onClick={onClearSelection}>
            取消选择
          </Button>
        </div>
      </div>
    </Surface>
  );
}
