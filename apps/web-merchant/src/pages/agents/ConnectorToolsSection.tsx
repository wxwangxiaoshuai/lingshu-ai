import { CONNECTOR_HITL_LABELS, type ConnectorDto } from '@lingshu/shared';
import { SelectInput, Surface, Switch, Text } from '@lingshu/ui';
import type { ReactNode } from 'react';

interface ConnectorToolsSectionProps {
  readonly detail: ConnectorDto;
  readonly canEditGovernance: boolean;
  readonly canSyncTools?: boolean;
  readonly actions?: ReactNode;
  readonly onToolOverride: (
    rawToolName: string,
    patch: { readonly enabled?: boolean; readonly hitlLevel?: 'L1_AUTO' | 'L2_INLINE_CONFIRM' },
  ) => void;
}

/** 连接器详情抽屉内的可用工具策略列表子区块 */
export function ConnectorToolsSection({
  detail,
  canEditGovernance,
  canSyncTools = false,
  actions,
  onToolOverride,
}: ConnectorToolsSectionProps) {
  const awaiting = detail.authScope !== 'NONE' && detail.credentialStatus !== 'CONFIGURED';
  const title = awaiting && detail.toolsSnapshot.length === 0
    ? '授权后可用'
    : `可用工具 · ${detail.toolsSnapshot.length}`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text as="h3" size="label" weight="semibold">
          {title}
        </Text>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {detail.toolsSnapshot.length === 0 ? (
        <Text as="p" size="label" tone="muted">
          {canSyncTools
            ? '尚未同步到可用工具，点击上方「同步工具」拉取最新能力清单。'
            : '该连接器暂未同步到可用工具清单。'}
        </Text>
      ) : (
        <Surface tone="plain" radius="md" border="hairline" divided>
          {detail.toolsSnapshot.map((tool) => {
            const override = detail.toolOverrides[tool.rawToolName];
            const enabled = override?.enabled ?? true;
            const effectiveHitl = override?.hitlLevel ?? tool.hitlLevel;
            const isL3 = tool.hitlLevel === 'L3_STRONG_APPROVAL';
            return (
              <div key={tool.rawToolName} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <Text as="p" size="body" weight="medium" className="truncate">
                    {tool.displayName || tool.rawToolName}
                  </Text>
                  <Text as="p" size="label" tone="muted" className="truncate">
                    {tool.isWriteExternal ? '写操作' : '只读查询'} · {CONNECTOR_HITL_LABELS[effectiveHitl]}
                  </Text>
                </div>
                <div className="flex items-center gap-2">
                  {!isL3 && canEditGovernance ? (
                    <div className="w-36">
                      <SelectInput
                        aria-label={`${tool.displayName}确认级别`}
                        value={effectiveHitl}
                        onValueChange={(val) =>
                          onToolOverride(tool.rawToolName, {
                            hitlLevel: val as 'L1_AUTO' | 'L2_INLINE_CONFIRM',
                          })
                        }
                        options={[
                          { value: 'L1_AUTO', label: '自动执行' },
                          { value: 'L2_INLINE_CONFIRM', label: '执行前需确认' },
                        ]}
                      />
                    </div>
                  ) : null}
                  <Switch
                    checked={enabled}
                    disabled={!canEditGovernance}
                    aria-label={`启用${tool.displayName}`}
                    onCheckedChange={(checked) => onToolOverride(tool.rawToolName, { enabled: checked })}
                  />
                </div>
              </div>
            );
          })}
        </Surface>
      )}
    </div>
  );
}
