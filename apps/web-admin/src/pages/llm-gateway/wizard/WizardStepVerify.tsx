import { MODEL_TYPE_LABELS, type ModelConfigJson, type ModelTarget, type ModelType } from '@lingshu/shared/model-runtime';
import { Button, InlineCallout, StatusBadge, Surface, Tag, Text } from '@lingshu/ui';
import type { AdminModelAssetDto, AdminModelProviderDto } from '../../../api/model-gateway-api';

export interface WizardStepVerifyProps {
  readonly provider: AdminModelProviderDto;
  readonly mountedModels: readonly AdminModelAssetDto[];
  readonly pricedKeys: ReadonlySet<string>;
  readonly onOpenPlayground: (
    target: ModelTarget,
    label: string,
    modelType?: ModelType,
    configJson?: ModelConfigJson,
  ) => void;
}

/** 向导步骤 4：接入结果摘要清单与原位试跑验证 */
export function WizardStepVerify({
  provider,
  mountedModels,
  pricedKeys,
  onOpenPlayground,
}: WizardStepVerifyProps) {
  return (
    <div className="space-y-4">
      <InlineCallout tone="success">
        渠道「{provider.displayName}」已接入完成，当前共就绪 {mountedModels.length} 个模型。可直接点击下方「试跑验证」检查效果与延迟，或前往路由策略将其编排至业务链路。
      </InlineCallout>

      {mountedModels.length === 0 ? (
        <Surface tone="subtle" border="hairline" radius="md" padding="md">
          <Text size="body" tone="muted">
            尚未挂载具体模型，您可在「渠道与模型」中随时打开该渠道继续同步或登记模型。
          </Text>
        </Surface>
      ) : (
        <div className="space-y-2">
          {mountedModels.map((model) => {
            const isPriced = pricedKeys.has(model.modelKey) || model.meterStatus === 'ACTIVE';
            return (
              <Surface key={model.modelKey} tone="subtle" border="hairline" radius="md" padding="sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Text size="body" weight="semibold">
                        {model.displayName}
                      </Text>
                      <Tag tone="wathet">{MODEL_TYPE_LABELS[model.modelType]}</Tag>
                      <StatusBadge tone={isPriced ? 'green' : 'orange'}>
                        {isPriced ? '已配价生效' : '待配价'}
                      </StatusBadge>
                    </div>
                    <Text as="div" size="label" tone="muted" mono>
                      {model.modelKey}
                    </Text>
                  </div>

                  {model.modelType === 'realtime_voice' ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled
                      title="实时语音由独立语音网关承接运行时，当前仅支持资产与价格预留登记。"
                    >
                      试跑（预留）
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        onOpenPlayground(
                          { mode: 'model', modelKey: model.modelKey },
                          model.displayName,
                          model.modelType,
                          model.configJson,
                        )
                      }
                    >
                      试跑验证
                    </Button>
                  )}
                </div>
              </Surface>
            );
          })}
        </div>
      )}
    </div>
  );
}
