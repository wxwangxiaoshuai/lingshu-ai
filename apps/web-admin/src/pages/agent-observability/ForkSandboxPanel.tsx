import type { ForkEvidenceMode } from '@lingshu/shared';
import {
  Button,
  Divider,
  InlineCallout,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  Textarea,
} from '@lingshu/ui';
import { Play } from 'lucide-react';
import type { AdminForkSandboxResultDto } from '../../api/agent-observability-api';

export interface ForkSandboxPanelProps {
  readonly evidenceMode: ForkEvidenceMode;
  readonly onEvidenceModeChange: (mode: ForkEvidenceMode) => void;
  readonly overrideUserText: string;
  readonly onOverrideUserTextChange: (text: string) => void;
  readonly running: boolean;
  readonly disabled: boolean;
  readonly result: AdminForkSandboxResultDto | null;
  readonly onRun: () => void;
}

/** 右侧「沙箱复现」面板：完整呈现输出对比、写操作拦截清单与知识库证据差异 */
export function ForkSandboxPanel({
  evidenceMode,
  onEvidenceModeChange,
  overrideUserText,
  onOverrideUserTextChange,
  running,
  disabled,
  result,
  onRun,
}: ForkSandboxPanelProps) {
  return (
    <div className="space-y-4 [overflow-wrap:anywhere]">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <SelectInput
          aria-label="选择证据复现模式"
          value={evidenceMode}
          onValueChange={(val) => onEvidenceModeChange(val as ForkEvidenceMode)}
          options={[
            { value: 'PINNED_EVIDENCE', label: '固定历史证据（零查库确定性复现）' },
            { value: 'LIVE_REQUERY', label: '实时只读重查（对比知识库变化）' },
          ]}
        />
        <Button variant="primary" size="sm" disabled={running || disabled} onClick={onRun}>
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          {running ? '沙箱推演中…' : '开始零副作用复现'}
        </Button>
      </div>

      <Textarea
        name="sandboxOverrideUserText"
        autoComplete="off"
        aria-label="可选改写用户输入"
        placeholder="可选：输入改写后的问题或提示词，从选定步骤分叉复现（零外部副作用、零扣商家积分）…"
        value={overrideUserText}
        onChange={(e) => onOverrideUserTextChange(e.target.value)}
        rows={3}
      />

      {result ? (
        <div className="space-y-4" aria-live="polite">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={
                result.status === 'COMPLETED'
                  ? 'green'
                  : result.status === 'FAILED'
                    ? 'red'
                    : 'orange'
              }
            >
              {result.status === 'COMPLETED'
                ? '复现完成'
                : result.status === 'FAILED'
                  ? '复现失败'
                  : '已中止'}
            </StatusBadge>
            <Text size="label" tone="muted" className="tabular-nums">
              拦截写操作 {result.dryRunIntercepts.length} 次 · 证据差异 {result.evidenceDiffs.length} 项 · 模拟积分{' '}
              {result.estimatedCredits} 点
            </Text>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Surface tone="plain" border="hairline" padding="sm">
              <div className="space-y-1">
                <div>
                  <Text size="label" tone="muted">
                    原始会话输出摘要
                  </Text>
                </div>
                <div className="whitespace-pre-wrap">
                  <Text size="body">{result.originalSummary || '无历史文本摘要'}</Text>
                </div>
              </div>
            </Surface>
            <Surface tone="plain" border="hairline" padding="sm">
              <div className="space-y-1">
                <div>
                  <Text size="label" tone="muted">
                    沙箱复现输出
                  </Text>
                </div>
                <div className="whitespace-pre-wrap">
                  <Text size="body">{result.forkOutput || '沙箱未输出文本'}</Text>
                </div>
              </div>
            </Surface>
          </div>

          {result.dryRunIntercepts.length > 0 ? (
            <>
              <Divider />
              <div className="space-y-2">
                <Text size="label" tone="muted">
                  已拦截的外部写操作（{result.dryRunIntercepts.length}）
                </Text>
                {result.dryRunIntercepts.map((it) => (
                  <Surface key={it.toolCallId} tone="plain" border="hairline" padding="sm">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Text size="body" weight="medium" mono>
                          {it.toolName}
                          {it.actionType ? ` · ${it.actionType}` : ''}
                        </Text>
                        <StatusBadge tone="orange">已拦截 · 零副作用</StatusBadge>
                      </div>
                      <div>
                        <Text size="label" tone="subtle">
                          {it.message}
                        </Text>
                      </div>
                      {it.args !== undefined ? (
                        <div>
                          <Text size="label" tone="muted" mono>
                            参数摘要：{JSON.stringify(it.args).slice(0, 160)}
                          </Text>
                        </div>
                      ) : null}
                    </div>
                  </Surface>
                ))}
              </div>
            </>
          ) : null}

          {result.evidenceDiffs.length > 0 ? (
            <>
              <Divider />
              <div className="space-y-2">
                <Text size="label" tone="muted">
                  知识库与查询证据差异（{result.evidenceDiffs.length}）
                </Text>
                {result.evidenceDiffs.map((diff, idx) => (
                  <Surface key={`${diff.toolName}-${idx}`} tone="plain" border="hairline" padding="sm">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Text size="body" weight="medium" mono>
                          {diff.toolName}
                        </Text>
                        <StatusBadge tone={diff.hasChanges ? 'orange' : 'green'}>
                          {diff.hasChanges ? '存在证据变化' : '与历史一致'}
                        </StatusBadge>
                      </div>
                      <div>
                        <Text size="label" tone="muted" className="tabular-nums">
                          新增 {diff.addedIds.length} 项 · 变更 {diff.changedIds.length} 项 · 移除{' '}
                          {diff.removedIds.length} 项
                        </Text>
                      </div>
                    </div>
                  </Surface>
                ))}
              </div>
            </>
          ) : null}

          {result.pinnedEvidenceNotices.length > 0 ? (
            <div className="space-y-2">
              {result.pinnedEvidenceNotices.map((notice, idx) => (
                <InlineCallout key={`${notice.toolName}-${idx}`} tone="info">
                  工具 {notice.toolName}：
                  {notice.matchMode === 'PINNED_MISS_EMPTY'
                    ? `固定证据未命中（共 ${notice.count} 次）`
                    : `已降级为同工具历史证据匹配（共 ${notice.count} 次）`}
                </InlineCallout>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
