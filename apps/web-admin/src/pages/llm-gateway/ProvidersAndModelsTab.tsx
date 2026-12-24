import { useCallback, useEffect, useRef, useState } from 'react';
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
  DataTable,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  InlineCallout,
  Modal,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Tag,
  Text,
  TextInput,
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
import { PricingMeterFormModal } from '../../components/pricing/PricingMeterFormModal';
import {
  AssetImpactGuardModal,
  extractAssetImpactError,
  type AssetImpactGuardState,
} from './AssetImpactGuardModal';
import { PricingFeedback, ProviderProbeFeedback } from './GatewayFeedback';
import { ModelAssetFormModal } from './ModelAssetFormModal';
import { ModelDiscoveryModal } from './ModelDiscoveryModal';
import { UnifiedProviderFormModal } from './UnifiedProviderFormModal';

export interface ProvidersAndModelsTabProps {
  readonly initialSubTab?: 'providers' | 'models';
  readonly initialPricingFilter?: 'all' | 'unpriced';
  readonly initialDriftOnly?: boolean;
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

/** UI-01：统一厂商渠道卡片网格 + 全模态模型资产表（含四层发现弹窗、原位配价与反向保护双路径弹窗） */
export function ProvidersAndModelsTab({
  initialSubTab,
  initialPricingFilter,
  initialDriftOnly,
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
  const [pricingFilter, setPricingFilter] = useState<'all' | 'unpriced' | 'priced'>(
    initialPricingFilter ?? 'all',
  );
  const [driftOnly, setDriftOnly] = useState(Boolean(initialDriftOnly));
  const [sweepingDrift, setSweepingDrift] = useState(false);
  const [modelTypeFilter, setModelTypeFilter] = useState<string>('all');
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [modelKeyword, setModelKeyword] = useState('');
  const [manageModelsProviderId, setManageModelsProviderId] = useState<string | null>(null);
  const [manageModelsKeyword, setManageModelsKeyword] = useState('');
  const [manageModelsPricing, setManageModelsPricing] = useState<'all' | 'unpriced' | 'priced'>('all');
  const [onlyUnhealthy, setOnlyUnhealthy] = useState(Boolean(focusUnhealthyProviders));

  const [catalog, setCatalog] = useState<UnifiedVendorCatalogDto | null>(null);
  const [providers, setProviders] = useState<AdminModelProviderDto[]>([]);
  const [models, setModels] = useState<AdminModelAssetDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [providerModalOpen, setProviderModalOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<AdminModelProviderDto | null>(null);
  const [probes, setProbes] = useState<Record<string, { busy?: boolean; reason?: string }>>({});
  const [savedId, setSavedId] = useState<string | null>(null);

  const [discoveryProvider, setDiscoveryProvider] = useState<AdminModelProviderDto | null>(null);
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [editingModel, setEditingModel] = useState<AdminModelAssetDto | null>(null);
  const [defaultModelProviderId, setDefaultModelProviderId] = useState<string | undefined>();

  const [pricingModalOpen, setPricingModalOpen] = useState(false);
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
    setSavedId(null);
    if (initialPricingFilter === 'unpriced' || initialDriftOnly) {
      setProviderFilter('all');
      setModelTypeFilter('all');
      setModelKeyword('');
    }
    if (initialSubTab) setSubTab(initialSubTab);
    if (initialPricingFilter) setPricingFilter(initialPricingFilter);
    setDriftOnly(Boolean(initialDriftOnly));
    setOnlyUnhealthy(Boolean(focusUnhealthyProviders));
  }, [focusSeq, initialSubTab, initialPricingFilter, initialDriftOnly, focusUnhealthyProviders]);

  // 并发探活后可能触发多次刷新，只采用最后一次请求的列表。
  const revision = useRef(0);
  const loadAll = useCallback(async () => {
    const current = ++revision.current;
    setLoading(true);
    setError(null);
    try {
      const [catRes, prvRes, modRes] = await Promise.all([
        adminModelGatewayApi.getVendorCatalog(),
        adminModelGatewayApi.listProviders(),
        adminModelGatewayApi.listModels(),
      ]);
      if (current !== revision.current) return;
      setCatalog(catRes);
      setProviders(prvRes);
      setModels(modRes);
    } catch (err) {
      if (current !== revision.current) return;
      setError(err instanceof Error ? err.message : '加载渠道与模型失败');
    } finally {
      if (current === revision.current) setLoading(false);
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
    const update = (reason?: string) => setProbes((prev) => ({ ...prev, [p.id]: { reason } }));
    setProbes((prev) => ({ ...prev, [p.id]: { busy: true } }));
    try {
      const res = await adminModelGatewayApi.probeProvider(p.id);
      update(res.ok ? undefined : res.errorReason || '探活失败');
      if (res.ok) {
        toast.success(`「${p.displayName}」探活成功（${res.latencyMs} ms）`);
      } else {
        toast.error(res.errorReason ?? '探活失败');
      }
      notifyMutated();
    } catch (err) {
      update(err instanceof Error ? err.message : '探活请求失败，请重试');
    }
  }

  async function handleSweepDrift(providerId?: string) {
    if (sweepingDrift) return;
    setSweepingDrift(true);
    try {
      const res = await adminModelGatewayApi.sweepModelDrifts(providerId);
      toast.success(
        `巡检完成：扫描 ${res.scannedProviders} 家、跳过 ${res.skippedProviders} 家、失败 ${res.failedProviders} 家；发现下线 ${res.missingCount} 个、能力差异 ${res.capabilityDriftCount} 个`,
      );
      notifyMutated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '上游模型漂移巡检失败');
    } finally {
      setSweepingDrift(false);
    }
  }

  async function handleIgnoreDrift(m: AdminModelAssetDto) {
    try {
      await adminModelGatewayApi.ignoreModelDrift(m.id);
      toast.success(`已忽略「${m.displayName}」当前漂移提醒，后续有新变化将重新提示`);
      notifyMutated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '忽略漂移失败');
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
      }, '删除');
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
      }, '删除');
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
      setPricingModalOpen(true);
      return;
    }
    try {
      const list = await adminBillingApi.listMeters({ page: 1, pageSize: 20, keyword: model.modelKey });
      const found = list.items.find((x) => x.meterKey === model.modelKey) ?? null;
      if (!found) {
        toast.error('未找到当前计价规则，请刷新模型列表后重试');
        return;
      }
      setEditingMeter(found);
      setPricingModalOpen(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载计价规则失败');
    }
  }

  const visibleProviders = onlyUnhealthy
    ? providers.filter((p) => p.status === 'ACTIVE' && p.lastProbeStatus !== 'OK')
    : providers;

  const activeDriftModelsCount = models.filter(
    (m) => m.status === 'ACTIVE' && m.driftStatus && m.driftStatus !== 'NORMAL' && !m.isDriftIgnored,
  ).length;

  const latestDriftCheckedAt = providers
    .map((p) => p.lastDriftCheckedAt)
    .filter((v): v is string => Boolean(v))
    .sort()
    .at(-1);

  const visibleModels = models.filter((m) => {
    if (providerFilter !== 'all' && m.providerId !== providerFilter) return false;
    if (modelTypeFilter !== 'all' && m.modelType !== modelTypeFilter) return false;
    if (driftOnly) {
      if (!m.driftStatus || m.driftStatus === 'NORMAL' || m.isDriftIgnored) return false;
    }
    if (pricingFilter === 'unpriced' && (m.meterStatus === 'ACTIVE' || m.modelType === 'realtime_voice')) {
      return false;
    }
    if (pricingFilter === 'priced' && m.meterStatus !== 'ACTIVE') return false;
    const kw = modelKeyword.trim().toLowerCase();
    if (kw && !`${m.displayName} ${m.modelKey}`.toLowerCase().includes(kw)) return false;
    return true;
  });

  const managingProvider = manageModelsProviderId
    ? (providers.find((p) => p.id === manageModelsProviderId) ?? null)
    : null;
  const managingProviderModels = manageModelsProviderId
    ? models.filter((m) => {
        if (m.providerId !== manageModelsProviderId) return false;
        if (manageModelsPricing === 'unpriced' && (m.meterStatus === 'ACTIVE' || m.modelType === 'realtime_voice')) {
          return false;
        }
        if (manageModelsPricing === 'priced' && m.meterStatus !== 'ACTIVE') return false;
        const kw = manageModelsKeyword.trim().toLowerCase();
        if (!kw) return true;
        return `${m.displayName} ${m.modelKey}`.toLowerCase().includes(kw);
      })
    : [];

  function jumpToProviderModels(providerId: string, onlyUnpriced = false) {
    setSavedId(null);
    setManageModelsProviderId(null);
    setManageModelsKeyword('');
    setManageModelsPricing('all');
    setModelKeyword('');
    setProviderFilter(providerId);
    setModelTypeFilter('all');
    setPricingFilter(onlyUnpriced ? 'unpriced' : 'all');
    setSubTab('models');
  }

  useEffect(() => {
    setSavedId(null);
  }, [subTab, providerFilter, pricingFilter, modelTypeFilter, modelKeyword, manageModelsKeyword, manageModelsPricing]);

  const saved = models.find((m) => m.id === savedId);
  const feedback = saved && canManagePricing && !loading && !error ? (
    <PricingFeedback
      saved={saved}
      rows={managingProvider ? managingProviderModels : visibleModels}
      onOpen={(m) => void handleOpenPricing(m)}
      onDismiss={() => setSavedId(null)}
    />
  ) : null;

  /** 「管理模型」弹窗精简列：名称/能力规格/计价/状态/操作（对齐 gateway-pricing manageModels） */
  const manageModelColumns: DataTableColumn<AdminModelAssetDto>[] = [
    {
      key: 'name',
      header: '模型名称 / 标识',
      sticky: 'left',
      cell: (r) => (
        <div className="min-w-40 space-y-0.5">
          <Text size="body" weight="semibold">{r.displayName}</Text>
          <Text as="div" size="label" tone="muted" mono>{r.modelKey}</Text>
        </div>
      ),
    },
    {
      key: 'capability',
      header: '能力及规格',
      cell: (r) => (
        <div className="space-y-0.5">
          <Text size="body">{MODEL_TYPE_LABELS[r.modelType]}</Text>
          <Text as="div" size="label" tone="muted" className="tabular-nums">{formatModelSpecSummary(r)}</Text>
        </div>
      ),
    },
    {
      key: 'pricing',
      header: '计价',
      cell: (r) => (
        r.modelType === 'realtime_voice' ? (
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
          <StatusBadge tone="orange">待配价</StatusBadge>
        )
      ),
    },
    {
      key: 'drift',
      header: '上游状态',
      cell: (r) => {
        if (!r.driftStatus || r.driftStatus === 'NORMAL') {
          return <Text size="label" tone="muted">正常</Text>;
        }
        if (r.isDriftIgnored) {
          return <Tag tone="gray" size="sm">已忽略漂移</Tag>;
        }
        return r.driftStatus === 'UPSTREAM_MISSING' ? (
          <StatusBadge tone="orange">上游已下线</StatusBadge>
        ) : (
          <Tag tone="blue" size="sm">能力待核对</Tag>
        );
      },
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
                setModelModalOpen(true);
              }}
            >
              编辑
            </Button>
          ) : null}
          {canManagePricing && r.modelType !== 'realtime_voice' ? (
            <Button variant="secondary" size="sm" onClick={() => void handleOpenPricing(r)}>
              {r.meterStatus === 'ACTIVE' ? '改价' : '去配价'}
            </Button>
          ) : null}
          {canManage ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="secondary" size="sm">
                  更多 ⋯
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void handleToggleModelStatus(r)}>
                  {r.status === 'ACTIVE' ? '停用' : '启用'}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  tone="danger"
                  onSelect={() => setConfirmDelete({ kind: 'model', target: r })}
                >
                  删除
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      ),
    },
  ];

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
            <StatusBadge tone="orange">待配价</StatusBadge>
          )}
        </div>
      ),
    },
    {
      key: 'drift',
      header: '上游状态',
      cell: (r) => {
        if (!r.driftStatus || r.driftStatus === 'NORMAL') {
          return <Text size="label" tone="muted">正常</Text>;
        }
        if (r.isDriftIgnored) {
          return <Tag tone="gray" size="sm">已忽略漂移</Tag>;
        }
        return r.driftStatus === 'UPSTREAM_MISSING' ? (
          <StatusBadge tone="orange">上游已下线</StatusBadge>
        ) : (
          <Tag tone="blue" size="sm">能力待核对</Tag>
        );
      },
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
        <div className="flex flex-nowrap items-center gap-1">
          {r.modelType !== 'realtime_voice' ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() =>
                onOpenPlayground(
                  { mode: 'model', modelKey: r.modelKey },
                  r.displayName,
                  r.modelType,
                  r.configJson,
                )
              }
            >
              试跑
            </Button>
          ) : null}
          {canManage ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => {
                setEditingModel(r);
                setModelModalOpen(true);
              }}
            >
              {r.driftStatus === 'CAPABILITY_DRIFT' && !r.isDriftIgnored ? '核对并编辑' : '编辑'}
            </Button>
          ) : null}
          {canManage && r.driftStatus && r.driftStatus !== 'NORMAL' && !r.isDriftIgnored ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => void handleIgnoreDrift(r)}
            >
              忽略漂移
            </Button>
          ) : null}
          {canManagePricing && r.modelType !== 'realtime_voice' ? (
            <Button type="button" variant={r.meterStatus === 'ACTIVE' ? 'text' : 'secondary'} size="sm" onClick={() => void handleOpenPricing(r)}>
              {r.meterStatus === 'ACTIVE' ? '改价' : '去配价'}
            </Button>
          ) : null}
          {canManage ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="secondary" size="sm">
                  更多 ⋯
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void handleToggleModelStatus(r)}>
                  {r.status === 'ACTIVE' ? '停用' : '启用'}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  tone="danger"
                  onSelect={() => setConfirmDelete({ kind: 'model', target: r })}
                >
                  删除
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Text size="label" tone="muted">
              只读
            </Text>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="gw-stage">
      <div className="gw-tools">
        <SegmentedControl
          aria-label="渠道与模型视图切换"
          value={subTab}
          onValueChange={(v: string) => setSubTab(v as 'providers' | 'models')}
          options={[
            { value: 'providers', label: '厂商账号' },
            { value: 'models', label: '全部模型' },
          ]}
        />
        <div className="gw-tools-grow">
          {subTab === 'providers' && onlyUnhealthy ? (
            <Button variant="text" size="sm" onClick={() => setOnlyUnhealthy(false)}>
              查看全部厂商
            </Button>
          ) : null}
          {canManage && subTab === 'models' ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={providers.length === 0}
              onClick={() => {
                setEditingModel(null);
                setDefaultModelProviderId(providers[0]?.id);
                setModelModalOpen(true);
              }}
            >
              手动新增模型
            </Button>
          ) : null}
          {canManage && subTab === 'providers' ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => {
                setEditingProvider(null);
                setProviderModalOpen(true);
              }}
            >
              ＋ 接入厂商账号
            </Button>
          ) : null}
        </div>
      </div>

      {error ? (
        <InlineCallout tone="error">
          {error}
          <Button variant="text" size="sm" onClick={() => void loadAll()}>重新加载</Button>
        </InlineCallout>
      ) : null}

      {subTab === 'providers' ? (
        visibleProviders.length === 0 && !loading && !error ? (
          onlyUnhealthy ? (
            <section className="gw-panel" role="status">当前没有需要检查的厂商账号</section>
          ) : <section className="gw-panel">
            <div className="gw-zero">
              尚未接入模型厂商账号
              {canManage ? (
                <div className="gw-zero-actions">
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => {
                      setEditingProvider(null);
                      setProviderModalOpen(true);
                    }}
                  >
                    接入第一个厂商账号
                  </Button>
                </div>
              ) : null}
            </div>
          </section>
        ) : (
          <div className="gw-provider-cards">
            {visibleProviders.map((p) => {
              const domainEntries = Object.entries(p.modelCountByType ?? {}) as Array<[ModelType, number]>;
              const providerModelsCount = models.filter((m) => m.providerId === p.id).length;
              const brandGlyph = Array.from(p.displayName)[0] ?? '厂';
              return (
                <article key={p.id} className="gw-provider-card">
                  <div className="gw-provider-card-head">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <span className="gw-provider-brand" aria-hidden="true">
                        {brandGlyph}
                      </span>
                      <div className="min-w-0 space-y-0.5">
                        <Text as="div" size="section" weight="semibold">
                          {p.displayName}
                        </Text>
                        <Text as="div" size="label" tone="muted" mono>
                          {p.providerCode}
                          {p.hasCapabilityOverrides ? ' · 含局部覆写' : ''}
                        </Text>
                      </div>
                    </div>
                    {p.status === 'DISABLED' ? (
                      <StatusBadge tone="gray">已停用</StatusBadge>
                    ) : p.lastProbeStatus === 'OK' ? (
                      <StatusBadge tone="green">连接正常</StatusBadge>
                    ) : p.lastProbeStatus === 'FAILED' ? (
                      <StatusBadge tone="orange">探活异常</StatusBadge>
                    ) : (
                      <StatusBadge tone="gray">未探活</StatusBadge>
                    )}
                  </div>

                  <div className="gw-provider-channels">
                    {domainEntries.length > 0 ? (
                      domainEntries.map(([t]) => (
                        <Tag key={t} tone="blue">
                          {MODEL_TYPE_LABELS[t]}
                        </Tag>
                      ))
                    ) : (
                      <Text size="label" tone="muted">
                        尚未挂载模型
                      </Text>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Text weight="semibold">{providerModelsCount} 个模型</Text>
                    {(p.unpricedModelCount ?? 0) > 0 ? (
                      <Button
                        type="button"
                        variant="text"
                        size="sm"
                        onClick={() => jumpToProviderModels(p.id, true)}
                      >
                        {p.unpricedModelCount} 个待配价
                      </Button>
                    ) : (
                      <Text size="label" tone="muted">
                        计价已生效
                      </Text>
                    )}
                  </div>

                  <div className="my-3 space-y-1.5">
                    <ProviderProbeFeedback
                      provider={p}
                      reason={probes[p.id]?.reason}
                      onEdit={canManage ? () => {
                        setEditingProvider(p);
                        setProviderModalOpen(true);
                      } : undefined}
                    />
                    {p.lastDriftCheckStatus ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Text size="label" tone="muted">
                          漂移巡检：
                          {p.lastDriftCheckStatus === 'OK'
                            ? '正常'
                            : p.lastDriftCheckStatus === 'SKIPPED_UNSUPPORTED'
                              ? `跳过（${p.lastDriftCheckMessage ?? '不支持 /models'}）`
                              : p.lastDriftCheckStatus === 'FAILED_TIMEOUT'
                                ? '探测超时'
                                : `失败（${p.lastDriftCheckMessage ?? '网络异常'}）`}
                          {p.lastDriftCheckedAt
                            ? ` · ${new Date(p.lastDriftCheckedAt).toLocaleString('zh-CN')}`
                            : ''}
                        </Text>
                        {canManage && p.status === 'ACTIVE' && p.lastDriftCheckStatus !== 'OK' ? (
                          <Button
                            type="button"
                            variant="text"
                            size="sm"
                            loading={sweepingDrift}
                            onClick={() => void handleSweepDrift(p.id)}
                          >
                            重试巡检
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <div className="gw-provider-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setSavedId(null);
                        setManageModelsKeyword('');
                        setManageModelsPricing('all');
                        setManageModelsProviderId(p.id);
                      }}
                    >
                      管理模型
                    </Button>
                    {canManage ? (
                      <Button type="button" variant="text" size="sm" onClick={() => setDiscoveryProvider(p)}>
                        发现模型
                      </Button>
                    ) : null}
                    {canManage && p.status === 'ACTIVE' ? (
                      <Button
                        type="button"
                        variant="text"
                        size="sm"
                        loading={Boolean(probes[p.id]?.busy)}
                        onClick={() => void handleProbeProvider(p)}
                      >
                        {p.lastProbeStatus === 'FAILED' ? '重新探活' : '探活'}
                      </Button>
                    ) : null}
                    {canManage ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button type="button" variant="text" size="sm">
                            更多 ⋯
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onSelect={() => {
                              setEditingProvider(p);
                              setProviderModalOpen(true);
                            }}
                          >
                            编辑配置
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => void handleToggleProviderStatus(p)}>
                            {p.status === 'ACTIVE' ? '停用' : '启用'}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            tone="danger"
                            onSelect={() => setConfirmDelete({ kind: 'provider', target: p })}
                          >
                            删除
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )
      ) : (
        <>
          <div className="gw-tools">
            <SegmentedControl
              aria-label="模型快速筛选"
              size="sm"
              value={driftOnly ? 'drift' : pricingFilter === 'unpriced' ? 'unpriced' : 'all'}
              onValueChange={(v) => {
                if (v === 'drift') {
                  setDriftOnly(true);
                  setPricingFilter('all');
                } else if (v === 'unpriced') {
                  setDriftOnly(false);
                  setPricingFilter('unpriced');
                } else {
                  setDriftOnly(false);
                  setPricingFilter('all');
                }
              }}
              options={[
                { value: 'all', label: '全部模型' },
                { value: 'unpriced', label: '待配价' },
                {
                  value: 'drift',
                  label: activeDriftModelsCount > 0 ? `上游漂移 (${activeDriftModelsCount})` : '上游漂移',
                },
              ]}
            />
            <div className="w-40">
              <SelectInput
                aria-label="按厂商筛选模型"
                value={providerFilter}
                onValueChange={setProviderFilter}
                options={[
                  { value: 'all', label: '全部厂商' },
                  ...providers.map((p) => ({
                    value: p.id,
                    label: p.displayName,
                  })),
                ]}
              />
            </div>
            <div className="w-36">
              <SelectInput
                aria-label="按能力域筛选模型"
                value={modelTypeFilter}
                onValueChange={setModelTypeFilter}
                options={[
                  { value: 'all', label: '全部能力' },
                  ...MODEL_TYPES.filter((t) => t !== 'realtime_voice').map((t) => ({
                    value: t,
                    label: MODEL_TYPE_LABELS[t],
                  })),
                ]}
              />
            </div>
            <div className="min-w-40 flex-1 sm:max-w-52">
              <TextInput
                name="modelKeyword"
                aria-label="搜索模型"
                autoComplete="off"
                placeholder="搜索模型"
                value={modelKeyword}
                onChange={(e) => setModelKeyword(e.target.value)}
              />
            </div>
            <div className="gw-tools-grow">
              {latestDriftCheckedAt ? (
                <Text size="label" tone="muted" mono>
                  最近巡检 {new Date(latestDriftCheckedAt).toLocaleString('zh-CN')}
                </Text>
              ) : null}
              {canManage ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={sweepingDrift}
                  onClick={() => void handleSweepDrift()}
                >
                  立即巡检漂移
                </Button>
              ) : null}
            </div>
          </div>

          {!managingProvider && feedback}
          <section className="gw-panel gw-sticky-actions !p-0 overflow-hidden">
            <DataTable
              label="已挂载模型列表"
              loading={loading}
              rows={visibleModels}
              columns={modelColumns}
              getRowKey={(r) => r.id}
              emptyText={models.length ? '当前筛选条件下没有匹配的模型' : '暂无已挂载模型'}
            />
          </section>
        </>
      )}

      <UnifiedProviderFormModal
        open={providerModalOpen}
        onOpenChange={setProviderModalOpen}
        catalog={catalog}
        editingProvider={editingProvider}
        onSaved={(saved, isCreate) => {
          notifyMutated();
          setProbes((prev) => ({ ...prev, [saved.id]: {} }));
          if (isCreate) setDiscoveryProvider(saved);
        }}
        onImpactGuard={setImpactGuard}
      />

      <ModelDiscoveryModal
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
          setModelModalOpen(true);
        }}
        onGoToProfile={(profileKey) => onGoToProfiles?.(profileKey)}
      />

      <ModelAssetFormModal
        open={modelModalOpen}
        onOpenChange={setModelModalOpen}
        providers={providers}
        catalog={catalog}
        defaultProviderId={defaultModelProviderId}
        editingModel={editingModel}
        onSaved={notifyMutated}
        onImpactGuard={setImpactGuard}
      />

      <PricingMeterFormModal
        open={pricingModalOpen}
        onOpenChange={setPricingModalOpen}
        editingMeter={editingMeter}
        lockedModel={pricingPresetModel}
        activateImmediately
        onSaved={() => {
          setSavedId(pricingPresetModel?.id ?? null);
          notifyMutated();
        }}
      />

      <Modal
        open={Boolean(managingProvider)}
        onOpenChange={(open) => {
          if (!open) {
            setSavedId(null);
            setManageModelsProviderId(null);
            setManageModelsKeyword('');
            setManageModelsPricing('all');
          }
        }}
        appearance="gateway"
        title={managingProvider ? managingProvider.displayName : ''}
        description={
          managingProvider
            ? `${MODEL_PROVIDER_PRESET_LABELS[managingProvider.preset]} · ${managingProvider.providerCode}`
            : undefined
        }
        footer={
          managingProvider ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {canManage ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      const targetId = managingProvider.id;
                      setManageModelsProviderId(null);
                      setEditingModel(null);
                      setDefaultModelProviderId(targetId);
                      setModelModalOpen(true);
                    }}
                  >
                    手动新增
                  </Button>
                ) : null}
                <Button
                  variant="primary"
                  onClick={() => {
                    const target = managingProvider;
                    setManageModelsProviderId(null);
                    setDiscoveryProvider(target);
                  }}
                >
                  发现模型
                </Button>
              </div>
              <Button variant="secondary" onClick={() => jumpToProviderModels(managingProvider.id)}>
                在全部模型表查看 ↗
              </Button>
            </div>
          ) : undefined
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-48 flex-1">
              <TextInput
                name="manageModelsKeyword"
                aria-label="搜索已挂载模型"
                autoComplete="off"
                placeholder="搜索名称或标识"
                value={manageModelsKeyword}
                onChange={(e) => setManageModelsKeyword(e.target.value)}
              />
            </div>
            <div className="w-36">
              <SelectInput
                aria-label="按计价状态筛选"
                value={manageModelsPricing}
                onValueChange={(v) => setManageModelsPricing(v as 'all' | 'unpriced' | 'priced')}
                options={[
                  { value: 'all', label: '全部计价' },
                  { value: 'unpriced', label: '待配价' },
                  { value: 'priced', label: '已生效' },
                ]}
              />
            </div>
            <Text size="label" tone="muted">
              已挂载 {models.filter((m) => m.providerId === manageModelsProviderId).length} 个模型
            </Text>
          </div>
          {feedback}
          <DataTable
            label="厂商已挂载模型列表"
            rows={managingProviderModels}
            columns={manageModelColumns}
            getRowKey={(r) => r.id}
            emptyText={manageModelsKeyword || manageModelsPricing !== 'all' ? '当前筛选条件下没有匹配的模型' : '该厂商暂未挂载模型'}
          />
        </div>
      </Modal>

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
