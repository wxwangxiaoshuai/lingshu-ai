import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {CAPABILITY_SOURCE_LABELS, MODEL_CAPABILITY_LABELS, MODEL_TYPE_LABELS, THINKING_MODE_LABELS, type ModelType, } from '@lingshu/shared/model-runtime';
import {Button, Checkbox, Modal, EmptyState, InlineCallout, SegmentedControl, StatusBadge, Surface, Tag, Text, TextInput, toast, } from '@lingshu/ui';
import {adminModelGatewayApi, type AdminModelAssetDto, type AdminModelProviderDto, type DiscoverUnifiedResultDto, type DiscoveredUnifiedModelDto, type ProbeCapabilitiesResultItemDto, type RecommendedProfileDto, } from '../../api/model-gateway-api';
import {BatchQuickPricingPanel, type BatchQuickPricingPanelHandle} from './BatchQuickPricingPanel';

const PROBE_BATCH_SIZE = 5;

function formatCatalogSyncTime(iso?: string): string {
  if (!iso) return '刚刚';
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export interface ModelDiscoveryModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly provider: AdminModelProviderDto | null;
  readonly canManageGateway: boolean;
  readonly canManagePricing: boolean;
  readonly onImported: () => void;
  readonly onOpenManualCreate: (provider: AdminModelProviderDto) => void;
  readonly onGoToProfile: (profileKey: string) => void;
}

/**
 * UI-02：统一厂商模型四层发现、L3 按需实测微探针与挂载后推荐策略 + 批量配价弹窗（720px）
 */
