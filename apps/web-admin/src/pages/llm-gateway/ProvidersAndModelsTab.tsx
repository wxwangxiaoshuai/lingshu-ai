import { useCallback, useEffect, useState } from 'react';
import {
  MODEL_CAPABILITY_LABELS,
  MODEL_PROTOCOL_LABELS,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_TYPE_LABELS,
  MODEL_TYPES,
  type AsrModelConfig,
  type EmbeddingModelConfig,
  type ImageGenModelConfig,
  type LlmModelConfig,
  type ModelConfigJson,
  type ModelTarget,
  type ModelType,
  type ModelWireProtocol,
  type ModerationModelConfig,
  type OcrModelConfig,
  type RerankModelConfig,
  type TtsModelConfig,
  type VideoGenModelConfig,
} from '@lingshu/shared/model-runtime';
import type { PricingMeterEntity } from '@lingshu/shared';
import { hasPermission } from '@lingshu/shared/permissions';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Button,
  Card,
  DataTable,
  EmptyState,
  InlineCallout,
  SegmentedControl,
  StatusBadge,
  Tag,
  Text,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { useAdminSession } from '../../session/admin-session';
import { adminBillingApi } from '../../api/billing-api';
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminModelProviderDto,
} from '../../api/model-gateway-api';
import { PricingMeterFormDrawer } from '../../components/pricing/PricingMeterFormDrawer';
import { ModelAssetFormDrawer } from './ModelAssetFormDrawer';
import { ProviderDetailDrawer } from './ProviderDetailDrawer';
import { ProviderSetupWizardDrawer } from './ProviderSetupWizardDrawer';

export interface ProvidersAndModelsTabProps {
  readonly initialSubTab?: 'providers' | 'models';
  readonly initialPricingFilter?: 'all' | 'unpriced';
  readonly focusUnhealthyProviders?: boolean;
  readonly focusSeq?: number;
  readonly onGatewayMutated?: () => void;
  readonly onGoToProfiles?: () => void;
  readonly onOpenPlayground: (
    target: ModelTarget,
    label: string,
    modelType?: ModelType,
    configJson?: ModelConfigJson,
  ) => void;
}

function formatTokenShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

/** 978 V4-03：按 modelType 渲染通用规格摘要 */
function formatModelSpecSummary(r: AdminModelAssetDto): string {
  if (r.modelType === 'llm') {
    const cfg = r.configJson as Partial<LlmModelConfig> | undefined;
    return `${formatTokenShort(cfg?.contextWindowTokens ?? 128_000)} / ${formatTokenShort(cfg?.maxOutputTokens ?? 8_192)}`;
  }
  if (r.modelType === 'embedding') {
    const cfg = r.configJson as Partial<EmbeddingModelConfig> | undefined;
    return `${formatTokenShort(cfg?.maxInputTokens ?? 8_192)} · ${cfg?.defaultDimensions ?? 1024}维 · ${cfg?.maxBatchSize ?? 32}条/批`;
  }
  if (r.modelType === 'rerank') {
    const cfg = r.configJson as Partial<RerankModelConfig> | undefined;
    return `≤${cfg?.maxDocumentsPerCall ?? 100}篇/次`;
  }
  if (r.modelType === 'ocr') {
    const cfg = r.configJson as Partial<OcrModelConfig> | undefined;
    const fmtCount = cfg?.supportedMimeTypes?.length ?? 4;
    return `≤${cfg?.maxPagesPerCall ?? 20}页 · ${fmtCount}种格式`;
  }
  if (r.modelType === 'moderation') {
    const cfg = r.configJson as Partial<ModerationModelConfig> | undefined;
    const mods = (cfg?.supportedModalities ?? ['text', 'image']).map((m) => (m === 'text' ? '文本' : '图片'));
    return mods.join(' / ');
  }
  if (r.modelType === 'image_gen') {
    const cfg = r.configJson as Partial<ImageGenModelConfig> | undefined;
    const sizes = cfg?.supportedSizes?.length ?? 0;
    return `≤${cfg?.maxImagesPerCall ?? 4}张 · ${sizes || 1}种尺寸`;
  }
  if (r.modelType === 'video_gen') {
    const cfg = r.configJson as Partial<VideoGenModelConfig> | undefined;
    const res = (cfg?.supportedResolutions ?? ['720p']).join('/');
    const dur = (cfg?.supportedDurations ?? [5]).map((d) => `${d}s`).join('/');
    return `${res} · ${dur}`;
  }
  if (r.modelType === 'asr') {
    const cfg = r.configJson as Partial<AsrModelConfig> | undefined;
    return `≤${Math.round((cfg?.maxAsyncDurationSeconds ?? 3600) / 60)}分钟${cfg?.supportsDiarization ? ' · 说话人分离' : ''}`;
  }
  if (r.modelType === 'tts') {
    const cfg = r.configJson as Partial<TtsModelConfig> | undefined;
    return `${cfg?.voiceCatalog?.length ?? 0}种音色 · ${cfg?.charCountMode === 'cjk_double' ? '汉字×2' : 'Unicode'}`;
  }
  return '实时语音（预留）';
}

