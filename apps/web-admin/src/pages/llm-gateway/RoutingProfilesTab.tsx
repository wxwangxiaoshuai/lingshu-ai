import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PricingMeterEntity } from '@lingshu/shared';
import {
  MODEL_RESOURCE_POOL_LABELS,
  MODEL_TYPE_LABELS,
  MODEL_TYPES,
  SYSTEM_ROUTING_PROFILE_KEYS,
  THINKING_POLICY_LABELS,
  inferModelTypeFromCapabilities,
  type ModelTarget,
  type ModelType,
  type ModelWireProtocol,
} from '@lingshu/shared/model-runtime';
import { hasPermission } from '@lingshu/shared/permissions';
import {
  AlertDialog,
  Button,
  EmptyState,
  InlineCallout,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminRoutingProfileDto,
} from '../../api/model-gateway-api';
import { PricingMeterFormModal } from '../../components/pricing/PricingMeterFormModal';
import { useAdminSession } from '../../session/admin-session';
import {
  AssetImpactGuardModal,
  extractAssetImpactError,
  type AssetImpactGuardState,
} from './AssetImpactGuardModal';
import { RoutingProfileFormModal } from './RoutingProfileFormModal';

export interface RoutingProfilesTabProps {
  readonly focusProfileKey?: string;
  readonly focusOnlyOpenCircuit?: boolean;
  readonly focusSeq?: number;
  readonly onGatewayMutated?: () => void;
  readonly onOpenPlayground: (target: ModelTarget, label: string, modelType?: ModelType) => void;
}

type ProfileStatusFilter = 'all' | 'ready' | 'unbound' | 'unpriced' | 'open_circuit';
type ProfileSortMode = 'domain' | 'unbound_first' | 'ready_first' | 'key_asc';

/** 系统内置策略按业务主链路固定顺序排列，避免编辑保存后列表顺序跳动 */
const SYSTEM_PROFILE_ORDER: readonly string[] = Object.values(SYSTEM_ROUTING_PROFILE_KEYS);

function isProfileUnbound(p: AdminRoutingProfileDto): boolean {
  return p.fixedChainJson.length === 0 && p.fastChainJson.length === 0 && p.proChainJson.length === 0;
}

function hasProfileOpenCircuit(p: AdminRoutingProfileDto): boolean {
  return Object.values(p.circuitStates).some((s) => s === 'open');
}

