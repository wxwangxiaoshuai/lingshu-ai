import { CONNECTOR_HITL_LABELS, type ConnectorDto } from '@lingshu/shared';
import { SelectInput, Surface, Switch, Text } from '@lingshu/ui';

interface ConnectorToolsSectionProps {
  readonly detail: ConnectorDto;
  readonly canEditGovernance: boolean;
  readonly onToolOverride: (
    rawToolName: string,
    patch: { readonly enabled?: boolean; readonly hitlLevel?: 'L1_AUTO' | 'L2_INLINE_CONFIRM' },
  ) => void;
}

/** 连接器详情抽屉内的可用工具策略列表子区块 */
export function ConnectorToolsSection({
  detail,
  canEditGovernance,
  onToolOverride,
}: ConnectorToolsSectionProps) {
  return (
    <div className="space-y-3">
      <Text as="h3" size="label" weight="semibold">
        可用工具（<Text as="span" mono>{detail.toolsSnapshot.length}</Text>）
      </Text>
      {detail.toolsSnapshot.length === 0 ? (
        <Text as="p" size="label" tone="muted">
          尚未同步到可用工具，点击上方「同步工具」拉取最新能力清单。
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
