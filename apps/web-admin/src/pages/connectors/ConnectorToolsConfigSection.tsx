import {
  buildConnectorToolMeterKey,
  type ConnectorToolSnapshot,
  type HitlLevel,
  type PricingMeterEntity,
} from '@lingshu/shared';
import { microsToYuanString } from '@lingshu/shared/money';
import { Button, SelectInput, StatusBadge, Surface, Text, TextInput } from '@lingshu/ui';

interface ConnectorToolsConfigSectionProps {
  readonly connectorSlug: string;
  readonly isSystemInternal: boolean;
  readonly isSavedConnector: boolean;
  readonly canManagePricing: boolean;
  readonly tools: readonly ConnectorToolSnapshot[];
  readonly metersByKey: ReadonlyMap<string, PricingMeterEntity>;
  readonly editableHttpTools: boolean;
  readonly onUpdateTool: (
    rawToolName: string,
    patch: { readonly displayName?: string; readonly hitlLevel?: HitlLevel },
  ) => void;
  readonly onRemoveTool?: (rawToolName: string) => void;
  readonly onConfigurePricing: (
    tool: ConnectorToolSnapshot,
    canonicalMeterKey: string,
    existingMeter: PricingMeterEntity | null,
  ) => void;
}

/** 渲染单个连接器工具当前生效计价摘要（1:1 唯一映射，严禁跨规则自由下拉选择） */
function ToolPricingSummary({ meter }: { readonly meter: PricingMeterEntity | null }) {
  if (!meter) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone="gray">免费调用</StatusBadge>
        <Text size="label" tone="muted">
          不扣积分
        </Text>
      </div>
    );
  }
  if (meter.status !== 'ACTIVE') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone="orange">未启用</StatusBadge>
        <Text size="label" tone="muted">
          当前免费调用
        </Text>
      </div>
    );
  }
  const unitName = meter.costConfig.mode === 'FLAT_UNIT' ? meter.costConfig.unitName : '次';
  const basis = meter.costConfig.mode === 'FLAT_UNIT' ? (meter.costConfig.priceBasisUnits ?? 1) : 1;
  const costText =
    meter.costConfig.mode === 'FLAT_UNIT'
      ? `采购 ¥${microsToYuanString(meter.costConfig.unitCostMicros)}/${basis > 1 ? basis : ''}${unitName}`
      : null;

  if (meter.chargeConfig.strategy === 'PLATFORM_ABSORBED') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone="blue">平台承担</StatusBadge>
        <Text size="label" tone="muted" mono>
          0 点/{unitName}
          {costText ? ` · ${costText}` : ''}
        </Text>
      </div>
    );
  }
  if (meter.chargeConfig.strategy === 'COST_MARKUP') {
    const mult = (meter.chargeConfig.markupBps / 10000).toFixed(2);
    return (
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone="green">已配价</StatusBadge>
        <Text size="label" mono>
          成本 × {mult} 倍
        </Text>
        {costText ? (
          <Text size="label" tone="muted" mono>
            {costText}
          </Text>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <StatusBadge tone="green">已配价</StatusBadge>
      <Text size="label" mono>
        {meter.chargeConfig.pointsPerUnit ?? 0} 点 / {unitName}
      </Text>
      {costText ? (
        <Text size="label" tone="muted" mono>
          {costText}
        </Text>
      ) : null}
    </div>
  );
}

/** 单工具确认级别、1:1 唯一计价状态与原位配价入口配置区 */
export function ConnectorToolsConfigSection({
  connectorSlug,
  isSystemInternal,
  isSavedConnector,
  canManagePricing,
  tools,
  metersByKey,
  editableHttpTools,
  onUpdateTool,
  onRemoveTool,
  onConfigurePricing,
}: ConnectorToolsConfigSectionProps) {
  if (tools.length === 0) return null;

  return (
    <div className="space-y-3">
      <div className="space-y-0.5">
        <Text as="h3" size="label" weight="semibold">
          {editableHttpTools
            ? `已导入 HTTP 接口（${tools.length}）· 计价与治理`
            : isSystemInternal
              ? `底座工具与计价配置（${tools.length}）`
              : `单工具确认级别与计价配置（${tools.length}）`}
        </Text>
        <Text as="p" size="label" tone="muted">
          每个工具与计价规则一一对应，可直接原位配置采购价与扣分策略，不可关联其他计价规则。
        </Text>
      </div>

      {tools.map((tool) => {
        const canonicalMeterKey =
          tool.meterKey || buildConnectorToolMeterKey(connectorSlug || 'connector', tool.rawToolName);
        const matchedMeter = metersByKey.get(canonicalMeterKey) ?? null;
        const isActivePriced = matchedMeter?.status === 'ACTIVE';

        return (
          <Surface
            key={tool.rawToolName}
            tone="plain"
            border="hairline"
            radius="md"
            className="space-y-2.5 p-3"
          >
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

            <div className="flex flex-wrap items-center justify-between gap-2.5">
              {!isSystemInternal ? (
                <div className="w-full sm:w-48">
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
                </div>
              ) : null}

              <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
                <ToolPricingSummary meter={matchedMeter} />
                {!isSavedConnector ? (
                  <Text size="label" tone="muted">
                    保存连接器后可配价
                  </Text>
                ) : canManagePricing ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    aria-label={`${tool.displayName || tool.rawToolName}${isActivePriced ? '改价' : '去配价'}`}
                    onClick={() => onConfigurePricing(tool, canonicalMeterKey, matchedMeter)}
                  >
                    {isActivePriced ? '改价' : '去配价'}
                  </Button>
                ) : (
                  <Text size="label" tone="muted">
                    仅计费管理员可调价
                  </Text>
                )}
              </div>
            </div>
          </Surface>
        );
      })}
    </div>
  );
}