export function ModelDiscoveryModal({
  open,
  onOpenChange,
  provider,
  canManageGateway,
  canManagePricing,
  onImported,
  onOpenManualCreate,
  onGoToProfile,
}: ModelDiscoveryModalProps) {
  const [loading, setLoading] = useState(false);
  const [refreshingCatalog, setRefreshingCatalog] = useState(false);
  const [data, setData] = useState<DiscoverUnifiedResultDto | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [domainFilter, setDomainFilter] = useState<string>('all');
  const [searchText, setSearchText] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [probingIds, setProbingIds] = useState<Record<string, boolean>>({});
  const [probeMap, setProbeMap] = useState<Record<string, ProbeCapabilitiesResultItemDto>>({});
  const [batchProbing, setBatchProbing] = useState(false);

  const [importing, setImporting] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [completedAssets, setCompletedAssets] = useState<readonly AdminModelAssetDto[] | null>(null);
  const [recommendedProfiles, setRecommendedProfiles] = useState<readonly RecommendedProfileDto[]>([]);
  const pricingPanelRef = useRef<BatchQuickPricingPanelHandle>(null);

  const request = useRef(0);
  const loadDiscover = useCallback(async () => {
    if (!provider) return;
    const current = ++request.current;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await adminModelGatewayApi.discoverProviderModels(provider.id, 'all');
      if (current !== request.current) return;
      setData(res);
      // 字典刷新后剔除已挂载或凭证失效的模型，避免提交不可选项。
      const available = new Set(res.models.filter((m) => !m.alreadyMounted && !m.isCredentialMissing)
        .map((m) => m.providerModelId));
      setSelectedIds((prev) => prev.filter((id) => available.has(id)));
    } catch (err) {
      if (current !== request.current) return;
      setErrorMsg(err instanceof Error ? err.message : '拉取厂商模型列表失败');
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [provider]);

  useEffect(() => {
    if (!open || !provider) return;
    setData(null);
    setDomainFilter('all');
    setSearchText('');
    setSelectedIds([]);
    setProbeMap({});
    setCompletedAssets(null);
    setRecommendedProfiles([]);
    void loadDiscover();
    return () => { request.current++; };
  }, [open, provider, loadDiscover]);

  const availableDomains = useMemo(() => {
    const set = new Set<ModelType>();
    for (const m of data?.models ?? []) set.add(m.modelType);
    return [...set];
  }, [data]);

  const visibleModels = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return (data?.models ?? []).filter((m) => {
      if (domainFilter !== 'all' && m.modelType !== domainFilter) return false;
      if (!q) return true;
      return (
        m.providerModelId.toLowerCase().includes(q) ||
        m.suggestedDisplayName.toLowerCase().includes(q)
      );
    });
  }, [data, domainFilter, searchText]);

  function toggleSelect(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function handleRefreshCatalog() {
    if (refreshingCatalog) return;
    setRefreshingCatalog(true);
    try {
      const res = await adminModelGatewayApi.refreshOpenCatalog();
      if (res.state === 'SYNCED') {
        toast.success(`开放字典已刷新（${res.modelCount} 条词条）`);
      } else {
        toast.warning('开放字典暂不可达，已降级使用厂商原生信息与基础推断');
      }
      await loadDiscover();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '刷新开放字典失败');
    } finally {
      setRefreshingCatalog(false);
    }
  }

  async function runProbes(models: readonly DiscoveredUnifiedModelDto[]) {
    if (!provider || models.length === 0) return;
    const llmTargets = models.filter((m) => m.modelType === 'llm');
    if (llmTargets.length === 0) {
      toast.info('当前选中的模型无需对话能力探针');
      return;
    }

    setBatchProbing(true);
    let succeededCount = 0;
    for (let i = 0; i < llmTargets.length; i += PROBE_BATCH_SIZE) {
      const batch = llmTargets.slice(i, i + PROBE_BATCH_SIZE);
      const flags: Record<string, boolean> = {};
      for (const m of batch) flags[m.providerModelId] = true;
      setProbingIds((prev) => ({ ...prev, ...flags }));

      try {
        const res = await adminModelGatewayApi.probeCapabilities(
          provider.id,
          batch.map((m) => ({
            providerModelId: m.providerModelId,
            ...(m.mountedModelId ? { modelAssetId: m.mountedModelId } : {}),
            protocolOverride: m.effectiveProtocol,
          })),
        );
        succeededCount += res.items.length;
        setProbeMap((prev) => {
          const next = { ...prev };
          for (const item of res.items) next[item.providerModelId] = item;
          return next;
        });
        if (res.items.some((x) => x.updatedAsset)) {
          onImported();
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '能力探针请求失败');
      } finally {
        setProbingIds((prev) => {
          const next = { ...prev };
          for (const m of batch) delete next[m.providerModelId];
          return next;
        });
      }
    }
    setBatchProbing(false);
    if (succeededCount > 0) {
      toast.success(
        succeededCount === llmTargets.length
          ? `已完成 ${succeededCount} 个模型的能力实测`
          : `已完成 ${succeededCount}/${llmTargets.length} 个模型的能力实测`,
      );
    }
  }

  async function handleImportSelected() {
    if (!provider || selectedIds.length === 0 || importing) return;
    const chosen = selectedUnmountedModels;
    if (chosen.length === 0) return;

    setImporting(true);
    try {
      const res = await adminModelGatewayApi.importDiscoveredModels(
        provider.id,
        chosen.map((m) => {
          const probed = probeMap[m.providerModelId];
          return {
            providerModelId: m.providerModelId,
            modelSlug: m.suggestedSlug,
            displayName: m.suggestedDisplayName,
            modelType: m.modelType,
            capabilities: probed?.capabilities ?? m.capabilities,
            thinkingMode: probed?.thinkingMode ?? m.thinkingMode,
            capabilitySource: probed?.capabilitySource ?? m.capabilitySource,
            configJson: m.defaultConfigJson as Record<string, unknown>,
          };
        }),
      );
      toast.success(`已挂载 ${res.importedCount} 个模型`);
      setCompletedAssets(res.imported);
      setRecommendedProfiles(res.recommendedProfiles);
      onImported();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量挂载模型失败');
    } finally {
      setImporting(false);
    }
  }

  async function handleSyncMountedMetadata(m: DiscoveredUnifiedModelDto) {
    if (!provider) return;
    try {
      const probed = probeMap[m.providerModelId];
      await adminModelGatewayApi.importDiscoveredModels(provider.id, [
        {
          providerModelId: m.providerModelId,
          modelType: m.modelType,
          capabilities: probed?.capabilities ?? m.capabilities,
          thinkingMode: probed?.thinkingMode ?? m.thinkingMode,
          capabilitySource: probed?.capabilitySource ?? m.capabilitySource,
          syncMetadataOnly: true,
        },
      ]);
      toast.success(`已同步「${m.suggestedDisplayName}」的非锁定元数据`);
      onImported();
      await loadDiscover();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步元数据失败');
    }
  }

  const selectedUnmountedModels = useMemo(
    () => (data?.models ?? []).filter((m) => selectedIds.includes(m.providerModelId) && !m.alreadyMounted && !m.isCredentialMissing),
    [data, selectedIds],
  );
  const hiddenCount = selectedUnmountedModels.length - visibleModels.filter(
    (m) => !m.alreadyMounted && !m.isCredentialMissing && selectedIds.includes(m.providerModelId),
  ).length;
  const filtered = domainFilter !== 'all' || Boolean(searchText.trim());
  function resetFilters() {
    setDomainFilter('all');
    setSearchText('');
  }
  const selectedProbeCount = selectedUnmountedModels.filter((m) => m.modelType === 'llm').length;

  async function handleCompleteAndReturn() {
    if (completing) return;
    setCompleting(true);
    try {
      // 完成并返回必须先落库已填进价，避免只关窗导致模型继续停在待配价
      if (canManagePricing && pricingPanelRef.current) {
        try {
          const saved = await pricingPanelRef.current.savePending();
          if (!saved) {
            toast.error('保存进价失败，请修正后重试');
            return;
          }
        } catch (err) {
          toast.error(err instanceof Error ? err.message : '保存进价时发生错误，请重试');
          return;
        }
      }
      onOpenChange(false);
    } finally {
      setCompleting(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(v) => {
        if (!importing && !batchProbing && !completing) onOpenChange(v);
      }}
      appearance="gateway"
      title={provider ? `发现与挂载模型 · ${provider.displayName}` : '发现与挂载模型'}
      footer={
        completedAssets ? (
          <div className="flex justify-end">
            <Button variant="primary" loading={completing} onClick={() => void handleCompleteAndReturn()}>
              完成并返回
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Text size="label" tone="muted" role="status">
                已选 {selectedUnmountedModels.length} 个未挂载模型
                {hiddenCount > 0 && `（含筛选外 ${hiddenCount} 个）`}
              </Text>
              {hiddenCount > 0 && <Button variant="text" size="sm" onClick={resetFilters}>查看全部</Button>}
              {selectedUnmountedModels.length > 0 && (
                <Button variant="text" size="sm" disabled={importing} onClick={() => setSelectedIds([])}>清空选择</Button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" disabled={importing} onClick={() => onOpenChange(false)}>
                取消
              </Button>
              {canManageGateway && selectedProbeCount > 0 ? (
                <Button
                  variant="secondary"
                  loading={batchProbing}
                  onClick={() => void runProbes(selectedUnmountedModels)}
                >
                  批量实测所选 ({selectedProbeCount})
                </Button>
              ) : null}
              <Button
                variant="primary"
                disabled={!canManageGateway || loading || batchProbing || selectedUnmountedModels.length === 0}
                loading={importing}
                onClick={() => void handleImportSelected()}
              >
                确认挂载所选 ({selectedUnmountedModels.length})
              </Button>
            </div>
          </div>
        )
      }
    >
      {provider ? (
        <div className="gw-mount-steps" aria-label="发现挂载步骤">
          <b>{provider.displayName}</b>
          <span>{completedAssets ? '✓' : '01'}　发现与挂载</span>
          <i aria-hidden="true" />
          <span className={completedAssets ? undefined : 'is-muted'}>02　快捷配价</span>
        </div>
      ) : null}

      {completedAssets ? (
        <div className="space-y-4">
          <InlineCallout tone="success">
            已成功挂载 {completedAssets.length} 个模型资产。您可直接为新模型配置计价规则或前往关联路由策略。
          </InlineCallout>

          {recommendedProfiles.length > 0 ? (
            <Surface tone="plain" border="hairline" radius="md" padding="sm">
              <div className="space-y-2">
                <Text size="body" weight="semibold">
                  推荐关联的路由策略
                </Text>
                <div className="space-y-2">
                  {recommendedProfiles.map((rec) => (
                    <div
                      key={rec.profileKey}
                      className="flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Text size="body" weight="medium">
                          {rec.displayName}
                        </Text>
                        <Text size="label" tone="muted" mono>
                          {rec.profileKey}
                        </Text>
                        {rec.isUnboundColdStart ? <Tag tone="orange">待绑定</Tag> : null}
                      </div>
                      <Button
                        variant="text"
                        size="md"
                        onClick={() => {
                          onOpenChange(false);
                          onGoToProfile(rec.profileKey);
                        }}
                      >
                        前往配置
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            </Surface>
          ) : null}

          <BatchQuickPricingPanel
            ref={pricingPanelRef}
            canManagePricing={canManagePricing}
            models={completedAssets}
            onPricingSaved={onImported}
          />
        </div>
      ) : (
        <div className="space-y-4">
          {/* 顶部开放字典状态条 + 手动新增兜底入口 */}
          <Surface tone="plain" border="hairline" radius="md" padding="sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={data?.catalogStatus.state === 'DEGRADED' ? 'orange' : 'green'}>
                  {data?.catalogStatus.state === 'DEGRADED' ? '字典已降级' : '字典正常'}
                </StatusBadge>
                <Text size="label" tone="muted">
                  {data?.catalogStatus.state === 'DEGRADED'
                    ? '开放字典暂不可达，已使用厂商原生信息与基础推断。'
                    : `开放字典已同步 · ${formatCatalogSyncTime(data?.catalogStatus.syncedAt)}`}
                </Text>
              </div>
              <div className="flex items-center gap-2">
                {canManageGateway ? (
                  <Button
                    variant="text"
                    size="md"
                    loading={refreshingCatalog}
                    onClick={() => void handleRefreshCatalog()}
                  >
                    刷新字典
                  </Button>
                ) : null}
                {canManageGateway && provider ? (
                  <Button
                    variant="secondary"
                    size="md"
                    onClick={() => {
                      onOpenChange(false);
                      onOpenManualCreate(provider);
                    }}
                  >
                    手动新增模型
                  </Button>
                ) : null}
              </div>
            </div>
          </Surface>

          <InlineCallout tone="info">
            实测将发起极小用量真实调用，计入平台测试成本，不扣减商家积分。
          </InlineCallout>

          {/* 能力域分段筛选 + 搜索 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              aria-label="按能力域筛选发现模型"
              value={domainFilter}
              onValueChange={setDomainFilter}
              options={[
                { value: 'all', label: `全部 (${data?.models.length ?? 0})` },
                ...availableDomains.map((d) => ({
                  value: d,
                  label: MODEL_TYPE_LABELS[d],
                })),
              ]}
            />
            <div className="w-56">
              <TextInput
                aria-label="搜索模型名称或 ID"
                placeholder="搜索模型名称或 ID…"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
              />
            </div>
          </div>

          {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}

          {loading ? (
            <Surface tone="plain" border="hairline" radius="md" padding="md">
              <Text size="body" tone="muted">
                正在拉取厂商模型清单并匹配开放字典…
              </Text>
            </Surface>
          ) : errorMsg && !data ? (
            <Button variant="secondary" onClick={() => void loadDiscover()}>重新加载</Button>
          ) : !visibleModels.length && filtered ? (
            <div className="flex flex-wrap items-center justify-center gap-2 py-6">
              <Text tone="muted">当前筛选下没有匹配的模型</Text>
              <Button variant="secondary" onClick={resetFilters}>清除筛选</Button>
            </div>
          ) : visibleModels.length === 0 ? (
            <EmptyState
              title="未发现匹配模型"
              description="部分能力域或私有网关不支持 /models 清单接口，可点击右上角「手动新增模型」。"
            />
          ) : (
            <div className="space-y-2.5">
              {visibleModels.map((m) => {
                const probeRes = probeMap[m.providerModelId];
                const isProbing = Boolean(probingIds[m.providerModelId]);
                const effectiveCaps = probeRes?.capabilities ?? m.capabilities;
                const effectiveThinking = probeRes?.thinkingMode ?? m.thinkingMode;
                const effectiveSource = probeRes?.capabilitySource ?? m.capabilitySource;
                const hasProbeError =
                  probeRes !== undefined &&
                  Object.values(probeRes.results).some((r) => r?.status === 'error');
                const checked = selectedIds.includes(m.providerModelId);

                return (
                  <Surface
                    key={`${m.modelType}:${m.providerModelId}`}
                    tone="plain"
                    border="hairline"
                    radius="md"
                    padding="sm"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5">
                          <Checkbox
                            aria-label={`选择模型 ${m.providerModelId}`}
                            disabled={importing || m.alreadyMounted || m.isCredentialMissing}
                            checked={checked}
                            onCheckedChange={() => toggleSelect(m.providerModelId)}
                          />
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Text size="body" weight="semibold">
                                {m.suggestedDisplayName}
                              </Text>
                              <Tag tone="wathet">{MODEL_TYPE_LABELS[m.modelType]}</Tag>
                              <Tag tone={effectiveSource === 'probed' ? 'green' : effectiveSource === 'manual' ? 'blue' : 'gray'}>
                                {CAPABILITY_SOURCE_LABELS[effectiveSource]}
                              </Tag>
                              {m.alreadyMounted ? <StatusBadge tone="green">已挂载</StatusBadge> : null}
                              {m.lockedFields.length > 0 ? <Tag tone="orange">含人工锁定</Tag> : null}
                              {m.isCredentialMissing ? <StatusBadge tone="red">缺独立凭证</StatusBadge> : null}
                            </div>
                            <Text as="div" size="label" tone="muted" mono>
                              {m.providerModelId} · {m.effectiveProtocol}
                            </Text>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {canManageGateway && m.modelType === 'llm' && !m.isCredentialMissing ? (
                            <Button
                              variant="text"
                              size="md"
                              loading={isProbing}
                              onClick={() => void runProbes([m])}
                            >
                              {hasProbeError ? '重试实测' : '实测能力'}
                            </Button>
                          ) : null}
                          {canManageGateway && m.alreadyMounted ? (
                            <Button
                              variant="text"
                              size="md"
                              onClick={() => void handleSyncMountedMetadata(m)}
                            >
                              同步元数据
                            </Button>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 pl-6">
                        {m.modelType === 'llm' ? (
                          <Tag tone="blue">思考：{THINKING_MODE_LABELS[effectiveThinking]}</Tag>
                        ) : null}
                        {effectiveCaps.map((cap) => (
                          <Tag key={cap} tone="gray">
                            {MODEL_CAPABILITY_LABELS[cap] ?? cap}
                          </Tag>
                        ))}
                      </div>

                      {hasProbeError ? (
                        <div className="pl-6">
                          <InlineCallout tone="warn">
                            探测未完成（网络或限流异常），已保留原标签，可稍后重试。
                          </InlineCallout>
                        </div>
                      ) : null}
                    </div>
                  </Surface>
                );
              })}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
