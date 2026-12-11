import {
  MODEL_CAPABILITY_LABELS,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_TYPE_LABELS,
  MODEL_TYPE_MANIFEST,
  type ModelType,
} from '@lingshu/shared/model-runtime';
import {
  Button,
  Checkbox,
  FormField,
  InlineCallout,
  Surface,
  Tag,
  Text,
  TextInput,
} from '@lingshu/ui';
import type { AdminModelProviderDto, DiscoveredModelItemDto } from '../../../api/model-gateway-api';

export interface ManualModelDraft {
  readonly providerModelId: string;
  readonly displayName: string;
}

export interface WizardStepModelsProps {
  readonly provider: AdminModelProviderDto;
  readonly discovering: boolean;
  readonly discoveryUnsupportedMsg: string | null;
  readonly discovered: readonly DiscoveredModelItemDto[];
  readonly searchKeyword: string;
  readonly onSearchKeywordChange: (keyword: string) => void;
  readonly selectedVendorIds: readonly string[];
  readonly onToggleVendorId: (id: string, checked: boolean) => void;
  readonly manualMode: boolean;
  readonly onToggleManualMode: (manual: boolean) => void;
  readonly manualDraft: ManualModelDraft;
  readonly onPatchManualDraft: (patch: Partial<ManualModelDraft>) => void;
  readonly onRetryDiscover: () => void;
  readonly error: string | null;
}

/** 向导步骤 2：自动发现厂商模型并批量勾选，或降级为精简手动登记 */
export function WizardStepModels({
  provider,
  discovering,
  discoveryUnsupportedMsg,
  discovered,
  searchKeyword,
  onSearchKeywordChange,
  selectedVendorIds,
  onToggleVendorId,
  manualMode,
  onToggleManualMode,
  manualDraft,
  onPatchManualDraft,
  onRetryDiscover,
  error,
}: WizardStepModelsProps) {
  const protocolSpec = MODEL_PROTOCOL_MANIFEST[provider.protocol];
  const modelType: ModelType = protocolSpec.allowedModelTypes[0] ?? 'llm';
  const typeManifest = MODEL_TYPE_MANIFEST[modelType];

  const kw = searchKeyword.trim().toLowerCase();
  const filteredDiscovered = kw
    ? discovered.filter(
        (m) =>
          m.providerModelId.toLowerCase().includes(kw) ||
          m.suggestedDisplayName.toLowerCase().includes(kw),
      )
    : discovered;

  return (
    <div className="space-y-4">
      <Surface tone="subtle" border="hairline" radius="md" padding="sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <Text size="body" weight="semibold">
              已创建渠道：{provider.displayName}
            </Text>
            <Text as="div" size="label" tone="muted" mono>
              {provider.providerCode} · {protocolSpec.label}
              {provider.lastProbeStatus === 'OK' ? ` · 探活连通 ${provider.lastProbeLatencyMs ?? 0}ms` : ''}
            </Text>
          </div>
          <Tag tone="wathet">{MODEL_TYPE_LABELS[modelType]}</Tag>
        </div>
      </Surface>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      {!manualMode && protocolSpec.supportsDiscovery ? (
        <div className="space-y-3">
          {discoveryUnsupportedMsg ? (
            <InlineCallout tone="info">
              {discoveryUnsupportedMsg}，可直接切换手动登记模型。
            </InlineCallout>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <TextInput
                aria-label="筛选发现的模型"
                autoComplete="off"
                placeholder="按模型 ID 或展示名搜索…"
                value={searchKeyword}
                onChange={(e) => onSearchKeywordChange(e.target.value)}
              />
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={discovering}
                onClick={onRetryDiscover}
              >
                重新拉取
              </Button>
              <Button type="button" variant="text" size="sm" onClick={() => onToggleManualMode(true)}>
                改用手动登记
              </Button>
            </div>
          </div>

          {discovering ? (
            <InlineCallout tone="info">正在从上游拉取可用模型清单…</InlineCallout>
          ) : filteredDiscovered.length === 0 ? (
            <InlineCallout tone="info">
              未发现可导入模型，请点击右侧「改用手动登记」直接填写厂商模型 ID。
            </InlineCallout>
          ) : (
            <div className="space-y-2">
              <Text size="label" tone="muted">
                已勾选 {selectedVendorIds.length} 个模型（默认按厂商预设自动填充规格与推荐能力）
              </Text>
              <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {filteredDiscovered.map((item) => {
                  const checked = selectedVendorIds.includes(item.providerModelId);
                  return (
                    <Surface key={item.providerModelId} tone="subtle" border="hairline" radius="sm" padding="sm">
                      <div className="flex items-start justify-between gap-2">
                        <Checkbox
                          disabled={item.alreadyImported}
                          checked={item.alreadyImported || checked}
                          onCheckedChange={(v) => onToggleVendorId(item.providerModelId, Boolean(v))}
                          label={item.suggestedDisplayName}
                        />
                        <div className="flex shrink-0 flex-wrap items-center gap-1">
                          {item.alreadyImported ? <Tag tone="gray">已导入</Tag> : null}
                          {item.inferredCapabilities.slice(0, 3).map((cap) => (
                            <Tag key={cap} tone="gray">
                              {MODEL_CAPABILITY_LABELS[cap]}
                            </Tag>
                          ))}
                        </div>
                      </div>
                      <div className="mt-1 pl-6">
                        <Text size="label" tone="muted" mono>
                          {item.providerModelId}
                        </Text>
                      </div>
                    </Surface>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {!protocolSpec.supportsDiscovery ? (
            <InlineCallout tone="info">
              协议「{protocolSpec.label}」不支持自动拉取模型列表，请直接填写厂商原生模型 ID 完成登记。
            </InlineCallout>
          ) : (
            <div className="flex items-center justify-between">
              <Text size="label" weight="medium">
                手动登记模型
              </Text>
              <Button type="button" variant="text" size="sm" onClick={() => onToggleManualMode(false)}>
                返回自动发现列表
              </Button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label="厂商原生模型 ID" id="wiz-manual-vid">
              {(c) => (
                <TextInput
                  {...c}
                  name="providerModelId"
                  autoComplete="off"
                  spellCheck={false}
                  value={manualDraft.providerModelId}
                  onChange={(e) => onPatchManualDraft({ providerModelId: e.target.value })}
                  placeholder="如 qwen-plus / text-embedding-v3…"
                />
              )}
            </FormField>
            <FormField label="模型展示名称" id="wiz-manual-name">
              {(c) => (
                <TextInput
                  {...c}
                  name="displayName"
                  autoComplete="off"
                  value={manualDraft.displayName}
                  onChange={(e) => onPatchManualDraft({ displayName: e.target.value })}
                  placeholder="如 千问通用对话…"
                />
              )}
            </FormField>
          </div>

          <Text size="label" tone="muted">
            将按「{typeManifest.label}」默认推荐规格与能力登记；创建后可在模型列表中按需微调高级规格。
          </Text>
        </div>
      )}
    </div>
  );
}
