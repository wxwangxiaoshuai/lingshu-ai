import {
  getProtocolsByServiceType,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_TYPE_LABELS,
  MODEL_TYPES,
  type ModelProviderPreset,
  type ModelWireProtocol,
  type ProviderServiceType,
} from '@lingshu/shared/model-runtime';
import {
  Accordion,
  Button,
  FormField,
  InlineCallout,
  SelectInput,
  Surface,
  Switch,
  Tag,
  Text,
  TextInput,
} from '@lingshu/ui';
import type { AdminModelProviderDto, AdminProviderPresetDto } from '../../../api/model-gateway-api';

export interface WizardConnectState {
  readonly serviceType: ProviderServiceType;
  readonly presetId: string;
  readonly preset: ModelProviderPreset;
  readonly protocol: ModelWireProtocol;
  readonly providerCode: string;
  readonly displayName: string;
  readonly baseUrl: string;
  readonly reuseCredential: boolean;
  readonly reuseSourceProviderId: string;
  readonly apiKey: string;
  readonly accessKeyId: string;
  readonly accessKeySecret: string;
  readonly headerRows: ReadonlyArray<{ readonly id: string; readonly key: string; readonly value: string }>;
}

export interface WizardStepConnectProps {
  readonly state: WizardConnectState;
  readonly presets: readonly AdminProviderPresetDto[];
  readonly existingProviders: readonly AdminModelProviderDto[];
  readonly advancedOpen: boolean;
  readonly onAdvancedOpenChange: (open: boolean) => void;
  readonly error: string | null;
  readonly onSelectServiceType: (serviceType: ProviderServiceType) => void;
  readonly onSelectPreset: (spec: AdminProviderPresetDto) => void;
  readonly onPatchState: (patch: Partial<WizardConnectState>) => void;
}

const VISIBLE_SERVICE_TYPES: readonly ProviderServiceType[] = MODEL_TYPES.filter(
  (t) => t !== 'realtime_voice',
);