/** 路由策略 Tab（系统内置 + 自定义 + 可读模型链 + 熔断恢复 + 保存并试跑 + 原位配价） */
export function RoutingProfilesTab({
  focusProfileKey,
  focusOnlyOpenCircuit,
  focusSeq,
  onGatewayMutated,
  onOpenPlayground,
}: RoutingProfilesTabProps) {
  const { user } = useAdminSession();
  const canManageGateway = Boolean(user && hasPermission(user.role, 'admin.model_gateway.manage'));
  const canManagePricing = Boolean(user && hasPermission(user.role, 'admin.pricing.manage'));
  const [subTab, setSubTab] = useState<'system' | 'custom'>('system');
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<ProfileStatusFilter>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [sortMode, setSortMode] = useState<ProfileSortMode>('domain');
  const [profiles, setProfiles] = useState<readonly AdminRoutingProfileDto[]>([]);
  const [models, setModels] = useState<readonly AdminModelAssetDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [editing, setEditing] = useState<AdminRoutingProfileDto | null>(null);
  const [deleting, setDeleting] = useState<AdminRoutingProfileDto | null>(null);
  const [impactGuard, setImpactGuard] = useState<AssetImpactGuardState | null>(null);

  const [pricingModalOpen, setPricingModalOpen] = useState(false);
  const [pricingEditingMeter, setPricingEditingMeter] = useState<PricingMeterEntity | null>(null);
  const [pricingLockedModel, setPricingLockedModel] = useState<{
    modelKey: string;
    displayName: string;
    modelType: ModelType;
    protocol: ModelWireProtocol;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pList, mList] = await Promise.all([
        adminModelGatewayApi.listProfiles(),
        adminModelGatewayApi.listModels(),
      ]);
      setProfiles(pList);
      setModels(mList);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载路由策略失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handledFocusSeqRef = useRef(0);

  // 响应就绪度引导条的跨 Tab 聚焦指令（按 focusSeq 去重，避免列表刷新/保存后反复重开弹窗）
  useEffect(() => {
    if (!focusSeq || focusSeq <= handledFocusSeqRef.current) return;
    if (focusOnlyOpenCircuit) setStatusFilter('open_circuit');
    if (!focusProfileKey || focusOnlyOpenCircuit) {
      handledFocusSeqRef.current = focusSeq;
      return;
    }
    if (loading && profiles.length === 0) return;
    handledFocusSeqRef.current = focusSeq;
    const target = profiles.find((p) => p.profileKey === focusProfileKey);
    if (target) {
      setSubTab(target.profileType === 'system' ? 'system' : 'custom');
      if (canManageGateway) {
        setEditing(target);
        setDetailModalOpen(true);
      }
    }
  }, [focusSeq, focusProfileKey, focusOnlyOpenCircuit, profiles, loading, canManageGateway]);

  const modelNameMap = useMemo(
    () => new Map(models.map((m) => [m.modelKey, m.displayName])),
    [models],
  );

  function formatChainReadable(keys: readonly string[]): string {
    if (keys.length === 0) return '未配置模型';
    return keys.map((k) => modelNameMap.get(k) ?? `${k}（已归档）`).join(' → ');
  }

  async function handleResetCircuit(profileKey: string) {
    try {
      await adminModelGatewayApi.resetProfileCircuit(profileKey);
      toast.success('已清除该策略下所有模型的熔断状态并恢复主通道');
      void loadData();
      onGatewayMutated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '恢复主通道失败');
    }
  }

  async function handleConfirmDelete() {
    if (!deleting) return;
    try {
      await adminModelGatewayApi.deleteProfile(deleting.profileKey);
      toast.success(`已删除自定义策略 ${deleting.displayName}`);
      setDeleting(null);
      void loadData();
      onGatewayMutated?.();
    } catch (err) {
      const guard = extractAssetImpactError(err, '无法删除该辅助策略');
      if (guard) {
        setDeleting(null);
        setImpactGuard(guard);
        return;
      }
      toast.error(err instanceof Error ? err.message : '删除策略失败');
    }
  }

  async function handleConfigurePricing(asset: AdminModelAssetDto) {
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
        setPricingEditingMeter(res.items.find((m) => m.meterKey === asset.modelKey) ?? null);
      } catch {
        setPricingEditingMeter(null);
      }
    } else {
      setPricingEditingMeter(null);
    }
    setPricingModalOpen(true);
  }

  const applyFilterAndSort = useCallback(
    (list: readonly AdminRoutingProfileDto[]) => {
      const kw = keyword.trim().toLowerCase();
      const filtered = list.filter((p) => {
        if (statusFilter === 'open_circuit' && !hasProfileOpenCircuit(p)) return false;
        if (statusFilter === 'unbound' && !isProfileUnbound(p)) return false;
        if (statusFilter === 'ready' && (isProfileUnbound(p) || hasProfileOpenCircuit(p) || p.status !== 'ACTIVE')) {
          return false;
        }
        if (statusFilter === 'unpriced' && (p.unpricedModelKeys?.length ?? 0) === 0) return false;
        if (typeFilter !== 'all' && inferModelTypeFromCapabilities(p.requiredCapabilities) !== typeFilter) {
          return false;
        }
        if (kw) {
          const chainModels = [...p.fixedChainJson, ...p.fastChainJson, ...p.proChainJson]
            .map((k) => modelNameMap.get(k) ?? k)
            .join(' ');
          const haystack = `${p.displayName} ${p.profileKey} ${p.description ?? ''} ${chainModels}`.toLowerCase();
          if (!haystack.includes(kw)) return false;
        }
        return true;
      });

      const rankDomain = (p: AdminRoutingProfileDto) => {
        const idx = SYSTEM_PROFILE_ORDER.indexOf(p.profileKey);
        return idx === -1 ? 999 : idx;
      };

      return [...filtered].sort((a, b) => {
        if (sortMode === 'unbound_first') {
          const diff = Number(isProfileUnbound(b)) - Number(isProfileUnbound(a));
          if (diff !== 0) return diff;
        } else if (sortMode === 'ready_first') {
          const diff = Number(!isProfileUnbound(b)) - Number(!isProfileUnbound(a));
          if (diff !== 0) return diff;
        } else if (sortMode === 'key_asc') {
          return a.profileKey.localeCompare(b.profileKey);
        }
        const domDiff = rankDomain(a) - rankDomain(b);
        if (domDiff !== 0) return domDiff;
        return a.profileKey.localeCompare(b.profileKey);
      });
    },
    [keyword, statusFilter, typeFilter, sortMode, modelNameMap],
  );

  const allSystemProfiles = useMemo(() => profiles.filter((p) => p.profileType === 'system'), [profiles]);
  const allCustomProfiles = useMemo(() => profiles.filter((p) => p.profileType === 'custom'), [profiles]);
  const systemProfiles = useMemo(() => applyFilterAndSort(allSystemProfiles), [applyFilterAndSort, allSystemProfiles]);
  const customProfiles = useMemo(() => applyFilterAndSort(allCustomProfiles), [applyFilterAndSort, allCustomProfiles]);
  const hasActiveFilters = Boolean(keyword.trim() || statusFilter !== 'all' || typeFilter !== 'all');

  function renderPolicyTrack(label: string, keys: readonly string[], variant: 'fast' | 'pro' | 'fixed') {
    return (
      <div className={variant === 'pro' ? 'gw-policy-track is-pro' : 'gw-policy-track'}>
        <span>{label}</span>
        <i aria-hidden="true" />
        <b title={formatChainReadable(keys)}>{formatChainReadable(keys)}</b>
      </div>
    );
  }

  /** 单列策略行：身份 / 轨道链 / 健康态 / 操作（1:1 对齐 gateway.html .policy） */
  function renderProfileCard(p: AdminRoutingProfileDto) {
    const hasOpenCircuit = Object.values(p.circuitStates).some((s) => s === 'open');
    const isUnbound =
      p.fixedChainJson.length === 0 && p.fastChainJson.length === 0 && p.proChainJson.length === 0;
    const modeLabel = p.routingMode === 'auto_tier' ? '智能分级' : '固定主备';
    const capabilityHint = p.embeddingDimensions
      ? `固定 ${p.embeddingDimensions} 维`
      : p.requiredCapabilities.includes('chat')
        ? `思考：${THINKING_POLICY_LABELS[p.thinkingPolicy ?? 'off']}`
        : MODEL_TYPE_LABELS[inferModelTypeFromCapabilities(p.requiredCapabilities)];

    const driftedModels = p.driftedModels ?? [];
    const stickyMins = p.stickyTtlSeconds > 0 ? Math.round(p.stickyTtlSeconds / 60) : 0;
    const canary = p.canaryConfigJson;

    return (
      <div key={p.id} className="space-y-2">
        <div className="gw-policy-row">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Text as="div" weight="semibold">{p.displayName}</Text>
              {stickyMins > 0 ? (
                <Tag tone="turquoise" size="sm">
                  粘滞 {stickyMins}m
                </Tag>
              ) : null}
              {canary?.enabled ? (
                <Tag tone="blue" size="sm">
                  {canary.percent > 0 ? `灰度 ${canary.percent}%` : '白名单灰度'}
                </Tag>
              ) : null}
            </div>
            <Text as="div" size="label" tone="muted" mono>
              {p.profileKey} · {modeLabel}
            </Text>
            <Text as="div" size="label" tone="muted">{capabilityHint}</Text>
            {(p.unpricedModelKeys?.length ?? 0) > 0 ? (
              <Tag tone="orange">{p.unpricedModelKeys!.length} 个待配价</Tag>
            ) : null}
            {p.status === 'DISABLED' ? <Tag tone="gray">草稿/停用</Tag> : null}
            {p.poolOverride ? (
              <Tag tone={p.poolOverride === 'kb_ingest' ? 'wathet' : 'gray'}>
                {MODEL_RESOURCE_POOL_LABELS[p.poolOverride]}
              </Tag>
            ) : null}
          </div>

          <div className="gw-policy-tracks">
            {p.routingMode === 'auto_tier' ? (
              <>
                {renderPolicyTrack('极速', p.fastChainJson, 'fast')}
                {renderPolicyTrack('旗舰', p.proChainJson, 'pro')}
              </>
            ) : (
              renderPolicyTrack(isUnbound ? '草稿' : '主模型', p.fixedChainJson, 'fixed')
            )}
          </div>

          <div className="space-y-2">
            <StatusBadge tone={hasOpenCircuit ? 'red' : isUnbound ? 'orange' : 'green'}>
              {hasOpenCircuit ? '存在熔断' : isUnbound ? '未绑定模型' : '通道健康'}
            </StatusBadge>
            {hasOpenCircuit && canManageGateway ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void handleResetCircuit(p.profileKey)}
              >
                恢复主通道
              </Button>
            ) : null}
          </div>

          {canManageGateway ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                variant="text"
                size="sm"
                disabled={isUnbound}
                onClick={() =>
                  onOpenPlayground(
                    { mode: 'profile', profileKey: p.profileKey },
                    p.displayName,
                    inferModelTypeFromCapabilities(p.requiredCapabilities),
                  )
                }
              >
                测试策略
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setEditing(p);
                  setDetailModalOpen(true);
                }}
              >
                配置策略
              </Button>
              {p.profileType === 'custom' ? (
                <Button type="button" variant="danger-outline" size="sm" onClick={() => setDeleting(p)}>
                  删除
                </Button>
              ) : null}
            </div>
          ) : (
            <Text size="label" tone="muted">只读</Text>
          )}
        </div>
        {driftedModels.length > 0 ? (
          <InlineCallout tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {driftedModels.length === 1
                  ? `依赖模型「${driftedModels[0]!.displayName}」已从上游列表消失，建议尽快替换`
                  : `依赖模型「${driftedModels[0]!.displayName}」等 ${driftedModels.length} 个模型已从上游列表消失，建议尽快替换`}
              </span>
              {canManageGateway ? (
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => {
                    setEditing(p);
                    setDetailModalOpen(true);
                  }}
                >
                  去替换 →
                </Button>
              ) : null}
            </div>
          </InlineCallout>
        ) : null}
      </div>
    );
  }

  return (
    <div className="gw-stage">
      <div className="gw-tools">
        <SegmentedControl
          aria-label="路由策略分类切换"
          value={subTab}
          onValueChange={(v) => setSubTab(v as 'system' | 'custom')}
          options={[
            { value: 'system', label: '系统内置策略' },
            { value: 'custom', label: '自定义策略' },
          ]}
        />
        {statusFilter === 'open_circuit' ? (
          <Button type="button" variant="text" size="sm" onClick={() => setStatusFilter('all')}>
            清除筛选 ×
          </Button>
        ) : subTab === 'system' ? (
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => setStatusFilter('open_circuit')}
          >
            仅看熔断策略
          </Button>
        ) : null}
        <div className="gw-tools-grow">
          {canManageGateway ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => {
                setEditing(null);
                setDetailModalOpen(true);
              }}
            >
              ＋ 新建自定义策略
            </Button>
          ) : null}
        </div>
      </div>

      <div className="gw-tools">
        <div className="min-w-52 flex-1 sm:max-w-72">
          <TextInput
            name="profileKeyword"
            aria-label="搜索路由策略"
            autoComplete="off"
            placeholder="搜索策略名、标识或模型…"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
        <div className="w-40">
          <SelectInput
            aria-label="按能力类型筛选策略"
            value={typeFilter}
            onValueChange={setTypeFilter}
            options={[
              { value: 'all', label: '全部能力类型' },
              ...MODEL_TYPES.filter((t) => t !== 'realtime_voice').map((t) => ({
                value: t,
                label: MODEL_TYPE_LABELS[t],
              })),
            ]}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按配置状态筛选策略"
            value={statusFilter}
            onValueChange={(v) => setStatusFilter(v as ProfileStatusFilter)}
            options={[
              { value: 'all', label: '全部状态' },
              { value: 'unbound', label: '未绑定模型' },
              { value: 'ready', label: '通道健康' },
              { value: 'unpriced', label: '含待配价模型' },
              { value: 'open_circuit', label: '存在熔断' },
            ]}
          />
        </div>
        <div className="w-40">
          <SelectInput
            aria-label="路由策略排序方式"
            value={sortMode}
            onValueChange={(v) => setSortMode(v as ProfileSortMode)}
            options={[
              { value: 'domain', label: '按业务域排序' },
              { value: 'unbound_first', label: '待配置优先' },
              { value: 'ready_first', label: '已就绪优先' },
              { value: 'key_asc', label: '按标识 A–Z' },
            ]}
          />
        </div>
        {hasActiveFilters ? (
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => {
              setKeyword('');
              setTypeFilter('all');
              setStatusFilter('all');
            }}
          >
            重置筛选
          </Button>
        ) : null}
      </div>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      {subTab === 'system' ? (
        !loading && systemProfiles.length === 0 ? (
          <EmptyState
            title={hasActiveFilters ? '没有符合当前筛选条件的系统策略' : '尚未初始化系统内置策略'}
            description={
              hasActiveFilters
                ? '请尝试调整关键词或重置筛选条件。'
                : '请执行种子初始化脚本后刷新页面。'
            }
          />
        ) : (
          <div className="gw-policy-list">{systemProfiles.map(renderProfileCard)}</div>
        )
      ) : !loading && customProfiles.length === 0 ? (
        <EmptyState
          title={hasActiveFilters ? '没有符合当前筛选条件的自定义策略' : '暂无自定义路由策略'}
          description={
            hasActiveFilters
              ? '请尝试调整关键词或重置筛选条件。'
              : '点击右上角「新建自定义策略」，可按业务场景编排固定主备或 2 档智能分级。'
          }
        />
      ) : (
        <div className="gw-policy-list">{customProfiles.map(renderProfileCard)}</div>
      )}

      <RoutingProfileFormModal
        open={detailModalOpen}
        onOpenChange={setDetailModalOpen}
        editingProfile={editing}
        allProfiles={profiles}
        models={models}
        canManagePricing={canManagePricing}
        onConfigurePricing={(asset) => void handleConfigurePricing(asset)}
        onImpactGuard={setImpactGuard}
        onSaved={() => {
          void loadData();
          onGatewayMutated?.();
        }}
        onSavedAndTest={(saved) => {
          onOpenPlayground(
            { mode: 'profile', profileKey: saved.profileKey },
            saved.displayName,
            inferModelTypeFromCapabilities(saved.requiredCapabilities),
          );
        }}
      />

      <AssetImpactGuardModal
        state={impactGuard}
        onClose={() => setImpactGuard(null)}
        onJumpToProfile={(profileKey) => {
          const target = profiles.find((p) => p.profileKey === profileKey);
          if (target) {
            setEditing(target);
            setDetailModalOpen(true);
          }
        }}
      />

      <PricingMeterFormModal
        open={pricingModalOpen}
        onOpenChange={setPricingModalOpen}
        editingMeter={pricingEditingMeter}
        lockedModel={pricingLockedModel}
        activateImmediately
        onSaved={() => {
          void loadData();
          onGatewayMutated?.();
        }}
      />

      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title="确认删除自定义策略"
        description={`删除策略「${deleting?.displayName ?? ''}」后，引用该策略标识的调用将返回策略不存在错误。`}
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
