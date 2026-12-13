import { useCallback, useEffect, useState } from 'react';
import {
  CAPABILITY_SOURCE_LABELS,
  MODEL_CAPABILITY_LABELS,
  MODEL_PROVIDER_PRESET_LABELS,
  MODEL_TYPE_LABELS,
  MODEL_TYPES,
  THINKING_MODE_LABELS,
  type AsrModelConfig,
  type EmbeddingModelConfig,
  type ImageGenModelConfig,
  type LlmModelConfig,
  type ModelConfigJson,
  type ModelTarget,
  type ModelType,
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
  AlertDialog,
  Button,
  Card,
  DataTable,
  EmptyState,
  InlineCallout,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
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
  type UnifiedVendorCatalogDto,
} from '../../api/model-gateway-api';
import { PricingMeterFormDrawer } from '../../components/pricing/PricingMeterFormDrawer';
import {
  AssetImpactGuardModal,
  extractAssetImpactError,
  type AssetImpactGuardState,
} from './AssetImpactGuardModal';
import { ModelAssetFormDrawer } from './ModelAssetFormDrawer';
import { ModelDiscoveryDrawer } from './ModelDiscoveryDrawer';
import { UnifiedProviderFormDrawer } from './UnifiedProviderFormDrawer';

export interface ProvidersAndModelsTabProps {
  readonly initialSubTab?: 'providers' | 'models';
  readonly initialPricingFilter?: 'all' | 'unpriced';
  readonly focusUnhealthyProviders?: boolean;
  readonly focusSeq?: number;
  readonly onGatewayMutated?: () => void;
  readonly onGoToProfiles?: (profileKey?: string) => void;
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

function formatModelSpecSummary(r: AdminModelAssetDto): string {
  if (r.modelType === 'llm') {
    const cfg = r.configJson as Partial<LlmModelConfig> | undefined;
    return `${formatTokenShort(cfg?.contextWindowTokens ?? 128_000)} / ${formatTokenShort(cfg?.maxOutputTokens ?? 8_192)}`;
  }
  if (r.modelType === 'embedding') {
    const cfg = r.configJson as Partial<EmbeddingModelConfig> | undefined;
    return `${formatTokenShort(cfg?.maxInputTokens ?? 8_192)} · ${cfg?.defaultDimensions ?? 1024}维`;
  }
  if (r.modelType === 'rerank') {
    const cfg = r.configJson as Partial<RerankModelConfig> | undefined;
    return `${formatTokenShort(cfg?.maxInputTokens ?? 32_768)} · ≤${cfg?.maxDocumentsPerCall ?? 100}篇/次`;
  }
  if (r.modelType === 'ocr') {
    const cfg = r.configJson as Partial<OcrModelConfig> | undefined;
    return `≤${cfg?.maxPagesPerCall ?? 20}页`;
  }
  if (r.modelType === 'moderation') {
    const cfg = r.configJson as Partial<ModerationModelConfig> | undefined;
    return (cfg?.supportedModalities ?? ['text', 'image']).map((m) => (m === 'text' ? '文本' : m === 'file' ? '文件' : '图片')).join(' / ');
  }
  if (r.modelType === 'image_gen') {
    const cfg = r.configJson as Partial<ImageGenModelConfig> | undefined;
    return `≤${cfg?.maxImagesPerCall ?? 4}张`;
  }
  if (r.modelType === 'video_gen') {
    const cfg = r.configJson as Partial<VideoGenModelConfig> | undefined;
    return (cfg?.supportedResolutions ?? ['720p']).join('/');
  }
  if (r.modelType === 'asr') {
    const cfg = r.configJson as Partial<AsrModelConfig> | undefined;
    return `≤${Math.round((cfg?.maxAsyncDurationSeconds ?? 3600) / 60)}分钟`;
  }
  if (r.modelType === 'tts') {
    const cfg = r.configJson as Partial<TtsModelConfig> | undefined;
    return `${cfg?.voiceCatalog?.length ?? 0}种音色`;
  }
  return '实时语音（预留）';
}

/** UI-01：统一厂商渠道卡片网格 + 全模态模型资产表（含四层发现抽屉、原位配价与反向保护双路径弹窗） */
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
  const canManage = Boolean(user && hasPermission(user.role, 'admin.model_gateway.manage'));
  const canManagePricing = Boolean(user && hasPermission(user.role, 'admin.pricing.manage'));