/** 向导步骤 1：选择能力域、厂商预设、访问密钥（支持同厂商复用）与折叠式高级连接设置 */
export function WizardStepConnect({
  state,
  presets,
  existingProviders,
  advancedOpen,
  onAdvancedOpenChange,
  error,
  onSelectServiceType,
  onSelectPreset,
  onPatchState,
}: WizardStepConnectProps) {
  const protocolSpec = MODEL_PROTOCOL_MANIFEST[state.protocol];
  const isAliyunAkSk = protocolSpec.credentialMode === 'aliyun_ak_sk';
  const targetCredMode = protocolSpec.credentialMode ?? 'api_key';

  const servicePresets = presets.filter((p) => p.serviceType === state.serviceType);
  const protocolOptions = getProtocolsByServiceType(state.serviceType).map((proto) => ({
    value: proto,
    label: MODEL_PROTOCOL_MANIFEST[proto].label,
  }));

  // FR-03 & BR-02：仅允许同 preset（非 custom）且同 credentialMode 的 ACTIVE 渠道复用加密密钥
  const reusableSources =
    state.preset === 'custom'
      ? []
      : existingProviders.filter(
          (p) =>
            p.status === 'ACTIVE' &&
            p.preset === state.preset &&
            (MODEL_PROTOCOL_MANIFEST[p.protocol].credentialMode ?? 'api_key') === targetCredMode,
        );

  /** 切换协议时按新认证模式重算可复用来源，防止原复凭开关残留导致密钥输入死锁 */
  function handleProtocolChange(nextProtocol: ModelWireProtocol) {
    const nextCredMode = MODEL_PROTOCOL_MANIFEST[nextProtocol].credentialMode ?? 'api_key';
    const nextReusable =
      state.preset === 'custom'
        ? []
        : existingProviders.filter(
            (p) =>
              p.status === 'ACTIVE' &&
              p.preset === state.preset &&
              (MODEL_PROTOCOL_MANIFEST[p.protocol].credentialMode ?? 'api_key') === nextCredMode,
          );
    const keepCurrentSource =
      state.reuseCredential && nextReusable.some((src) => src.id === state.reuseSourceProviderId);
    if (keepCurrentSource) {
      onPatchState({ protocol: nextProtocol });
      return;
    }
    if (state.reuseCredential && nextReusable.length > 0) {
      onPatchState({
        protocol: nextProtocol,
        reuseCredential: true,
        reuseSourceProviderId: nextReusable[0]?.id ?? '',
      });
      return;
    }
    onPatchState({
      protocol: nextProtocol,
      reuseCredential: false,
      reuseSourceProviderId: '',
    });
  }

  return (
    <div className="space-y-4">
      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      <div className="space-y-2">
        <Text size="label" weight="medium">
          1. 选择模型能力域
        </Text>
        <div className="flex flex-wrap gap-2">
          {VISIBLE_SERVICE_TYPES.map((t) => (
            <Button
              key={t}
              type="button"
              size="sm"
              variant={state.serviceType === t ? 'primary' : 'secondary'}
              onClick={() => onSelectServiceType(t)}
            >
              {MODEL_TYPE_LABELS[t]}
            </Button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <Text size="label" weight="medium">
          2. 选择模型厂商预设
        </Text>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {servicePresets.map((spec) => {
            const active = state.presetId === spec.id;
            return (
              <Button
                key={spec.id}
                type="button"
                variant={active ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => onSelectPreset(spec)}
              >
                {spec.displayName}
              </Button>
            );
          })}
        </div>
      </div>

      <FormField label="渠道展示名称" id="wiz-display-name">
        {(c) => (
          <TextInput
            {...c}
            name="displayName"
            autoComplete="off"
            value={state.displayName}
            onChange={(e) => onPatchState({ displayName: e.target.value })}
            placeholder="如 阿里云百炼 · 向量检索…"
          />
        )}
      </FormField>

      {reusableSources.length > 0 ? (
        <Surface tone="subtle" border="hairline" radius="md" padding="sm">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="space-y-0.5">
                <Text size="label" weight="medium">
                  复用同厂商已有渠道密钥
                </Text>
                <Text as="div" size="label" tone="muted">
                  服务端直接解密来源渠道密文用于探活与重加密写入，明文密钥不经过浏览器
                </Text>
              </div>
              <Switch
                checked={state.reuseCredential}
                onCheckedChange={(checked) =>
                  onPatchState({
                    reuseCredential: checked,
                    reuseSourceProviderId: checked
                      ? state.reuseSourceProviderId || reusableSources[0]?.id || ''
                      : '',
                  })
                }
                aria-label="复用同厂商已有渠道密钥"
              />
            </div>

            {state.reuseCredential ? (
              <FormField label="选择来源渠道" id="wiz-reuse-src">
                {(c) => (
                  <SelectInput
                    {...c}
                    value={state.reuseSourceProviderId || reusableSources[0]?.id || ''}
                    onValueChange={(v) => onPatchState({ reuseSourceProviderId: v })}
                    options={reusableSources.map((src) => ({
                      value: src.id,
                      label: `${src.displayName} (${src.apiKeyMask})`,
                    }))}
                  />
                )}
              </FormField>
            ) : null}
          </div>
        </Surface>
      ) : null}

      {!(state.reuseCredential && reusableSources.length > 0) ? (
        isAliyunAkSk ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label="AccessKey ID" id="wiz-ak-id">
              {(c) => (
                <TextInput
                  {...c}
                  name="accessKeyId"
                  autoComplete="off"
                  spellCheck={false}
                  value={state.accessKeyId}
                  onChange={(e) => onPatchState({ accessKeyId: e.target.value })}
                  placeholder="LTAI…"
                />
              )}
            </FormField>
            <FormField label="AccessKey Secret" id="wiz-ak-secret">
              {(c) => (
                <TextInput
                  {...c}
                  name="accessKeySecret"
                  type="password"
                  autoComplete="new-password"
                  value={state.accessKeySecret}
                  onChange={(e) => onPatchState({ accessKeySecret: e.target.value })}
                  placeholder="输入密钥（服务端加密存储）…"
                />
              )}
            </FormField>
          </div>
        ) : (
          <FormField
            label={protocolSpec.allowEmptyApiKey ? '访问密钥 API Key（内网私有化可留空）' : '访问密钥 API Key'}
            id="wiz-api-key"
          >
            {(c) => (
              <TextInput
                {...c}
                name="apiKey"
                type="password"
                autoComplete="new-password"
                value={state.apiKey}
                onChange={(e) => onPatchState({ apiKey: e.target.value })}
                placeholder={protocolSpec.allowEmptyApiKey ? '私有化无鉴权可留空…' : 'sk-…（AES-256 加密存储）'}
              />
            )}
          </FormField>
        )
      ) : null}

      <Accordion
        type="single"
        collapsible
        value={advancedOpen ? ['advanced'] : []}
        onValueChange={(next) => onAdvancedOpenChange(next.includes('advanced'))}
        items={[
          {
            value: 'advanced',
            title: '高级连接设置（协议、接口地址、短编码与自定义 Header）',
            meta: (
              <Tag tone="gray">
                {protocolSpec.label} · {state.providerCode || '未命名'}
              </Tag>
            ),
            content: (
              <div className="space-y-3 pt-2">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormField label="接口通信协议" id="wiz-protocol" tooltip={protocolSpec.description}>
                    {(c) => (
                      <SelectInput
                        {...c}
                        value={state.protocol}
                        onValueChange={(v) => handleProtocolChange(v as ModelWireProtocol)}
                        options={protocolOptions}
                      />
                    )}
                  </FormField>
                  <FormField
                    label="渠道短编码"
                    id="wiz-provider-code"
                    tooltip="用于组成模型唯一标识 <prefix>.<providerCode>.<slug>，同厂商多能力域已自动防碰撞。"
                  >
                    {(c) => (
                      <TextInput
                        {...c}
                        name="providerCode"
                        autoComplete="off"
                        spellCheck={false}
                        value={state.providerCode}
                        onChange={(e) => onPatchState({ providerCode: e.target.value })}
                        placeholder="如 bailian_emb…"
                      />
                    )}
                  </FormField>
                </div>

                <FormField label="接口基础地址（Base URL）" id="wiz-base-url">
                  {(c) => (
                    <TextInput
                      {...c}
                      name="baseUrl"
                      autoComplete="off"
                      spellCheck={false}
                      value={state.baseUrl}
                      onChange={(e) => onPatchState({ baseUrl: e.target.value })}
                      placeholder={protocolSpec.baseUrlPlaceholder}
                    />
                  )}
                </FormField>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Text size="label" tone="muted">
                      自定义请求头（可选）
                    </Text>
                    <Button
                      type="button"
                      variant="text"
                      size="sm"
                      onClick={() =>
                        onPatchState({
                          headerRows: [
                            ...state.headerRows,
                            { id: `hdr_${Date.now()}_${state.headerRows.length}`, key: '', value: '' },
                          ],
                        })
                      }
                    >
                      添加 Header
                    </Button>
                  </div>
                  {state.headerRows.map((row, idx) => (
                    <div key={row.id} className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                      <div className="sm:col-span-2">
                        <TextInput
                          aria-label={`请求头名称 ${idx + 1}`}
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="如 X-Api-Version…"
                          value={row.key}
                          onChange={(e) => {
                            const next = state.headerRows.map((r) =>
                              r.id === row.id ? { ...r, key: e.target.value } : r,
                            );
                            onPatchState({ headerRows: next });
                          }}
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <TextInput
                          aria-label={`请求头值 ${idx + 1}`}
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="如 2025-01-01…"
                          value={row.value}
                          onChange={(e) => {
                            const next = state.headerRows.map((r) =>
                              r.id === row.id ? { ...r, value: e.target.value } : r,
                            );
                            onPatchState({ headerRows: next });
                          }}
                        />
                      </div>
                      <div className="flex items-center justify-end">
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          onClick={() =>
                            onPatchState({
                              headerRows: state.headerRows.filter((r) => r.id !== row.id),
                            })
                          }
                        >
                          移除
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
