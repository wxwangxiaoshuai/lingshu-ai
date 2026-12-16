import type { ConnectorToolSnapshot, HitlLevel, PricingMeterEntity } from '@lingshu/shared';
import { Button, InlineCallout, SelectInput, StatusBadge, Surface, Text, TextInput } from '@lingshu/ui';

interface ConnectorToolsConfigSectionProps {
  readonly tools: readonly ConnectorToolSnapshot[];
  readonly meters: readonly PricingMeterEntity[];
  readonly meterReadForbidden: boolean;
  readonly editableHttpTools: boolean;
  readonly onUpdateTool: (
    rawToolName: string,
    patch: { readonly displayName?: string; readonly hitlLevel?: HitlLevel; readonly meterKey?: string | null },
  ) => void;
  readonly onRemoveTool?: (rawToolName: string) => void;
}

/** 单工具确认级别、计费项绑定及 HTTP 桥接接口清单配置区 */
export function ConnectorToolsConfigSection({
  tools,
  meters,
  meterReadForbidden,
  editableHttpTools,
  onUpdateTool,
  onRemoveTool,
}: ConnectorToolsConfigSectionProps) {
  if (tools.length === 0) return null;

  return (
    <div className="space-y-3">
      <Text as="h3" size="label" weight="semibold">
        {editableHttpTools
          ? `已导入 HTTP 接口（${tools.length}）· 确认级别与计费项`
          : '单工具默认确认级别与计费项绑定'}
      </Text>
      {meterReadForbidden ? (
        <InlineCallout tone="warn">
          当前账号无计费目录读取权限，如需绑定工具收费项请手动输入已知计费项标识（meterKey）。
        </InlineCallout>
      ) : null}
      {tools.map((tool) => (
        <Surface key={tool.rawToolName} tone="plain" border="hairline" radius="md" className="space-y-2 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              {editableHttpTools ? (
                <TextInput
                  aria-label={`${tool.rawToolName}展示名称`}
                  autoComplete="off"
                  value={tool.displayName}
                  onChange={(e) => onUpdateTool(tool.rawToolName, { displayName: e.target.value })}
                  placeholder="工具中文展示名"
                />
              ) : (
                <Text as="p" size="label" weight="medium">
                  {tool.displayName || tool.rawToolName}
                </Text>
              )}
              {tool.httpSpec ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge tone="gray">{tool.httpSpec.method}</StatusBadge>
                  <Text as="span" size="label" tone="muted" mono className="break-all">
                    {tool.httpSpec.urlTemplate}
                  </Text>
                </div>
              ) : null}
            </div>
            {editableHttpTools && onRemoveTool ? (
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => onRemoveTool(tool.rawToolName)}
              >
                <Text as="span" size="label" tone="danger">
                  移除
                </Text>
              </Button>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <SelectInput
              aria-label={`${tool.rawToolName}默认确认级别`}
              value={tool.hitlLevel}
              onValueChange={(v) => onUpdateTool(tool.rawToolName, { hitlLevel: v as HitlLevel })}
              options={[
                { value: 'L1_AUTO', label: '自动执行' },
                { value: 'L2_INLINE_CONFIRM', label: '执行前需确认' },
                { value: 'L3_STRONG_APPROVAL', label: '强审批（不可降级）' },
              ]}
            />
            {meterReadForbidden ? (
              <TextInput
                aria-label={`${tool.rawToolName}计费项标识`}
                value={tool.meterKey ?? ''}
                onChange={(e) =>
                  onUpdateTool(tool.rawToolName, {
                    meterKey: e.target.value.trim() || null,
                  })
                }
                placeholder="留空表示免费调用"
              />
            ) : (
              <SelectInput
                aria-label={`${tool.rawToolName}计费项`}
                value={tool.meterKey ?? '__FREE__'}
                onValueChange={(v) =>
                  onUpdateTool(tool.rawToolName, {
                    meterKey: v === '__FREE__' ? null : v,
                  })
                }
                options={[
                  { value: '__FREE__', label: '免费调用（不扣点）' },
                  ...meters.map((m) => ({
                    value: m.meterKey,
                    label: `${m.displayName}（${m.meterKey}）`,
                  })),
                ]}
              />
            )}
          </div>
        </Surface>
      ))}
    </div>
  );
}