  const [subTab, setSubTab] = useState<'providers' | 'models'>(initialSubTab ?? 'providers');
  const [pricingFilter, setPricingFilter] = useState<'all' | 'unpriced'>(initialPricingFilter ?? 'all');
  const [modelTypeFilter, setModelTypeFilter] = useState<string>('all');
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [expandedProviderIds, setExpandedProviderIds] = useState<Record<string, boolean>>({});
  const [onlyUnhealthy, setOnlyUnhealthy] = useState(Boolean(focusUnhealthyProviders));

  const [catalog, setCatalog] = useState<UnifiedVendorCatalogDto | null>(null);
  const [providers, setProviders] = useState<AdminModelProviderDto[]>([]);
  const [models, setModels] = useState<AdminModelAssetDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [providerDrawerOpen, setProviderDrawerOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<AdminModelProviderDto | null>(null);
  const [probingProviderId, setProbingProviderId] = useState<string | null>(null);

  const [discoveryProvider, setDiscoveryProvider] = useState<AdminModelProviderDto | null>(null);
  const [modelDrawerOpen, setModelDrawerOpen] = useState(false);
  const [editingModel, setEditingModel] = useState<AdminModelAssetDto | null>(null);
  const [defaultModelProviderId, setDefaultModelProviderId] = useState<string | undefined>();

  const [pricingDrawerOpen, setPricingDrawerOpen] = useState(false);
  const [editingMeter, setEditingMeter] = useState<PricingMeterEntity | null>(null);
  const [pricingPresetModel, setPricingPresetModel] = useState<AdminModelAssetDto | null>(null);

  const [impactGuard, setImpactGuard] = useState<AssetImpactGuardState | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<
    | { readonly kind: 'provider'; readonly target: AdminModelProviderDto }
    | { readonly kind: 'model'; readonly target: AdminModelAssetDto }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!focusSeq) return;
    if (initialSubTab) setSubTab(initialSubTab);
    if (initialPricingFilter) setPricingFilter(initialPricingFilter);
    setOnlyUnhealthy(Boolean(focusUnhealthyProviders));
  }, [focusSeq, initialSubTab, initialPricingFilter, focusUnhealthyProviders]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [catRes, prvRes, modRes] = await Promise.all([
        adminModelGatewayApi.getVendorCatalog(),
        adminModelGatewayApi.listProviders(),
        adminModelGatewayApi.listModels(),
      ]);
      setCatalog(catRes);
      setProviders(prvRes);
      setModels(modRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载渠道与模型失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function notifyMutated() {
    void loadAll();
    onGatewayMutated?.();
  }

  async function handleProbeProvider(p: AdminModelProviderDto) {
    setProbingProviderId(p.id);
    try {
      const res = await adminModelGatewayApi.probeProvider(p.id);
      if (res.ok) {
        toast.success(`「${p.displayName}」探活成功（${res.latencyMs} ms）`);
      } else {
        toast.error(res.errorReason ?? '探活失败');
      }
      notifyMutated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '探活请求失败');
    } finally {
      setProbingProviderId(null);
    }
  }

  async function handleToggleProviderStatus(p: AdminModelProviderDto, removeFromBackupChains = false) {
    const nextStatus = p.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    try {
      await adminModelGatewayApi.updateProvider(p.id, {
        status: nextStatus,
        ...(removeFromBackupChains ? { removeFromBackupChains: true } : {}),
      });
      toast.success(nextStatus === 'ACTIVE' ? `已启用厂商「${p.displayName}」` : `已停用厂商「${p.displayName}」`);
      notifyMutated();
    } catch (err) {
      const guard = extractAssetImpactError(err, `无法停用厂商「${p.displayName}」`, async () => {
        await handleToggleProviderStatus(p, true);
      });
      if (guard) {
        setImpactGuard(guard);
        return;
      }
      toast.error(err instanceof Error ? err.message : '更新厂商状态失败');
    }
  }

  async function handleDeleteProvider(p: AdminModelProviderDto, removeFromBackupChains = false) {
    try {
      await adminModelGatewayApi.deleteProvider(p.id, { removeFromBackupChains });
      toast.success(`已删除厂商「${p.displayName}」`);
      notifyMutated();
    } catch (err) {
      const guard = extractAssetImpactError(err, `无法删除厂商「${p.displayName}」`, async () => {
        await handleDeleteProvider(p, true);
      });
      if (guard) {
        setImpactGuard(guard);
        return;
      }
      toast.error(err instanceof Error ? err.message : '删除厂商失败');
    }
  }

  async function handleToggleModelStatus(m: AdminModelAssetDto, removeFromBackupChains = false) {
    const nextStatus = m.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    try {
      await adminModelGatewayApi.updateModel(m.id, {
        status: nextStatus,
        ...(removeFromBackupChains ? { removeFromBackupChains: true } : {}),
      });
      toast.success(nextStatus === 'ACTIVE' ? `已启用模型「${m.displayName}」` : `已停用模型「${m.displayName}」`);
      notifyMutated();
    } catch (err) {
      const guard = extractAssetImpactError(err, '无法停用该模型', async () => {
        await handleToggleModelStatus(m, true);
      });
      if (guard) {
        setImpactGuard(guard);
        return;
      }
      toast.error(err instanceof Error ? err.message : '更新模型状态失败');
    }
  }

  async function handleDeleteModel(m: AdminModelAssetDto, removeFromBackupChains = false) {
    try {
      await adminModelGatewayApi.deleteModel(m.id, { removeFromBackupChains });
      toast.success(`已删除模型「${m.displayName}」（历史计价规则已保留）`);
      notifyMutated();
    } catch (err) {
      const guard = extractAssetImpactError(err, '无法删除该模型', async () => {
        await handleDeleteModel(m, true);
      });
      if (guard) {
        setImpactGuard(guard);
        return;
      }
      toast.error(err instanceof Error ? err.message : '删除模型失败');
    }
  }

  async function handleConfirmDelete() {
    if (!confirmDelete || deleting) return;
    setDeleting(true);
    try {
      if (confirmDelete.kind === 'provider') {
        await handleDeleteProvider(confirmDelete.target);
      } else {
        await handleDeleteModel(confirmDelete.target);
      }
      setConfirmDelete(null);
    } finally {
      setDeleting(false);
    }
  }

  async function handleOpenPricing(model: AdminModelAssetDto) {
    setPricingPresetModel(model);
    if (model.meterStatus === 'UNPRICED') {
      setEditingMeter(null);
      setPricingDrawerOpen(true);
      return;
    }
    try {
      const list = await adminBillingApi.listMeters({ page: 1, pageSize: 20, keyword: model.modelKey });
      const found = list.items.find((x) => x.meterKey === model.modelKey) ?? null;
      setEditingMeter(found);
      setPricingDrawerOpen(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载计价规则失败');
    }
  }

  const visibleProviders = onlyUnhealthy
    ? providers.filter((p) => p.status === 'ACTIVE' && p.lastProbeStatus !== 'OK')
    : providers;

  const visibleModels = models.filter((m) => {
    if (providerFilter !== 'all' && m.providerId !== providerFilter) return false;
    if (modelTypeFilter !== 'all' && m.modelType !== modelTypeFilter) return false;
    if (pricingFilter === 'unpriced' && (m.meterStatus === 'ACTIVE' || m.modelType === 'realtime_voice')) {
      return false;
    }
    return true;
  });

  function toggleProviderExpanded(providerId: string) {
    setExpandedProviderIds((prev) => ({ ...prev, [providerId]: !prev[providerId] }));
  }

  function jumpToProviderModels(providerId: string, onlyUnpriced = false) {
    setProviderFilter(providerId);
    setModelTypeFilter('all');
    setPricingFilter(onlyUnpriced ? 'unpriced' : 'all');
    setSubTab('models');
  }

  const modelColumns: DataTableColumn<AdminModelAssetDto>[] = [
    {
      key: 'name',
      header: '模型名称与标识',
      sticky: 'left',
      cell: (r) => (
        <div className="min-w-44 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Text size="body" weight="semibold">
              {r.displayName}
            </Text>
            <Tag tone="wathet">{MODEL_TYPE_LABELS[r.modelType]}</Tag>
          </div>
          <Text as="div" size="label" tone="muted" mono>
            {r.modelKey}
          </Text>
        </div>
      ),
    },
    {
      key: 'provider',
      header: '所属厂商',
      cell: (r) => (
        <div className="space-y-0.5">
          <Text size="body">{r.providerName}</Text>
          <Text as="div" size="label" tone="muted" mono>
            {r.protocol}
          </Text>
        </div>
      ),
    },
    {
      key: 'capabilities',
      header: '能力与思考模式',
      cell: (r) => (
        <div className="flex max-w-72 flex-wrap items-center gap-1">
          {r.modelType === 'llm' ? (
            <Tag tone="blue">{THINKING_MODE_LABELS[r.thinkingMode]}</Tag>
          ) : null}
          {r.capabilities.map((c) => (
            <Tag key={c} tone="gray">
              {MODEL_CAPABILITY_LABELS[c] ?? c}
            </Tag>
          ))}
        </div>
      ),
    },
    {
      key: 'source',
      header: '元数据来源',
      cell: (r) => (
        <div className="flex flex-wrap items-center gap-1">
          <Tag tone={r.capabilitySource === 'probed' ? 'green' : r.capabilitySource === 'manual' ? 'blue' : 'gray'}>
            {CAPABILITY_SOURCE_LABELS[r.capabilitySource]}
          </Tag>
          {r.lockedFields.length > 0 ? <Tag tone="orange">人工锁定</Tag> : null}
        </div>
      ),
    },
    {
      key: 'spec',
      header: '规格',
      cell: (r) => (
        <Text size="label" tone="muted" className="tabular-nums">
          {formatModelSpecSummary(r)}
        </Text>
      ),
    },
    {
      key: 'pricing',
      header: '计价状态',
      cell: (r) => (
        <div className="space-y-0.5">
          {r.modelType === 'realtime_voice' ? (
            <Tag tone="gray">预留</Tag>
          ) : r.meterStatus === 'ACTIVE' ? (
            <div className="space-y-0.5">
              <StatusBadge tone="green">已生效</StatusBadge>
              <Text as="div" size="label" tone="muted" className="tabular-nums">
                {r.meterMode === 'LLM_TOKEN'
                  ? `入 ¥${microsToYuanString(r.inputUncachedPricePerMillionMicros ?? 0)} / 出 ¥${microsToYuanString(r.outputPricePerMillionMicros ?? 0)}`
                  : r.pointsPerUnit !== null
                    ? `${r.pointsPerUnit} 点 / ${r.unitName ?? '次'}`
                    : '平台承担'}
              </Text>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <StatusBadge tone="orange">待配价</StatusBadge>
              {canManagePricing ? (
                <Button variant="text" size="sm" onClick={() => void handleOpenPricing(r)}>
                  去配价
                </Button>
              ) : null}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'status',
      header: '状态',
      cell: (r) => (
        <StatusBadge tone={r.status === 'ACTIVE' ? 'green' : 'gray'}>
          {r.status === 'ACTIVE' ? '启用' : '已停用'}
        </StatusBadge>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <div className="flex flex-wrap items-center gap-1">
          {r.modelType !== 'realtime_voice' ? (
            <Button
              variant="text"
              size="sm"
              onClick={() =>
                onOpenPlayground({ mode: 'model', modelKey: r.modelKey }, r.displayName, r.modelType, r.configJson)
              }
            >
              试跑
            </Button>
          ) : null}
          {canManage ? (
            <Button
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
          {canManagePricing && r.meterStatus === 'ACTIVE' ? (
            <Button variant="text" size="sm" onClick={() => void handleOpenPricing(r)}>
              改价
            </Button>
          ) : null}
          {canManage ? (
            <Button
              variant={r.status === 'ACTIVE' ? 'danger-outline' : 'text'}
              size="sm"
              onClick={() => void handleToggleModelStatus(r)}
            >
              {r.status === 'ACTIVE' ? '停用' : '启用'}
            </Button>
          ) : null}
          {canManage ? (
            <Button
              variant="danger-outline"
              size="sm"
              onClick={() => setConfirmDelete({ kind: 'model', target: r })}
            >
              删除
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label="渠道与模型视图切换"
          value={subTab}
          onValueChange={(v: string) => setSubTab(v as 'providers' | 'models')}
          options={[
            { value: 'providers', label: `厂商账号 (${providers.length})` },
            { value: 'models', label: `全部模型 (${models.length})` },
          ]}
        />
        <div className="flex items-center gap-2">
          {subTab === 'providers' && onlyUnhealthy ? (
            <Button variant="text" size="sm" onClick={() => setOnlyUnhealthy(false)}>
              查看全部厂商
            </Button>
          ) : null}
          {canManage && subTab === 'models' ? (
            <Button
              variant="primary"
              disabled={providers.length === 0}
              onClick={() => {
                setEditingModel(null);
                setDefaultModelProviderId(providers[0]?.id);
                setModelDrawerOpen(true);
              }}
            >
              手动新增模型
            </Button>
          ) : null}
          {canManage && subTab === 'providers' ? (
            <Button
              variant="primary"
              onClick={() => {
                setEditingProvider(null);
                setProviderDrawerOpen(true);
              }}
            >
              接入厂商账号
            </Button>
          ) : null}
        </div>
      </div>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      {subTab === 'providers' ? (
        visibleProviders.length === 0 && !loading ? (
          <EmptyState
            title="尚未接入模型厂商账号"
            description="内置厂商只需录入一次主 API Key，即可统一发现与管理该厂商旗下全模态模型。"
            action={
              canManage ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    setEditingProvider(null);
                    setProviderDrawerOpen(true);
                  }}
                >
                  接入第一个厂商账号
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {visibleProviders.map((p) => {
              const domainEntries = Object.entries(p.modelCountByType ?? {}) as Array<[ModelType, number]>;
              const providerModels = models.filter((m) => m.providerId === p.id);
              const isExpanded = Boolean(expandedProviderIds[p.id]);
              return (
                <Card key={p.id}>
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Text size="section" weight="semibold">
                            {p.displayName}
                          </Text>
                          <Tag tone="wathet">{MODEL_PROVIDER_PRESET_LABELS[p.preset]}</Tag>
                          {p.status === 'DISABLED' ? <StatusBadge tone="gray">已停用</StatusBadge> : null}
                        </div>
                        <Text as="div" size="label" tone="muted" mono>
                          {p.providerCode} · {p.apiKeyMask}
                        </Text>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {p.hasCapabilityOverrides ? <Tag tone="blue">含局部覆写</Tag> : null}
                        {p.lastProbeStatus === 'OK' ? (
                          <StatusBadge tone="green">
                            连接正常{p.lastProbeLatencyMs !== null ? ` · ${p.lastProbeLatencyMs} ms` : ''}
                          </StatusBadge>
                        ) : p.lastProbeStatus === 'FAILED' ? (
                          <StatusBadge tone="red">探活异常</StatusBadge>
                        ) : (
                          <StatusBadge tone="orange">未探活</StatusBadge>
                        )}
                      </div>
                    </div>

                    <Surface tone="subtle" border="hairline" radius="md" padding="sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {domainEntries.length > 0 ? (
                            domainEntries.map(([t, count]) => (
                              <Tag key={t} tone="gray">
                                {MODEL_TYPE_LABELS[t]} {count}
                              </Tag>
                            ))
                          ) : (
                            <Text size="label" tone="muted">
                              尚未挂载模型，点击下方「发现模型」一键挂载
                            </Text>
                          )}
                        </div>
                        {(p.unpricedModelCount ?? 0) > 0 ? (
                          <Button
                            variant="text"
                            size="sm"
                            onClick={() => jumpToProviderModels(p.id, true)}
                          >
                            {p.unpricedModelCount} 个待配价
                          </Button>
                        ) : null}
                      </div>
                    </Surface>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-1">
                        {providerModels.length > 0 ? (
                          <Button
                            variant="text"
                            size="sm"
                            aria-expanded={isExpanded}
                            onClick={() => toggleProviderExpanded(p.id)}
                          >
                            {isExpanded ? `收起模型 (${providerModels.length})` : `管理模型 (${providerModels.length})`}
                          </Button>
                        ) : null}
                        <Button variant="text" size="sm" onClick={() => setDiscoveryProvider(p)}>
                          发现模型
                        </Button>
                        {canManage ? (
                          <Button
                            variant="text"
                            size="sm"
                            onClick={() => {
                              setEditingProvider(p);
                              setProviderDrawerOpen(true);
                            }}
                          >
                            编辑配置
                          </Button>
                        ) : null}
                        {canManage ? (
                          <Button
                            variant="text"
                            size="sm"
                            loading={probingProviderId === p.id}
                            onClick={() => void handleProbeProvider(p)}
                          >
                            探活
                          </Button>
                        ) : null}
                      </div>
                      {canManage ? (
                        <div className="flex items-center gap-1.5">
                          <Button
                            variant={p.status === 'ACTIVE' ? 'danger-outline' : 'text'}
                            size="sm"
                            onClick={() => void handleToggleProviderStatus(p)}
                          >
                            {p.status === 'ACTIVE' ? '停用' : '启用'}
                          </Button>
                          <Button
                            variant="danger-outline"
                            size="sm"
                            onClick={() => setConfirmDelete({ kind: 'provider', target: p })}
                          >
                            删除
                          </Button>
                        </div>
                      ) : null}
                    </div>

                    {isExpanded && providerModels.length > 0 ? (
                      <div className="space-y-2 pt-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Text size="label" tone="muted">
                            已挂载模型（{providerModels.length}）
                          </Text>
                          <div className="flex items-center gap-1">
                            {canManage ? (
                              <Button
                                variant="text"
                                size="sm"
                                onClick={() => {
                                  setEditingModel(null);
                                  setDefaultModelProviderId(p.id);
                                  setModelDrawerOpen(true);
                                }}
                              >
                                手动新增
                              </Button>
                            ) : null}
                            <Button
                              variant="text"
                              size="sm"
                              onClick={() => jumpToProviderModels(p.id, false)}
                            >
                              在全部模型表查看
                            </Button>
                          </div>
                        </div>
                        <div className="space-y-1.5">
                          {providerModels.map((m) => (
                            <Surface key={m.id} tone="subtle" border="hairline" radius="sm" padding="sm">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Text size="label" weight="semibold">
                                      {m.displayName}
                                    </Text>
                                    <Tag tone="wathet">{MODEL_TYPE_LABELS[m.modelType]}</Tag>
                                    <StatusBadge tone={m.status === 'ACTIVE' ? 'green' : 'gray'}>
                                      {m.status === 'ACTIVE' ? '启用' : '已停用'}
                                    </StatusBadge>
                                    {m.modelType !== 'realtime_voice' && m.meterStatus !== 'ACTIVE' ? (
                                      <StatusBadge tone="orange">待配价</StatusBadge>
                                    ) : null}
                                  </div>
                                  <Text as="div" size="label" tone="muted" mono>
                                    {m.modelKey} · {formatModelSpecSummary(m)}
                                  </Text>
                                </div>
                                <div className="flex shrink-0 flex-wrap items-center gap-1">
                                  {m.modelType !== 'realtime_voice' ? (
                                    <Button
                                      variant="text"
                                      size="sm"
                                      onClick={() =>
                                        onOpenPlayground(
                                          { mode: 'model', modelKey: m.modelKey },
                                          m.displayName,
                                          m.modelType,
                                          m.configJson,
                                        )
                                      }
                                    >
                                      试跑
                                    </Button>
                                  ) : null}
                                  {canManagePricing && m.modelType !== 'realtime_voice' ? (
                                    <Button variant="text" size="sm" onClick={() => void handleOpenPricing(m)}>
                                      {m.meterStatus === 'ACTIVE' ? '改价' : '去配价'}
                                    </Button>
                                  ) : null}
                                  {canManage ? (
                                    <Button
                                      variant="text"
                                      size="sm"
                                      onClick={() => {
                                        setEditingModel(m);
                                        setModelDrawerOpen(true);
                                      }}
                                    >
                                      编辑
                                    </Button>
                                  ) : null}
                                  {canManage ? (
                                    <Button
                                      variant={m.status === 'ACTIVE' ? 'danger-outline' : 'text'}
                                      size="sm"
                                      onClick={() => void handleToggleModelStatus(m)}
                                    >
                                      {m.status === 'ACTIVE' ? '停用' : '启用'}
                                    </Button>
                                  ) : null}
                                  {canManage ? (
                                    <Button
                                      variant="danger-outline"
                                      size="sm"
                                      onClick={() => setConfirmDelete({ kind: 'model', target: m })}
                                    >
                                      删除
                                    </Button>
                                  ) : null}
                                </div>
                              </div>
                            </Surface>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </Card>
              );
            })}
          </div>
        )
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-48">
                <SelectInput
                  aria-label="按厂商筛选模型"
                  value={providerFilter}
                  onValueChange={setProviderFilter}
                  options={[
                    { value: 'all', label: `全部厂商 (${providers.length})` },
                    ...providers.map((p) => ({
                      value: p.id,
                      label: `${p.displayName} (${p.modelCount})`,
                    })),
                  ]}
                />
              </div>
              <SegmentedControl
                aria-label="按计价状态筛选模型"
                value={pricingFilter}
                onValueChange={(v: string) => setPricingFilter(v as 'all' | 'unpriced')}
                options={[
                  { value: 'all', label: '全部状态' },
                  { value: 'unpriced', label: '仅看待配价' },
                ]}
              />
            </div>
            <SegmentedControl
              aria-label="按能力域筛选模型"
              value={modelTypeFilter}
              onValueChange={setModelTypeFilter}
              options={[
                { value: 'all', label: '全部类型' },
                ...MODEL_TYPES.filter((t) => t !== 'realtime_voice').map((t) => ({
                  value: t,
                  label: MODEL_TYPE_LABELS[t],
                })),
              ]}
            />
          </div>

          <DataTable
            label="已挂载模型列表"
            loading={loading}
            rows={visibleModels}
            columns={modelColumns}
            getRowKey={(r) => r.id}
            emptyText="暂无已挂载模型。请先在「厂商账号」卡片中点击「发现模型」一键挂载，或手动新增模型。"
          />
        </div>
      )}

      <UnifiedProviderFormDrawer
        open={providerDrawerOpen}
        onOpenChange={setProviderDrawerOpen}
        catalog={catalog}
        editingProvider={editingProvider}
        onSaved={(saved, isCreate) => {
          notifyMutated();
          if (isCreate) setDiscoveryProvider(saved);
        }}
        onImpactGuard={setImpactGuard}
      />

      <ModelDiscoveryDrawer
        open={Boolean(discoveryProvider)}
        onOpenChange={(open) => {
          if (!open) setDiscoveryProvider(null);
        }}
        provider={discoveryProvider}
        canManageGateway={canManage}
        canManagePricing={canManagePricing}
        onImported={notifyMutated}
        onOpenManualCreate={(prv) => {
          setEditingModel(null);
          setDefaultModelProviderId(prv.id);
          setModelDrawerOpen(true);
        }}
        onGoToProfile={(profileKey) => onGoToProfiles?.(profileKey)}
      />

      <ModelAssetFormDrawer
        open={modelDrawerOpen}
        onOpenChange={setModelDrawerOpen}
        providers={providers}
        catalog={catalog}
        defaultProviderId={defaultModelProviderId}
        editingModel={editingModel}
        onSaved={notifyMutated}
        onImpactGuard={setImpactGuard}
      />

      <PricingMeterFormDrawer
        open={pricingDrawerOpen}
        onOpenChange={setPricingDrawerOpen}
        editingMeter={editingMeter}
        lockedModel={
          pricingPresetModel
            ? {
                modelKey: pricingPresetModel.modelKey,
                displayName: pricingPresetModel.displayName,
                modelType: pricingPresetModel.modelType,
                protocol: pricingPresetModel.protocol,
              }
            : null
        }
        activateImmediately
        onSaved={notifyMutated}
      />

      <AssetImpactGuardModal
        state={impactGuard}
        onClose={() => setImpactGuard(null)}
        onJumpToProfile={(profileKey) => onGoToProfiles?.(profileKey)}
      />

      <AlertDialog
        open={Boolean(confirmDelete)}
        onOpenChange={(open) => {
          if (!open && !deleting) setConfirmDelete(null);
        }}
        tone="danger"
        loading={deleting}
        title={
          confirmDelete?.kind === 'provider'
            ? `确认删除厂商「${confirmDelete.target.displayName}」？`
            : confirmDelete?.kind === 'model'
              ? `确认删除模型「${confirmDelete.target.displayName}」？`
              : ''
        }
        description={
          confirmDelete?.kind === 'provider'
            ? `删除后将同步移除该厂商账号及其名下已挂载的 ${confirmDelete.target.modelCount} 个模型，历史计价规则将保留。若旗下模型正被启用中的路由策略引用，将先弹出影响分析。`
            : '删除后该模型将从可用模型列表中移除，历史计价规则将保留。若该模型正被启用中的路由策略引用，将先弹出影响分析。'
        }
        confirmLabel={confirmDelete?.kind === 'provider' ? '确认删除厂商' : '确认删除模型'}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