/** Tab 3：渠道与模型（模型渠道卡片视图 / 全部模型表格视图 + 一键同步 + 模型上下文编辑 + 原位配价） */
export function ProvidersAndModelsTab({
  initialSubTab,
  initialPricingFilter,
  focusUnhealthyProviders,
  focusSeq,
  onGatewayMutated,
  onGoToProfiles,
  onOpenPlayground,
}: ProvidersAndModelsTabProps) {
  const { user } = useAdminSession();
  const canManageGateway = Boolean(user && hasPermission(user.role, 'admin.model_gateway.manage'));
  const canManagePricing = Boolean(user && hasPermission(user.role, 'admin.pricing.manage'));

  const [subTab, setSubTab] = useState<'providers' | 'models'>(initialSubTab ?? 'providers');
  const [providerTypeFilter, setProviderTypeFilter] = useState<'all' | ModelType>('all');
  const [providerHealthFilter, setProviderHealthFilter] = useState<'all' | 'unhealthy'>('all');
  const [modelTypeFilter, setModelTypeFilter] = useState<'all' | ModelType>('all');
  const [pricingFilter, setPricingFilter] = useState<'all' | 'unpriced'>(initialPricingFilter ?? 'all');
  const [providers, setProviders] = useState<readonly AdminModelProviderDto[]>([]);
  const [models, setModels] = useState<readonly AdminModelAssetDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [providerDrawerOpen, setProviderDrawerOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<AdminModelProviderDto | null>(null);

  useEffect(() => {
    if (!focusSeq) return;
    if (initialSubTab) setSubTab(initialSubTab);
    if (initialPricingFilter) setPricingFilter(initialPricingFilter);
    setProviderHealthFilter(focusUnhealthyProviders ? 'unhealthy' : 'all');
  }, [focusSeq, initialSubTab, initialPricingFilter, focusUnhealthyProviders]);

  const [pricingDrawerOpen, setPricingDrawerOpen] = useState(false);
  const [pricingEditingMeter, setPricingEditingMeter] = useState<PricingMeterEntity | null>(null);
  const [pricingLockedModel, setPricingLockedModel] = useState<{
    modelKey: string;
    displayName: string;
    modelType: ModelType;
    protocol: ModelWireProtocol;
  } | null>(null);

  const [modelDrawerOpen, setModelDrawerOpen] = useState(false);
  const [editingModel, setEditingModel] = useState<AdminModelAssetDto | null>(null);
  const [defaultRegProviderId, setDefaultRegProviderId] = useState('');
  const [lockRegProvider, setLockRegProvider] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pList, mList] = await Promise.all([
        adminModelGatewayApi.listProviders(),
        adminModelGatewayApi.listModels(),
      ]);
      setProviders(pList);
      setModels(mList);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载渠道与模型目录失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleProbe(id: string) {
    try {
      const res = await adminModelGatewayApi.probeProvider(id);
      if (res.ok) {
        toast.success(`探活成功，响应耗时 ${res.latencyMs} ms`);
      } else {
        toast.error(res.errorReason ?? '渠道探活失败');
      }
      void loadData();
      onGatewayMutated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '探活请求异常');
    }
  }

  async function handleOpenInPlacePricing(asset: AdminModelAssetDto) {
    if (!canManagePricing) {
      toast.warning('当前账号无定价管理权限，请联系定价管理员配置单价');
      return;
    }
    setPricingLockedModel({
      modelKey: asset.modelKey,
      displayName: asset.displayName,
      modelType: asset.modelType,
      protocol: asset.protocol,
    });
    if (asset.meterStatus !== 'UNPRICED') {
      try {
        const res = await adminBillingApi.listMeters({ keyword: asset.modelKey, page: 1, pageSize: 20 });
        const found = res.items.find((m) => m.meterKey === asset.modelKey) ?? null;
        setPricingEditingMeter(found);
      } catch {
        setPricingEditingMeter(null);
      }
    } else {
      setPricingEditingMeter(null);
    }
    setPricingDrawerOpen(true);
  }

  const modelColumns: DataTableColumn<AdminModelAssetDto>[] = [
    {
      key: 'displayName',
      header: '模型名称',
      sticky: 'left',
      cell: (r) => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5">
            <Text weight="medium">{r.displayName}</Text>
            <Tag tone="wathet">{MODEL_TYPE_LABELS[r.modelType]}</Tag>
          </div>
          <div><Text size="label" tone="muted" mono>{r.modelKey}</Text></div>
        </div>
      ),
    },
    {
      key: 'providerName',
      header: '所属渠道',
      cell: (r) => <Text size="label">{r.providerName}</Text>,
    },
    {
      key: 'limits',
      header: '规格摘要',
      cell: (r) => (
        <Text size="label" mono>
          {formatModelSpecSummary(r)}
        </Text>
      ),
    },
    {
      key: 'capabilities',
      header: '能力标签',
      cell: (r) => (
        <div className="flex flex-wrap gap-1">
          {r.capabilities.map((c) => (
            <Tag key={c} tone="gray">{MODEL_CAPABILITY_LABELS[c]}</Tag>
          ))}
        </div>
      ),
    },
    {
      key: 'meterStatus',
      header: '计价状态',
      cell: (r) => (
        <div className="space-y-0.5">
          <StatusBadge
            tone={
              r.meterStatus === 'ACTIVE'
                ? 'green'
                : r.meterStatus === 'UNPRICED'
                  ? 'orange'
                  : 'gray'
            }
          >
            {r.meterStatus === 'ACTIVE'
              ? '已生效'
              : r.meterStatus === 'UNPRICED'
                ? '待配价'
                : r.meterStatus === 'DRAFT'
                  ? '草稿未启用'
                  : '已停用'}
          </StatusBadge>
          {r.meterMode === 'FLAT_UNIT' && r.unitCostMicros !== null ? (
            <div>
              <Text size="label" tone="muted" mono>
                ¥{microsToYuanString(r.unitCostMicros)}/{r.unitName ?? '次'}
                {r.pointsPerUnit !== null ? ` · ${r.pointsPerUnit}点` : ''}
              </Text>
            </div>
          ) : r.inputUncachedPricePerMillionMicros !== null ? (
            <div>
              <Text size="label" tone="muted" mono>
                入 ¥{microsToYuanString(r.inputUncachedPricePerMillionMicros)} / 出 ¥
                {microsToYuanString(r.outputPricePerMillionMicros ?? 0)}
              </Text>
            </div>
          ) : null}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <div className="flex items-center gap-1.5">
          {canManageGateway ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => {
                setEditingModel(r);
                setModelDrawerOpen(true);
              }}
            >
              编辑
            </Button>
          ) : null}
          <Button
            type="button"
            variant="text"
            size="sm"
            disabled={!canManagePricing}
            onClick={() => void handleOpenInPlacePricing(r)}
          >
            {r.meterStatus === 'ACTIVE' ? '调整单价' : '配置单价'}
          </Button>
          {canManageGateway ? (
            r.modelType === 'realtime_voice' ? (
              <Button
                type="button"
                variant="text"
                size="sm"
                disabled
                title="实时语音由独立语音网关承接运行时，当前仅支持资产与价格预留登记。"
              >
                试跑（预留）
              </Button>
            ) : (
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() =>
                  onOpenPlayground({ mode: 'model', modelKey: r.modelKey }, r.displayName, r.modelType, r.configJson)
                }
              >
                试跑
              </Button>
            )
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label="渠道与模型子视图切换"
          value={subTab}
          onValueChange={(v) => setSubTab(v as 'providers' | 'models')}
          options={[
            { value: 'providers', label: `模型渠道（${providers.length}）` },
            { value: 'models', label: `全部模型（${models.length}）` },
          ]}
        />
        <div className="flex items-center gap-2">
          {canManageGateway ? (
            subTab === 'providers' ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => setWizardOpen(true)}
              >
                接入新渠道
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                disabled={providers.length === 0}
                onClick={() => {
                  setEditingModel(null);
                  setDefaultRegProviderId(providers[0]?.id ?? '');
                  setLockRegProvider(false);
                  setModelDrawerOpen(true);
                }}
              >
                手动注册模型
              </Button>
            )
          ) : null}
        </div>
      </div>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      {subTab === 'providers' ? (
        !loading && providers.length === 0 ? (
          <EmptyState
            title="尚未接入任何上游模型渠道"
            description="点击「接入新渠道」按步骤完成探活、挂载模型、快捷配价与试跑验证。"
            action={
              canManageGateway ? (
                <Button type="button" variant="primary" onClick={() => setWizardOpen(true)}>
                  接入新渠道
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                aria-label="按渠道服务类型筛选"
                size="sm"
                value={providerTypeFilter}
                onValueChange={(v) => setProviderTypeFilter(v as 'all' | ModelType)}
                options={[
                  { value: 'all', label: `全部 (${providers.length})` },
                  ...MODEL_TYPES.map((t) => ({
                    value: t,
                    label: `${t === 'realtime_voice' ? '实时语音' : MODEL_TYPE_LABELS[t]} (${providers.filter((p) => MODEL_PROTOCOL_MANIFEST[p.protocol].serviceType === t).length})`,
                  })),
                ]}
              />
              <SegmentedControl
                aria-label="按渠道健康态筛选"
                size="sm"
                value={providerHealthFilter}
                onValueChange={(v) => setProviderHealthFilter(v as 'all' | 'unhealthy')}
                options={[
                  { value: 'all', label: '全部状态' },
                  {
                    value: 'unhealthy',
                    label: `异常/未探活 (${providers.filter((p) => p.status === 'ACTIVE' && (p.lastProbeStatus === 'FAILED' || p.lastProbeStatus === null)).length})`,
                  },
                ]}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {providers
                .filter((p) =>
                  providerTypeFilter === 'all'
                    ? true
                    : MODEL_PROTOCOL_MANIFEST[p.protocol].serviceType === providerTypeFilter,
                )
                .filter((p) =>
                  providerHealthFilter === 'all'
                    ? true
                    : p.status === 'ACTIVE' && (p.lastProbeStatus === 'FAILED' || p.lastProbeStatus === null),
                )
                .map((p) => (
                <Card key={p.id} padding="md" className="flex flex-col justify-between gap-4">
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div><Text weight="semibold">{p.displayName}</Text></div>
                        <div><Text size="label" tone="muted" mono>{p.providerCode}</Text></div>
                      </div>
                      {p.lastProbeStatus ? (
                        <StatusBadge tone={p.lastProbeStatus === 'OK' ? 'green' : 'red'}>
                          {p.lastProbeStatus === 'OK' ? `连通 ${p.lastProbeLatencyMs ?? 0}ms` : '连接异常'}
                        </StatusBadge>
                      ) : (
                        <StatusBadge tone="gray">未探活</StatusBadge>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Tag tone="blue">{MODEL_PROTOCOL_MANIFEST[p.protocol].groupLabel}</Tag>
                      <Tag tone="gray">{MODEL_PROTOCOL_LABELS[p.protocol]}</Tag>
                      <Tag tone="wathet">已挂载 {p.modelCount} 个{p.protocol === 'moderation_aliyun' ? '审核服务' : '模型'}</Tag>
                      {(p.unpricedModelCount ?? 0) > 0 ? (
                        <Tag tone="orange">待配价 {p.unpricedModelCount}</Tag>
                      ) : null}
                    </div>

                    <div className="space-y-1">
                      <div className="truncate"><Text size="label" tone="muted" mono>{p.baseUrl}</Text></div>
                      <div><Text size="label" tone="muted" mono>凭证：{p.apiKeyMask}</Text></div>
                    </div>
                  </div>

                  {canManageGateway ? (
                    <div className="flex items-center justify-end gap-2">
                      <Button type="button" variant="text" size="sm" onClick={() => void handleProbe(p.id)}>
                        测试连通
                      </Button>
                      <Button
                        type="button"
                        variant="text"
                        size="sm"
                        onClick={() => {
                          setEditingProvider(p);
                          setProviderDrawerOpen(true);
                        }}
                      >
                        {p.protocol === 'moderation_aliyun' ? '管理审核服务' : '查看模型与同步'}
                      </Button>
                    </div>
                  ) : null}
                </Card>
              ))}
            </div>
          </div>
        )
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              aria-label="按模型主类型筛选"
              size="sm"
              value={modelTypeFilter}
              onValueChange={(v) => setModelTypeFilter(v as 'all' | ModelType)}
              options={[
                { value: 'all', label: `全部 (${models.length})` },
                ...MODEL_TYPES.map((t) => ({
                  value: t,
                  label: `${t === 'realtime_voice' ? '实时语音' : MODEL_TYPE_LABELS[t]} (${models.filter((m) => m.modelType === t).length})`,
                })),
              ]}
            />
            <SegmentedControl
              aria-label="按配价状态筛选"
              size="sm"
              value={pricingFilter}
              onValueChange={(v) => setPricingFilter(v as 'all' | 'unpriced')}
              options={[
                { value: 'all', label: '全部状态' },
                {
                  value: 'unpriced',
                  label: `待配价 (${models.filter((m) => m.status === 'ACTIVE' && m.modelType !== 'realtime_voice' && m.meterStatus !== 'ACTIVE').length})`,
                },
              ]}
            />
          </div>
          <DataTable
            label="模型资产目录"
            columns={modelColumns}
            rows={models
              .filter((m) => (modelTypeFilter === 'all' ? true : m.modelType === modelTypeFilter))
              .filter((m) =>
                pricingFilter === 'all'
                  ? true
                  : m.status === 'ACTIVE' && m.modelType !== 'realtime_voice' && m.meterStatus !== 'ACTIVE',
              )}
            getRowKey={(r) => r.id}
            loading={loading}
            emptyText="暂无符合条件的模型资产，可在渠道卡片中一键同步或点击「手动注册模型」"
          />
        </div>
      )}

      <ProviderSetupWizardDrawer
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        existingProviders={providers}
        canManagePricing={canManagePricing}
        onGatewayMutated={() => {
          void loadData();
          onGatewayMutated?.();
        }}
        onOpenPlayground={onOpenPlayground}
        onGoToProfiles={() => onGoToProfiles?.()}
      />

      <ProviderDetailDrawer
        open={providerDrawerOpen}
        onOpenChange={setProviderDrawerOpen}
        editingProvider={editingProvider}
        mountedModels={editingProvider ? models.filter((m) => m.providerId === editingProvider.id) : []}
        onSaved={() => {
          void loadData();
          onGatewayMutated?.();
        }}
        onRequestManualRegister={(pid) => {
          setEditingModel(null);
          setDefaultRegProviderId(pid);
          setLockRegProvider(true);
          setModelDrawerOpen(true);
        }}
        onEditModel={(asset) => {
          setEditingModel(asset);
          setLockRegProvider(false);
          setModelDrawerOpen(true);
        }}
        onConfigurePricing={(asset) => void handleOpenInPlacePricing(asset)}
        onOpenPlayground={onOpenPlayground}
      />

      <PricingMeterFormDrawer
        open={pricingDrawerOpen}
        onOpenChange={setPricingDrawerOpen}
        editingMeter={pricingEditingMeter}
        lockedModel={pricingLockedModel}
        activateImmediately
        onSaved={() => {
          void loadData();
          onGatewayMutated?.();
        }}
      />

      <ModelAssetFormDrawer
        open={modelDrawerOpen}
        onOpenChange={setModelDrawerOpen}
        providers={providers}
        defaultProviderId={defaultRegProviderId}
        lockProvider={lockRegProvider}
        editingModel={editingModel}
        onSaved={() => {
          void loadData();
          onGatewayMutated?.();
        }}
      />
    </div>
  );
}
